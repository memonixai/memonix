/**
 * Country of the caller, from Cloudflare's CF-IPCountry header (the droplet sits
 * behind Cloudflare). Returns an uppercase ISO 3166-1 alpha-2 code, or null when
 * the header is missing, unknown ("XX") or Tor ("T1").
 */
export function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX") return null;
  return code;
}
