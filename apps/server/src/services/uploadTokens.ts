/**
 * One-time upload tokens (MNX-092). The MCP upload_url tool creates one so an agent can
 * send a large file with curl to POST /api/docs/upload or /api/skills/upload instead of
 * streaming it through the model. A token:
 * - is `mnxu_` + 32 base64url chars; only its SHA-256 is stored;
 * - works for exactly one request to the endpoint it was made for (consumed atomically);
 * - expires after a short TTL (default 15 minutes);
 * - acts as the user who made it, confined to the same workspace if their key was locked;
 * - carries defaults (project, scope, tier, title, …) that form fields may override.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { loadPrincipalByUserId, lockPrincipalToWorkspace } from "../lib/auth.js";
import { requireNotViewer } from "./scope.js";

export const UPLOAD_TOKEN_PREFIX = "mnxu_";
const UPLOAD_TOKEN_PATTERN = /^mnxu_[A-Za-z0-9_-]{32}$/;
export const UPLOAD_TOKEN_TTL_SECONDS = 15 * 60;
export const UPLOAD_TOKEN_MAX_TTL_SECONDS = 60 * 60;

export type UploadTarget = "docs" | "skills";

/** Form-field defaults the upload route applies when the request doesn't send them. */
export type UploadDefaults = Record<string, string>;

export function isUploadToken(token: string): boolean {
  return token.startsWith(UPLOAD_TOKEN_PREFIX);
}

function hashUploadToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createUploadToken(
  db: DbClient,
  principal: UserPrincipal,
  input: { target: UploadTarget; defaults?: UploadDefaults; ttlSeconds?: number; workspace?: string },
): Promise<{ token: string; expiresAt: string }> {
  await requireNotViewer(db, principal, input.workspace);
  const ttl = Math.min(Math.max(input.ttlSeconds ?? UPLOAD_TOKEN_TTL_SECONDS, 60), UPLOAD_TOKEN_MAX_TTL_SECONDS);
  const token = UPLOAD_TOKEN_PREFIX + randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const defaults: UploadDefaults = {};
  for (const [k, v] of Object.entries(input.defaults ?? {})) {
    if (typeof v === "string" && v.trim()) defaults[k] = v.trim();
  }
  // Housekeeping: drop tokens that expired over a day ago.
  await db.query(`DELETE FROM upload_tokens WHERE expires_at < NOW() - INTERVAL '1 day'`);
  await db.query(
    `INSERT INTO upload_tokens (id, token_hash, user_id, org_id, target, workspace_id, workspace_locked, defaults, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      randomUUID(),
      hashUploadToken(token),
      principal.userId,
      principal.orgId,
      input.target,
      principal.lockedWorkspaceId ?? principal.defaultWorkspaceId ?? null,
      Boolean(principal.lockedWorkspaceId),
      JSON.stringify(defaults),
      expiresAt.toISOString(),
    ],
  );
  return { token, expiresAt: expiresAt.toISOString() };
}

/**
 * Uses up a token for one upload to `target`. Returns null when the token is malformed,
 * unknown, expired, already used, or made for the other endpoint.
 */
export async function consumeUploadToken(
  db: DbClient,
  token: string,
  target: UploadTarget,
): Promise<{ principal: UserPrincipal; defaults: UploadDefaults } | null> {
  if (!UPLOAD_TOKEN_PATTERN.test(token)) return null;
  const res = await db.query<{
    user_id: string;
    workspace_id: string | null;
    workspace_locked: boolean;
    defaults: UploadDefaults | string;
  }>(
    `UPDATE upload_tokens SET used_at = NOW()
     WHERE token_hash = $1 AND target = $2 AND used_at IS NULL AND expires_at > NOW()
     RETURNING user_id, workspace_id, workspace_locked, defaults`,
    [hashUploadToken(token), target],
  );
  const row = res.rows[0];
  if (!row) return null;
  let principal = await loadPrincipalByUserId(db, row.user_id, { defaultWorkspaceId: row.workspace_id });
  if (principal && row.workspace_locked) {
    principal = row.workspace_id ? await lockPrincipalToWorkspace(db, principal, row.workspace_id) : null;
  }
  if (!principal) return null;
  const defaults = typeof row.defaults === "string" ? (JSON.parse(row.defaults) as UploadDefaults) : row.defaults;
  return { principal, defaults: defaults ?? {} };
}
