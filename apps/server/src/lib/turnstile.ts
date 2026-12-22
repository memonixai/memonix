// Cloudflare Turnstile bot check for public forms (MNX-039).
// Off unless both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set, so local dev,
// tests and self-hosted installs work without it. MCP and API-token traffic never
// goes through it: only the browser forms (sign-up, sign-in, email code, self-host inquiry).
import { captureError } from "./monitoring.js";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const VERIFY_TIMEOUT_MS = 5000;

export const TURNSTILE_ERROR = "Please complete the security check and try again.";

export interface TurnstileResult {
  ok: boolean;
  /** missing | invalid | unavailable */
  reason?: string;
}

type Verifier = (token: string, ip: string, secretKey: string) => Promise<TurnstileResult>;

let verifierOverride: Verifier | null = null;

/** Tests swap the network call; pass null to restore it. */
export function setTurnstileVerifier(verifier: Verifier | null): void {
  verifierOverride = verifier;
}

export function readTurnstileConfig(env: NodeJS.ProcessEnv = process.env) {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim() ?? "";
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  return { siteKey, secretKey, enabled: Boolean(siteKey && secretKey) };
}

/** The public site key for the web widget, or null when Turnstile is off. */
export function turnstileSiteKey(): string | null {
  const cfg = readTurnstileConfig();
  return cfg.enabled ? cfg.siteKey : null;
}

async function siteverify(token: string, ip: string, secretKey: string): Promise<TurnstileResult> {
  const form = new URLSearchParams({ secret: secretKey, response: token });
  if (ip && ip !== "unknown") form.set("remoteip", ip);
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    const data = (await res.json()) as {
      success?: boolean;
      "error-codes"?: string[];
      hostname?: string;
      action?: string;
    };
    if (data.success) return { ok: true };
    const codes = data["error-codes"] ?? [];
    console.warn(
      `[turnstile] rejected: codes=${codes.join(",") || "none"} hostname=${data.hostname ?? "-"} tokenLength=${token.length}`,
    );
    // A wrong secret is our bug, not the visitor's: report it.
    if (codes.some((c) => c.includes("secret"))) {
      captureError(new Error(`Turnstile siteverify rejected the secret: ${codes.join(",")}`));
    }
    return { ok: false, reason: "invalid" };
  } catch (err) {
    // Fail closed: if Cloudflare can't be reached the form asks the visitor to retry.
    captureError(err, { route: "turnstile/siteverify" });
    return { ok: false, reason: "unavailable" };
  }
}

export async function verifyTurnstile(token: unknown, ip: string): Promise<TurnstileResult> {
  const cfg = readTurnstileConfig();
  if (!cfg.enabled) return { ok: true };
  if (typeof token !== "string" || !token.trim() || token.length > 2048) {
    console.warn(`[turnstile] rejected: no usable token (type=${typeof token})`);
    return { ok: false, reason: "missing" };
  }
  return (verifierOverride ?? siteverify)(token.trim(), ip, cfg.secretKey);
}
