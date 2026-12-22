/**
 * MNX-092 part 3: ingest_document `url` (SSRF guard) and the upload_url one-time token.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { SUPPORTED_UPLOAD_EXTENSIONS } from "./lib/fileExtract.js";
import { filenameForFetchedUrl, guardedLookup, isPublicAddress, safeFetch, UrlFetchError } from "./lib/urlFetch.js";

describe("MNX-092 SSRF guard", () => {
  it("classifies public and non-public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "9.9.9.9", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "fc00::abcd",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "64:ff9b::10.0.0.1",
      "2001:db8::1",
      "not-an-ip",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("refuses bad schemes, credentials, odd ports, internal names and private IP literals", async () => {
    const cases = [
      "ftp://example.com/file.txt",
      "file:///etc/passwd",
      "gopher://example.com/",
      "http://user:pass@example.com/",
      "http://example.com:8080/",
      "http://localhost/",
      "http://localhost./",
      "http://LOCALHOST:80/",
      "http://foo.localhost/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.0.0.1/",
      "http://2130706433/", // 127.0.0.1 as a decimal integer
      "http://0x7f.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[fd00::1]/",
      "not a url",
    ];
    for (const url of cases) {
      await expect(safeFetch(url, { maxBytes: 1024, timeoutMs: 2000 }), url).rejects.toBeInstanceOf(UrlFetchError);
    }
  });

  it("refuses host names that resolve to private addresses (checked at connect time)", async () => {
    const lookup = guardedLookup(isPublicAddress);
    const err = await new Promise<unknown>((resolve) =>
      (lookup as unknown as (h: string, o: object, cb: (e: unknown) => void) => void)("localhost", {}, resolve),
    );
    expect(err).toBeInstanceOf(UrlFetchError);
    expect((err as Error).message).toMatch(/private or reserved/);
  });

  it("names fetched files by content type and sniffing", () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const text = new TextEncoder().encode("hello");
    const s = SUPPORTED_UPLOAD_EXTENSIONS;
    expect(filenameForFetchedUrl("https://ex.com/docs/guide", "text/html; charset=utf-8", text, s)).toBe("guide.html");
    expect(filenameForFetchedUrl("https://ex.com/", "text/html", text, s)).toBe("ex_com.html");
    expect(filenameForFetchedUrl("https://ex.com/a/README.md", "text/plain", text, s)).toBe("README.md");
    expect(filenameForFetchedUrl("https://ex.com/book.pdf", "application/octet-stream", pdf, s)).toBe("book.pdf");
    expect(filenameForFetchedUrl("https://ex.com/download?id=3", "application/octet-stream", pdf, s)).toBe("download.pdf");
    expect(filenameForFetchedUrl("https://ex.com/page.php", "text/html", text, s)).toBe("page.html");
    expect(filenameForFetchedUrl("https://ex.com/x.exe", "application/octet-stream", text, s)).toBe("x.exe");
  });
});

describe("MNX-092 safeFetch against a local server", () => {
  let server: http.Server;
  let port: number;
  let base: string;
  const loopbackOnly = (address: string) => address === "127.0.0.1";

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/page") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html><head><title>Runbook</title></head><body><h1>Deploy</h1><p>Steps here.</p></body></html>");
      } else if (req.url === "/hop") {
        res.writeHead(302, { Location: "/page" });
        res.end();
      } else if (req.url === "/to-metadata") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
      } else if (req.url === "/to-private-name") {
        res.writeHead(301, { Location: "http://localhost/admin" });
        res.end();
      } else if (req.url === "/loop") {
        res.writeHead(302, { Location: "/loop" });
        res.end();
      } else if (req.url === "/big") {
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": String(10_000) });
        res.end("x".repeat(10_000));
      } else if (req.url === "/big-chunked") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        for (let i = 0; i < 20; i++) res.write("y".repeat(1000));
        res.end();
      } else if (req.url === "/slow") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("start");
        // never ends
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const opts = () => ({ maxBytes: 5000, timeoutMs: 3000, isAllowedAddress: loopbackOnly, extraPorts: [port] });

  it("fetches a page and follows a same-host redirect", async () => {
    const res = await safeFetch(`${base}/hop`, opts());
    expect(res.status).toBe(200);
    expect(res.url).toBe(`${base}/page`);
    expect(res.contentType).toBe("text/html");
    expect(new TextDecoder().decode(res.bytes)).toContain("<h1>Deploy</h1>");
  });

  it("refuses redirects to metadata IPs and internal names", async () => {
    await expect(safeFetch(`${base}/to-metadata`, opts())).rejects.toThrow(/private or reserved/);
    await expect(safeFetch(`${base}/to-private-name`, opts())).rejects.toThrow(/not allowed/);
  });

  it("caps redirects, body size (declared and streamed) and time", async () => {
    await expect(safeFetch(`${base}/loop`, opts())).rejects.toThrow(/Too many redirects/);
    await expect(safeFetch(`${base}/big`, opts())).rejects.toMatchObject({ status: 413 });
    await expect(safeFetch(`${base}/big-chunked`, opts())).rejects.toMatchObject({ status: 413 });
    await expect(safeFetch(`${base}/slow`, { ...opts(), timeoutMs: 300 })).rejects.toMatchObject({ status: 504 });
    await expect(safeFetch(`${base}/missing`, opts())).rejects.toThrow(/HTTP 404/);
  });

  it("refuses the loopback server with the default address check", async () => {
    await expect(safeFetch(`${base}/page`, { maxBytes: 5000, extraPorts: [port] })).rejects.toThrow(/private or reserved/);
  });
});

describe("MNX-092 MCP ingest_document url + upload_url", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
  });

  afterAll(async () => {
    await db.close();
  });

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    return body.result;
  }

  function uploadWith(token: string, path: string, file: Blob, filename: string, fields: Record<string, string> = {}) {
    const form = new FormData();
    form.append("file", file, filename);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return app.request(path, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  }

  it("refuses private, metadata and non-http URLs in ingest_document", async () => {
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", "http://localhost/"]) {
      const r = await callTool("ingest_document", { url });
      expect(r.isError, url).toBe(true);
      expect(r.content[0].text).toMatch(/private|reserved|not allowed|Only http/);
    }
  });

  it("needs exactly one of content or url, and a title with content", async () => {
    expect((await callTool("ingest_document", { title: "Both", content: "some content here", url: "https://example.com/" })).isError).toBe(true);
    expect((await callTool("ingest_document", { title: "Neither" })).isError).toBe(true);
    expect((await callTool("ingest_document", { content: "content without a title" })).isError).toBe(true);
    const ok = await callTool("ingest_document", { title: "Plain text doc", content: "This is plain content to index." });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(ok.content[0].text).status).toBe("ingested");
  });

  it("issues a one-time docs upload token that applies its defaults and can't be reused", async () => {
    const r = await callTool("upload_url", { target: "docs", title: "Token Upload Doc", tier: "reference" });
    expect(r.isError).toBeFalsy();
    const grant = JSON.parse(r.content[0].text) as { token: string; upload_url: string; curl: string; expires_at: string };
    expect(grant.token).toMatch(/^mnxu_[A-Za-z0-9_-]{32}$/);
    expect(grant.upload_url).toMatch(/\/api\/docs\/upload$/);
    expect(grant.curl).toContain(grant.token);
    expect(new Date(grant.expires_at).getTime()).toBeGreaterThan(Date.now());

    // Only the hash is stored.
    const stored = await db.query<{ token_hash: string }>(`SELECT token_hash FROM upload_tokens`);
    expect(stored.rows.some((row) => row.token_hash === grant.token)).toBe(false);

    // Not valid for other endpoints or methods (and those attempts don't use it up).
    expect((await app.request("/api/me", { headers: { Authorization: `Bearer ${grant.token}` } })).status).toBe(401);
    const md = new Blob(["# Ignored heading\n\nUploaded with a one-time token, about quokka migrations."]);
    expect((await uploadWith(grant.token, "/api/skills/upload", md, "SKILL.md")).status).toBe(401);

    const res = await uploadWith(grant.token, "/api/docs/upload", md, "notes.md");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { documents: Array<{ title: string; tier: string }> };
    expect(body.documents[0].title).toBe("Token Upload Doc");

    const again = await uploadWith(grant.token, "/api/docs/upload", new Blob(["# Other\n\nanother file body"]), "b.md");
    expect(again.status).toBe(401);
  });

  it("issues a skills upload token; expired and malformed tokens are refused", async () => {
    const r = await callTool("upload_url", { target: "skills", description: "Uploaded through a token" });
    const grant = JSON.parse(r.content[0].text) as { token: string; upload_url: string };
    expect(grant.upload_url).toMatch(/\/api\/skills\/upload$/);
    const skillMd = new Blob(["---\nname: token-upload-skill\n---\n\n# Token upload skill\n\nDo the thing carefully."]);
    const res = await uploadWith(grant.token, "/api/skills/upload", skillMd, "SKILL.md");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { skill: { name: string; description: string } };
    expect(body.skill.description).toBe("Uploaded through a token");

    const r2 = await callTool("upload_url", { target: "docs" });
    const grant2 = JSON.parse(r2.content[0].text) as { token: string };
    await db.query(`UPDATE upload_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE used_at IS NULL`);
    const md = new Blob(["# Late\n\nThis upload comes too late."]);
    expect((await uploadWith(grant2.token, "/api/docs/upload", md, "late.md")).status).toBe(401);
    expect((await uploadWith("mnxu_short", "/api/docs/upload", md, "x.md")).status).toBe(401);
    expect((await uploadWith(`mnxu_${"A".repeat(32)}`, "/api/docs/upload", md, "x.md")).status).toBe(401);
  });
});
