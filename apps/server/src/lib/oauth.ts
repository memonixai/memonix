import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import type { DbClient } from "../db/client.js";
import { applyVerifiedDomainAutoJoin } from "../services/invites.js";
import { createPersonalTenant } from "../services/workspaces.js";
import { hashPassword, isReservedAdminEmail, newId, normalizeEmail } from "./auth.js";
import { DISPOSABLE_EMAIL_ERROR, isDisposableEmail, recordActivationEvent } from "../edition.js";
import { sendEmail } from "./email.js";
import { welcomeEmail } from "./emailTemplates.js";

export type OAuthProvider = "github" | "google";

export interface OAuthProfile {
  provider: OAuthProvider;
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl?: string | null;
}

export class OAuthError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 502 | 503 = 400,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

export const OAUTH_STATE_COOKIE = "mymem_oauth_state";
const STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_CODE_TTL_MS = 2 * 60 * 1000;

let customFetch: typeof fetch | null = null;

/** Test helper: override outbound OAuth HTTP calls (pass null to restore global fetch). */
export function setOAuthFetch(fn: typeof fetch | null): void {
  customFetch = fn;
}

function getFetch(): typeof fetch {
  return customFetch ?? globalThis.fetch;
}

export function getAppOrigin(): string {
  return (process.env.APP_ORIGIN?.trim() || config.appOrigin).replace(/\/+$/, "");
}

export function getGithubOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim() || config.githubClientId;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim() || config.githubClientSecret;
  const redirectUri =
    process.env.GITHUB_REDIRECT_URI?.trim() ||
    config.githubRedirectUri ||
    `${getAppOrigin()}/api/auth/oauth/github/callback`;
  return { clientId, clientSecret, redirectUri };
}

export function isGithubOAuthConfigured(): boolean {
  const { clientId, clientSecret } = getGithubOAuthConfig();
  return Boolean(clientId && clientSecret);
}

export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || config.googleClientId;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || config.googleClientSecret;
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    config.googleRedirectUri ||
    `${getAppOrigin()}/api/auth/oauth/google/callback`;
  return { clientId, clientSecret, redirectUri };
}

export function isGoogleOAuthConfigured(): boolean {
  const { clientId, clientSecret } = getGoogleOAuthConfig();
  return Boolean(clientId && clientSecret);
}

export function getEnabledOAuthProviders(): { github: boolean; google: boolean } {
  return {
    github: isGithubOAuthConfigured(),
    google: isGoogleOAuthConfigured(),
  };
}

/** Ensures post-auth redirect stays on a safe relative SPA path (never open redirect). */
export function sanitizeNextPath(next?: string | null): string {
  const raw = (next ?? "").trim();
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return "/auth";
  }
  // Reject control chars or protocol-like strings
  if (/[\r\n\t]/.test(raw)) return "/auth";
  // Root landing page does not mount AuthView, so route to /auth instead.
  if (raw === "/") return "/auth";
  return raw;
}

interface StatePayload {
  provider: OAuthProvider;
  nonce: string;
  next: string;
  exp: number;
}

export function createOAuthState(provider: OAuthProvider, next?: string | null): {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
  cookieValue: string;
  next: string;
} {
  const nonce = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const safeNext = sanitizeNextPath(next);
  const payloadObj: StatePayload = {
    provider,
    nonce,
    next: safeNext,
    exp: Date.now() + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
  return {
    state: `${payload}.${sig}`,
    nonce,
    codeVerifier,
    codeChallenge,
    cookieValue: `${nonce}.${codeVerifier}`,
    next: safeNext,
  };
}

export function verifyOAuthState(
  state: string | undefined,
  expectedProvider: OAuthProvider,
  cookieValue: string | undefined,
): StatePayload & { codeVerifier?: string } {
  if (!state || !cookieValue) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }
  const [cookieNonce, cookieVerifier] = cookieValue.split(".");
  if (!cookieNonce) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }
  const parts = state.split(".");
  if (parts.length !== 2) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }
  const [payload, sig] = parts;
  const expectedSig = createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }

  let decoded: Partial<StatePayload>;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<StatePayload>;
  } catch {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }

  if (
    decoded.provider !== expectedProvider ||
    typeof decoded.nonce !== "string" ||
    typeof decoded.exp !== "number" ||
    decoded.exp < Date.now()
  ) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }

  const nonceBuf = Buffer.from(decoded.nonce);
  const cookieBuf = Buffer.from(cookieNonce);
  if (nonceBuf.length !== cookieBuf.length || !timingSafeEqual(nonceBuf, cookieBuf)) {
    throw new OAuthError("Sign-in session expired or invalid. Please try again.", 400);
  }

  return {
    provider: decoded.provider,
    nonce: decoded.nonce,
    next: sanitizeNextPath(decoded.next),
    exp: decoded.exp,
    codeVerifier: cookieVerifier || undefined,
  };
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

