/**
 * SSRF-guarded HTTP(S) fetch for server-side URL ingest (MNX-092: ingest_document `url`).
 *
 * - Only http/https, default ports (80/443), no user:password in the URL.
 * - Every address the host name resolves to must be public: loopback, private, link-local
 *   (cloud metadata 169.254.169.254), CGNAT, multicast, reserved, documentation, ULA and
 *   IPv4-mapped/NAT64 forms of those are refused.
 * - The connection is made to the address that was checked (custom `lookup`), so a DNS
 *   answer that changes between check and connect (rebinding) can't reach a private host.
 * - Redirects are followed by hand (≤ 5), and every hop is checked again.
 * - Body capped at `maxBytes` (streamed, aborted when exceeded), whole request at `timeoutMs`.
 */
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export class UrlFetchError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "UrlFetchError";
  }
}

export interface SafeFetchOptions {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Test hook: decides whether a resolved address may be contacted. Defaults to isPublicAddress. */
  isAllowedAddress?: (address: string, family: 4 | 6) => boolean;
  /** Test hook: ports allowed besides 80/443. */
  extraPorts?: number[];
}

export interface SafeFetchResult {
  /** URL of the final response, after redirects. */
  url: string;
  status: number;
  contentType: string | null;
  bytes: Uint8Array;
}

const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments (Teredo etc.)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds arbitrary IPv4)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(addr, prefix, "ipv6");
}

/** IPv4 embedded in an IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible or NAT64 (64:ff9b::/96) address. */
function embeddedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const m = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (m) return m[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True for a globally routable unicast address. */
export function isPublicAddress(address: string, family?: 4 | 6): boolean {
  const fam = family ?? (net.isIPv4(address) ? 4 : net.isIPv6(address) ? 6 : 0);
  if (fam === 4) return !blocked.check(address, "ipv4");
  if (fam === 6) {
    const v4 = embeddedIpv4(address);
    if (v4) return net.isIPv4(v4) && !blocked.check(v4, "ipv4");
    return !blocked.check(address, "ipv6");
  }
  return false;
}

function checkUrl(raw: string, extraPorts: number[], allowed: (address: string, family: 4 | 6) => boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlFetchError("Invalid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlFetchError("Only http and https URLs can be fetched.");
  }
  if (url.username || url.password) throw new UrlFetchError("URLs with credentials are not allowed.");
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (port !== 80 && port !== 443 && !extraPorts.includes(port)) {
    throw new UrlFetchError("Only the default ports (80, 443) can be fetched.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new UrlFetchError("This host is not allowed.", 403);
  }
  // Node connects to an IP literal without calling `lookup`, so check it here.
  const ipFamily = net.isIP(host);
  if (ipFamily && !allowed(host, ipFamily === 6 ? 6 : 4)) {
    throw new UrlFetchError("URL points to a private or reserved address.", 403);
  }
  return url;
}

type LookupFn = NonNullable<http.RequestOptions["lookup"]>;

/** A `lookup` that resolves, refuses any non-public answer, and connects to the address it checked. */
export function guardedLookup(allowed: (address: string, family: 4 | 6) => boolean): LookupFn {
  return ((hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
    const literal = hostname.replace(/^\[|\]$/g, "");
    const done = (addresses: Array<{ address: string; family: number }>) => {
      if (addresses.length === 0) return callback(new UrlFetchError("Host name did not resolve.", 502));
      const bad = addresses.find((a) => !allowed(a.address, a.family === 6 ? 6 : 4));
      if (bad) return callback(new UrlFetchError("URL resolves to a private or reserved address.", 403));
      const wantAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
      if (wantAll) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    };
    if (net.isIP(literal)) return done([{ address: literal, family: net.isIP(literal) }]);
    dnsLookup(literal, { all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(new UrlFetchError("Host name did not resolve.", 502));
      done(addresses);
    });
  }) as LookupFn;
}

function requestOnce(
  url: URL,
  opts: Required<Pick<SafeFetchOptions, "maxBytes">> & { allowed: (a: string, f: 4 | 6) => boolean; signal: AbortSignal },
): Promise<{ status: number; location: string | null; contentType: string | null; bytes: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup(opts.allowed),
        signal: opts.signal,
        headers: {
          "User-Agent": "MemonixBot/1.0 (+document ingest)",
          Accept: "text/html,application/xhtml+xml,application/pdf,text/markdown,text/plain,application/epub+zip,*/*;q=0.5",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : null;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location, contentType, bytes: new Uint8Array() });
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > opts.maxBytes) {
          res.destroy();
          return reject(new UrlFetchError(`Remote file is ${declared} bytes; the limit is ${opts.maxBytes} bytes.`, 413));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBytes) {
            res.destroy();
            reject(new UrlFetchError(`Remote file is larger than the limit of ${opts.maxBytes} bytes.`, 413));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ status, location, contentType, bytes: new Uint8Array(Buffer.concat(chunks)) }));
        res.on("error", (err) => reject(err));
      },
    );
    req.on("error", (err) => {
      if (err instanceof UrlFetchError) return reject(err);
      if ((err as { name?: string }).name === "AbortError") return reject(new UrlFetchError("Fetching the URL timed out.", 504));
      reject(new UrlFetchError(`Could not fetch the URL: ${(err as Error).message}`, 502));
    });
    req.end();
  });
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  const extraPorts = options.extraPorts ?? [];
  const maxRedirects = options.maxRedirects ?? 5;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 20_000);
  let url = checkUrl(rawUrl, extraPorts, allowed);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await requestOnce(url, { maxBytes: options.maxBytes, allowed, signal }).catch((err) => {
      if (signal.aborted) throw new UrlFetchError("Fetching the URL timed out.", 504);
      throw err;
    });
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) throw new UrlFetchError(`Remote server answered ${res.status} without a Location.`, 502);
      url = checkUrl(new URL(res.location, url).toString(), extraPorts, allowed);
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new UrlFetchError(`Remote server answered HTTP ${res.status}.`, 502);
    }
    return { url: url.toString(), status: res.status, contentType: res.contentType, bytes: res.bytes };
  }
  throw new UrlFetchError(`Too many redirects (more than ${maxRedirects}).`, 502);
}

