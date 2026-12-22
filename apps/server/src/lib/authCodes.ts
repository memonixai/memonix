import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import type { DbClient } from "../db/client.js";
import { newId } from "./auth.js";
import { sendEmail } from "./email.js";
import { authCodeEmail } from "./emailTemplates.js";

// ── Password policy ─────────────────────────────────────────────────────────
// Length + blocklist instead of character-class rules (NIST SP 800-63B). Most sign-ins use
// email codes, so the password is the fallback, not the main lock.

export const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MIN_DISTINCT = 5;

const COMMON_PASSWORDS = new Set([
  "1234567890", "0123456789", "12345678910", "1234512345", "1122334455", "0987654321",
  "qwertyuiop", "asdfghjkl;", "zxcvbnm123", "1q2w3e4r5t", "q1w2e3r4t5", "qwerty1234",
  "qwerty12345", "password12", "password123", "password1234", "passw0rd12", "p@ssw0rd12",
  "iloveyou12", "letmein123", "welcome123", "abc1234567", "abcdefghij", "admin12345",
  "administrator", "football12", "baseball12", "princess12", "sunshine12", "monkey1234",
  "dragon1234", "superman12", "trustno1234", "changeme123", "memonix123", "memonixai1",
  "mymem12345", "123qweasdzxc", "qazwsxedcrfv", "1qaz2wsx3edc", "zaq12wsxcde3",
]);

/** Returns an error message, or null when the password is acceptable. */
export function checkPassword(password: string, email?: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > 128) return "Password must be at most 128 characters.";
  if (new Set(password).size < PASSWORD_MIN_DISTINCT) {
    return `Password must use at least ${PASSWORD_MIN_DISTINCT} different characters.`;
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return "That password is too common. Choose another.";
  const local = email?.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && lower.includes(local)) {
    return "Password must not contain your email name.";
  }
  return null;
}

// ── Email codes ─────────────────────────────────────────────────────────────

export type CodePurpose = "signup" | "login";

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const SENDS_PER_EMAIL = 3;
const SENDS_PER_IP = 10;

function hashCode(codeId: string, code: string): string {
  return createHmac("sha256", config.sessionSecret).update(`${codeId}:${code}`).digest("hex");
}

// Per-IP send limit, in memory (one server process). MNX-012 adds general rate limiting.
const ipSends = new Map<string, number[]>();

function ipAllowed(ip: string): boolean {
  const now = Date.now();
  const recent = (ipSends.get(ip) ?? []).filter((t) => now - t < SEND_WINDOW_MS);
  if (recent.length >= SENDS_PER_IP) {
    ipSends.set(ip, recent);
    return false;
  }
  recent.push(now);
  ipSends.set(ip, recent);
  if (ipSends.size > 10_000) {
    for (const [key, times] of ipSends) {
      if (times.every((t) => now - t >= SEND_WINDOW_MS)) ipSends.delete(key);
    }
  }
  return true;
}

/** Test helper: clear the in-memory per-IP counters. */
export function resetCodeRateLimits(): void {
  ipSends.clear();
}

/**
 * Issues a fresh code for the user and emails it. Older unused codes are cancelled.
 * Returns false (and sends nothing) when a send limit is hit; callers must not reveal that
 * to the client beyond a generic answer.
 */
export async function issueCode(
  db: DbClient,
  user: { id: string; email: string },
  purpose: CodePurpose,
  ip: string,
): Promise<boolean> {
  const recent = await db.query<{ n: string | number }>(
    `SELECT COUNT(*) AS n FROM auth_codes WHERE user_id = $1 AND created_at > $2`,
    [user.id, new Date(Date.now() - SEND_WINDOW_MS).toISOString()],
  );
  if (Number(recent.rows[0]?.n ?? 0) >= SENDS_PER_EMAIL) return false;
  if (!ipAllowed(ip)) return false;

  await db.query(`UPDATE auth_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`, [user.id]);

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const id = newId("acd");
  await db.query(
    `INSERT INTO auth_codes (id, user_id, purpose, code_hash, expires_at, request_ip)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, user.id, purpose, hashCode(id, code), new Date(Date.now() + CODE_TTL_MS).toISOString(), ip],
  );
  await sendEmail({ to: user.email, ...authCodeEmail({ purpose, code, email: user.email }) });
  return true;
}

/** Checks a code against the user's latest live code. Marks it used on success. */
export async function verifyCode(db: DbClient, userId: string, code: string): Promise<boolean> {
  const res = await db.query<{ id: string; code_hash: string; attempts: number; expires_at: string }>(
    `SELECT id, code_hash, attempts, expires_at FROM auth_codes
     WHERE user_id = $1 AND used_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) return false;
  if (new Date(row.expires_at).getTime() < Date.now() || row.attempts >= CODE_MAX_ATTEMPTS) return false;

  const expected = Buffer.from(row.code_hash, "hex");
  const actual = Buffer.from(hashCode(row.id, code.trim()), "hex");
  if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
    // Conditional update so two concurrent requests can't both use the same code.
    const used = await db.query(
      `UPDATE auth_codes SET used_at = NOW() WHERE id = $1 AND used_at IS NULL RETURNING id`,
      [row.id],
    );
    return used.rows.length === 1;
  }
  await db.query(`UPDATE auth_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
  return false;
}