export function buildGithubAuthorizeUrl(state: string): string {
  const { clientId, redirectUri } = getGithubOAuthConfig();
  if (!clientId) {
    throw new OAuthError("GitHub sign-in is not configured on this server.", 503);
  }
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", "read:user user:email");
  url.searchParams.set("state", state);
  return url.toString();
}

interface GithubEmailEntry {
  email?: string;
  primary?: boolean;
  verified?: boolean;
  visibility?: string | null;
}

function selectVerifiedGithubEmail(emails: GithubEmailEntry[]): string | null {
  const verified = emails.filter(
    (e): e is GithubEmailEntry & { email: string } =>
      e.verified === true && typeof e.email === "string" && e.email.includes("@"),
  );
  if (verified.length === 0) return null;

  const primary = verified.find((e) => e.primary === true);
  if (primary) return normalizeEmail(primary.email);

  const nonNoreply = verified.find((e) => !e.email.toLowerCase().endsWith("@users.noreply.github.com"));
  if (nonNoreply) return normalizeEmail(nonNoreply.email);

  return normalizeEmail(verified[0].email);
}

export async function fetchGithubOAuthProfile(code: string): Promise<OAuthProfile> {
  const { clientId, clientSecret, redirectUri } = getGithubOAuthConfig();
  if (!clientId || !clientSecret) {
    throw new OAuthError("GitHub sign-in is not configured on this server.", 503);
  }

  const doFetch = getFetch();
  const tokenRes = await doFetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "memonix-ai",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    throw new OAuthError("Failed to complete sign-in with GitHub.", 502);
  }

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenData.access_token) {
    throw new OAuthError(
      tokenData.error_description || "GitHub did not grant access. Please try again.",
      401,
    );
  }

  const apiHeaders = {
    Authorization: `Bearer ${tokenData.access_token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "memonix-ai",
  };

  const [userRes, emailsRes] = await Promise.all([
    doFetch("https://api.github.com/user", { headers: apiHeaders }),
    doFetch("https://api.github.com/user/emails", { headers: apiHeaders }),
  ]);

  if (!userRes.ok) {
    throw new OAuthError("Failed to read your GitHub profile.", 502);
  }

  const ghUser = (await userRes.json().catch(() => ({}))) as {
    id?: number | string;
    login?: string;
    name?: string | null;
    avatar_url?: string | null;
  };
  if (ghUser.id === undefined || ghUser.id === null) {
    throw new OAuthError("GitHub profile did not include an account ID.", 502);
  }

  if (!emailsRes.ok) {
    throw new OAuthError("Failed to read your verified GitHub email addresses.", 502);
  }

  const emailsRaw = (await emailsRes.json().catch(() => [])) as unknown;
  const emails = Array.isArray(emailsRaw) ? (emailsRaw as GithubEmailEntry[]) : [];
  const verifiedEmail = selectVerifiedGithubEmail(emails);
  if (!verifiedEmail) {
    throw new OAuthError(
      "Your GitHub account does not have a verified email address. Verify an email in GitHub settings and try again.",
      403,
    );
  }

  const displayName = (ghUser.name || ghUser.login || verifiedEmail.split("@")[0] || "GitHub User")
    .trim()
    .slice(0, 80);

  return {
    provider: "github",
    providerAccountId: String(ghUser.id),
    email: verifiedEmail,
    emailVerified: true,
    name: displayName.length >= 2 ? displayName : `${displayName} User`,
    avatarUrl: ghUser.avatar_url ?? null,
  };
}

export function buildGoogleAuthorizeUrl(state: string, codeChallenge: string): string {
  const { clientId, redirectUri } = getGoogleOAuthConfig();
  if (!clientId) {
    throw new OAuthError("Google sign-in is not configured on this server.", 503);
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export async function fetchGoogleOAuthProfile(
  code: string,
  codeVerifier?: string,
): Promise<OAuthProfile> {
  const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();
  if (!clientId || !clientSecret) {
    throw new OAuthError("Google sign-in is not configured on this server.", 503);
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  if (codeVerifier) {
    params.set("code_verifier", codeVerifier);
  }

  const doFetch = getFetch();
  const tokenRes = await doFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenRes.ok || !tokenData.access_token) {
    if (tokenData.error) {
      throw new OAuthError(
        tokenData.error_description || "Google did not grant access. Please try again.",
        401,
      );
    }
    throw new OAuthError("Failed to complete sign-in with Google.", 502);
  }

  const userRes = await doFetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: "application/json",
    },
  });

  if (!userRes.ok) {
    throw new OAuthError("Failed to read your Google profile.", 502);
  }

  const googleUser = (await userRes.json().catch(() => ({}))) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string | null;
    picture?: string | null;
  };

  if (!googleUser.sub || typeof googleUser.sub !== "string") {
    throw new OAuthError("Google profile did not include an account ID.", 502);
  }

  if (
    googleUser.email_verified !== true ||
    typeof googleUser.email !== "string" ||
    !googleUser.email.includes("@")
  ) {
    throw new OAuthError(
      "Your Google account does not have a verified email address. Verify your email in Google settings and try again.",
      403,
    );
  }

  const verifiedEmail = normalizeEmail(googleUser.email);
  const displayName = (googleUser.name || verifiedEmail.split("@")[0] || "Google User")
    .trim()
    .slice(0, 80);

  return {
    provider: "google",
    providerAccountId: googleUser.sub,
    email: verifiedEmail,
    emailVerified: true,
    name: displayName.length >= 2 ? displayName : `${displayName} User`,
    avatarUrl: googleUser.picture ?? null,
  };
}

/**
 * Shared OAuth account resolution & linking:
 * 1. If (provider, providerAccountId) is already linked -> sign in that user.
 * 2. Else if an account exists with the verified email -> link & sign in that user
 *    (if the existing row was unverified, rotate its password hash so a squatter cannot use it).
 * 3. Else create a new isolated personal tenant with email_verified_at = NOW(), link, and send welcome email.
 */
export async function resolveOrCreateOAuthUser(
  db: DbClient,
  profile: OAuthProfile,
  ip?: string,
): Promise<{ userId: string; email: string; isNewUser: boolean }> {
  const email = normalizeEmail(profile.email);
  if (!profile.emailVerified || !email || !email.includes("@")) {
    throw new OAuthError("Your account must have a verified email address to sign in.", 403);
  }

  // 1. Existing OAuth link by (provider, provider_account_id)
  const linkedRes = await db.query<{ user_id: string }>(
    `SELECT user_id FROM oauth_accounts WHERE provider = $1 AND provider_account_id = $2 LIMIT 1`,
    [profile.provider, profile.providerAccountId],
  );
  const linkedUserId = linkedRes.rows[0]?.user_id;
  if (linkedUserId) {
    await db.query(
      `UPDATE oauth_accounts SET provider_email = $3, updated_at = NOW()
       WHERE provider = $1 AND provider_account_id = $2`,
      [profile.provider, profile.providerAccountId, email],
    );
    const userRes = await db.query<{ id: string; email: string; email_verified_at: string | null }>(
      `SELECT id, email, email_verified_at FROM users WHERE id = $1 LIMIT 1`,
      [linkedUserId],
    );
    const user = userRes.rows[0];
    if (user) {
      if (!user.email_verified_at) {
        await db.query(
          `UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1`,
          [user.id],
        );
        await recordActivationEvent(db, user.id, "verified", { method: "oauth" });
      }
      await applyVerifiedDomainAutoJoin(db, user.id, user.email, { ip });
      return { userId: user.id, email: user.email, isNewUser: false };
    }
  }

  // 2. Link to existing account by verified email
  const existingRes = await db.query<{
    id: string;
    email: string;
    name: string;
    email_verified_at: string | null;
  }>(`SELECT id, email, name, email_verified_at FROM users WHERE lower(email) = lower($1) LIMIT 1`, [
    email,
  ]);
  const existing = existingRes.rows[0];
  if (existing) {
    const wasUnverified = !existing.email_verified_at;
    if (wasUnverified) {
      // Unverified password signup: OAuth proved inbox ownership, so invalidate any
      // unverified squatter password and mark the email verified.
      await db.query(
        `UPDATE users
         SET email_verified_at = NOW(),
             password_hash = $2,
             session_version = session_version + 1
         WHERE id = $1`,
        [existing.id, hashPassword(randomBytes(32).toString("hex"))],
      );
      await recordActivationEvent(db, existing.id, "verified", { method: "oauth" });
      await sendEmail({ to: existing.email, ...welcomeEmail({ name: existing.name }) });
    }

    await db.query(
      `INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, provider_email)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, provider_account_id)
       DO UPDATE SET user_id = EXCLUDED.user_id, provider_email = EXCLUDED.provider_email, updated_at = NOW()`,
      [newId("oauth"), existing.id, profile.provider, profile.providerAccountId, email],
    );

    await applyVerifiedDomainAutoJoin(db, existing.id, existing.email, { ip });
    return { userId: existing.id, email: existing.email, isNewUser: false };
  }

  // 3. New user signup: block reserved admin emails from public registration
  if (await isReservedAdminEmail(db, email)) {
    throw new OAuthError("This email address is reserved.", 403);
  }
  if (isDisposableEmail(email)) {
    throw new OAuthError(DISPOSABLE_EMAIL_ERROR, 403);
  }

  const { userId } = await createPersonalTenant(db, {
    name: profile.name,
    email,
    passwordHash: hashPassword(randomBytes(32).toString("hex")),
    emailVerified: true,
  });

  await db.query(
    `INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, provider_email)
     VALUES ($1, $2, $3, $4, $5)`,
    [newId("oauth"), userId, profile.provider, profile.providerAccountId, email],
  );

  await sendEmail({ to: email, ...welcomeEmail({ name: profile.name }) });
  await applyVerifiedDomainAutoJoin(db, userId, email, { ip });
  return { userId, email, isNewUser: true };
}

function hashExchangeCode(rawCode: string): string {
  return createHash("sha256").update(rawCode).digest("hex");
}

export async function issueOAuthExchangeCode(
  db: DbClient,
  userId: string,
  provider: OAuthProvider,
): Promise<string> {
  const rawCode = randomBytes(32).toString("base64url");
  const codeHash = hashExchangeCode(rawCode);
  const expiresAt = new Date(Date.now() + EXCHANGE_CODE_TTL_MS).toISOString();

  // Opportunistic cleanup of old codes
  await db.query(`DELETE FROM oauth_exchange_codes WHERE expires_at < NOW()`).catch(() => {});
  await db.query(
    `INSERT INTO oauth_exchange_codes (code_hash, user_id, provider, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [codeHash, userId, provider, expiresAt],
  );
  return rawCode;
}

export async function consumeOAuthExchangeCode(
  db: DbClient,
  rawCode: string,
): Promise<{ userId: string; provider: string } | null> {
  const trimmed = rawCode.trim();
  if (!trimmed) return null;
  const codeHash = hashExchangeCode(trimmed);
  const res = await db.query<{ user_id: string; provider: string }>(
    `UPDATE oauth_exchange_codes
     SET used_at = NOW()
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > NOW()
     RETURNING user_id, provider`,
    [codeHash],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { userId: row.user_id, provider: row.provider };
}
