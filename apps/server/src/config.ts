// ROOT_ADMIN_NAME / ROOT_ADMIN_EMAIL override the root admin, e.g. for the demo
// recording server (scripts/record-dashboard-demo.mjs) or a self-hosted install. The hosted cloud
// sets both in docker-compose.prod.yml; the defaults are placeholders, not a real person.
export const ROOT_ADMIN_NAME = process.env.ROOT_ADMIN_NAME?.trim() || "Memonix Admin";
export const ROOT_ADMIN_EMAIL = process.env.ROOT_ADMIN_EMAIL?.trim().toLowerCase() || "admin@memonix.local";

export function isAdminConsoleEnabled(): boolean {
  const raw = process.env.ENABLE_ADMIN_CONSOLE?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  // Secure by default: self-hosted / production instances do not expose /admin
  // unless ENABLE_ADMIN_CONSOLE=true is explicitly configured.
  return process.env.NODE_ENV !== "production";
}

/**
 * Only trust the X-Real-IP header set by Caddy when explicitly enabled via TRUST_PROXY=true.
 * Secure by default so direct connections cannot spoof proxy headers (MNX-073).
 */
export function isTrustProxyEnabled(): boolean {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export const DEFAULT_DEV_SESSION_SECRET = "mymem-dev-secret-change-me";
const MIN_PRODUCTION_SESSION_SECRET_LEN = 32;

/**
 * Fail fast in production if SESSION_SECRET is unset, still the public dev default,
 * or too short to resist offline guessing (MNX-038).
 */
export function assertProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== "production") return;
  const secret = env.SESSION_SECRET?.trim() || "";
  if (!secret || secret === DEFAULT_DEV_SESSION_SECRET) {
    throw new Error(
      "SESSION_SECRET must be set to a strong random value in production (refusing to start with the default dev secret).",
    );
  }
  if (secret.length < MIN_PRODUCTION_SESSION_SECRET_LEN) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_PRODUCTION_SESSION_SECRET_LEN} characters in production.`,
    );
  }
  // MNX-062: stored third-party secrets (tool headers/env) are encrypted with this key.
  const encKey = env.ENCRYPTION_KEY?.trim() || "";
  if (encKey.length < MIN_PRODUCTION_SESSION_SECRET_LEN) {
    throw new Error(
      `ENCRYPTION_KEY must be set to at least ${MIN_PRODUCTION_SESSION_SECRET_LEN} random characters in production (e.g. openssl rand -hex 32).`,
    );
  }
  if (encKey === secret) {
    throw new Error("ENCRYPTION_KEY must differ from SESSION_SECRET.");
  }
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? "0.0.0.0",
  databaseUrl: process.env.DATABASE_URL?.trim() || "",
  pgliteDataDir: process.env.PGLITE_DATA_DIR?.trim() || ".data/pglite",
  appOrigin: process.env.APP_ORIGIN?.trim() || "http://localhost:5173",
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
  sessionSecret: process.env.SESSION_SECRET?.trim() || DEFAULT_DEV_SESSION_SECRET,
  embeddingProvider: (process.env.EMBEDDING_PROVIDER?.trim() || "local") as "local" | "openai",
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || "",
  embeddingModel: process.env.EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
  embeddingDims: 384,
  selfHostNotifyEmail: process.env.SELF_HOST_NOTIFY_EMAIL?.trim() || ROOT_ADMIN_EMAIL,
  supportEmail: process.env.SUPPORT_EMAIL?.trim() || "support@memonix.dev",
  securityEmail: process.env.SECURITY_EMAIL?.trim() || "security@memonix.dev",
  supportNotifyEmail:
    process.env.SUPPORT_NOTIFY_EMAIL?.trim() ||
    process.env.SELF_HOST_NOTIFY_EMAIL?.trim() ||
    ROOT_ADMIN_EMAIL,
  supportInboundSecret: process.env.SUPPORT_INBOUND_SECRET?.trim() || "",
  resendApiKey: process.env.RESEND_API_KEY?.trim() || "",
  resendFromEmail: process.env.RESEND_FROM_EMAIL?.trim() || "Memonix AI <onboarding@resend.dev>",
  githubClientId: process.env.GITHUB_CLIENT_ID?.trim() || "",
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET?.trim() || "",
  githubRedirectUri: process.env.GITHUB_REDIRECT_URI?.trim() || "",
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || "",
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI?.trim() || "",
  selfHosted:
    process.env.SELF_HOSTED?.trim().toLowerCase() === "true" ||
    process.env.SELF_HOSTED?.trim() === "1",
};