const CONTENT_TYPE_EXT: Record<string, string> = {
  "text/html": "html",
  "application/xhtml+xml": "html",
  "application/pdf": "pdf",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "text/plain": "txt",
  "application/epub+zip": "epub",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

/**
 * Picks a file name for a fetched URL so extractUploadedFile reads it as the right kind:
 * the URL's own extension when it agrees with the Content-Type, else the Content-Type's.
 */
export function filenameForFetchedUrl(finalUrl: string, contentType: string | null, bytes: Uint8Array, supported: string[]): string {
  const u = new URL(finalUrl);
  let last = "";
  try {
    last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    last = "";
  }
  // No path segment: name it after the host, without dots, so ".com" isn't read as an extension.
  if (!last) last = u.hostname.replace(/\./g, "_");
  const safe = last.replace(/[^\w.\- ]+/g, "_").slice(0, 150) || "download";
  const m = /\.([a-z0-9]+)$/i.exec(safe);
  const urlExt = m ? m[1].toLowerCase() : "";
  const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const ctExt = CONTENT_TYPE_EXT[mime];
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  const base = urlExt ? safe.slice(0, -(urlExt.length + 1)) || "download" : safe;
  if (isPdf) return `${base}.pdf`;
  if (urlExt && supported.includes(urlExt)) {
    const textish = (e: string) => ["md", "markdown", "mdx", "txt", "text"].includes(e);
    if (!ctExt || ctExt === urlExt || (textish(urlExt) && ctExt === "txt") || mime === "application/octet-stream") return safe;
  }
  if (ctExt) return `${base}.${ctExt}`;
  if (urlExt && supported.includes(urlExt)) return safe;
  return `${base}.${urlExt || "bin"}`;
}
