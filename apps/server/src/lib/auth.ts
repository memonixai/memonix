import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { UserPrincipal, WorkspaceRole } from "@memonix/shared";
import { config, isAdminConsoleEnabled, ROOT_ADMIN_EMAIL } from "../config.js";
import type { DbClient } from "../db/client.js";

export type AuthMethod = "session" | "api_token";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Emails that may never be claimed through public registration (regardless of console state). */
export async function isReservedAdminEmail(db: DbClient, email: string): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  if (normalized === ROOT_ADMIN_EMAIL) return true;
  try {
    const res = await db.query<{ email: string }>(
      `SELECT email FROM instance_admins WHERE lower(email) = $1 LIMIT 1`,
      [normalized],
    );
    return res.rows.length > 0;
  } catch {
    return true;
  }
}

export async function isInstanceAdminEmail(db: DbClient, email: string): Promise<boolean> {
  if (!isAdminConsoleEnabled()) return false;
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  if (normalized === ROOT_ADMIN_EMAIL) return true;
  try {
    const res = await db.query<{ email: string }>(
      `SELECT email FROM instance_admins WHERE lower(email) = $1 LIMIT 1`,
      [normalized],
    );
    return res.rows.length > 0;
  } catch {
    return false;
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url")}`;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 32).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  const derived = scryptSync(password, salt, 32);
  const expected = Buffer.from(hexHash, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/** Prefix of every API token issued since MNX-054 (Memonix branding). */
export const API_TOKEN_PREFIX = "mnx_";
/** Prefix of tokens issued before MNX-054. Still accepted, never issued. */
export const LEGACY_API_TOKEN_PREFIX = "mymem_";

export const API_TOKEN_PATTERN = /^(?:mnx|mymem)_[A-Za-z0-9_-]{32}$/;

/** True when the bearer value is shaped like an API token (either prefix), not a session token. */
export function hasApiTokenPrefix(token: string): boolean {
  return token.startsWith(API_TOKEN_PREFIX) || token.startsWith(LEGACY_API_TOKEN_PREFIX);
}

/**
 * Fast syntactic check for API tokens (`mnx_` or legacy `mymem_` + 32 base64url chars).
 * Rejects malformed tokens before hashing or querying Postgres (MNX-073).
 */
export function isValidApiTokenFormat(token: string): boolean {
  return API_TOKEN_PATTERN.test(token);
}

export function hashApiToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function generateApiToken(): { rawToken: string; tokenHash: string; tokenPrefix: string } {
  const rawToken = `${API_TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
  return {
    rawToken,
    tokenHash: hashApiToken(rawToken),
    // Prefix + the first 8 random chars, shown in token lists.
    tokenPrefix: rawToken.slice(0, API_TOKEN_PREFIX.length + 8),
  };
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SessionMethod = "password" | "code" | "oauth";

export interface SessionClaims {
  userId: string;
  version: number;
  method: SessionMethod;
  issuedAt: number;
}

/** Signs a web session for the user's current session_version (bumped on password change). */
export async function issueSessionToken(
  db: DbClient,
  userId: string,
  method: SessionMethod = "password",
): Promise<string> {
  const res = await db.query<{ session_version: number }>(
    `SELECT session_version FROM users WHERE id = $1`,
    [userId],
  );
  return signSessionToken(userId, res.rows[0]?.session_version ?? 0, method);
}

export function signSessionToken(userId: string, version = 0, method: SessionMethod = "password"): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, ver: version, amr: method, iat: now, exp: now + SESSION_TTL_MS }),
  ).toString("base64url");
  const sig = createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): string | null {
  return verifySessionTokenWithVersion(token)?.userId ?? null;
}

export function verifySessionTokenWithVersion(token: string): SessionClaims | null {
  if (!token || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sub?: string;
      ver?: number;
      amr?: string;
      iat?: number;
      exp?: number;
    };
    if (!decoded.sub || (decoded.exp && decoded.exp < Date.now())) return null;
    return {
      userId: decoded.sub,
      version: decoded.ver ?? 0,
      method: decoded.amr === "code" ? "code" : decoded.amr === "oauth" ? "oauth" : "password",
      issuedAt: decoded.iat ?? 0,
    };
  } catch {
    return null;
  }
}

export async function loadPrincipalByUserId(
  db: DbClient,
  userId: string,
  overrides?: {
    defaultTeamId?: string | null;
    defaultProjectId?: string | null;
    defaultWorkspaceId?: string | null;
  },
): Promise<UserPrincipal | null> {
  const userRes = await db.query<{
    id: string;
    org_id: string;
    email: string;
    name: string;
    role: "admin" | "member";
    suspended_at: string | Date | null;
  }>(`SELECT id, org_id, email, name, role, suspended_at FROM users WHERE id = $1`, [userId]);

  const user = userRes.rows[0];
  if (!user || user.suspended_at) return null;

  const [teamRes, projMemberRes, wsRes] = await Promise.all([
    db.query<{ team_id: string }>(
      `SELECT team_id FROM team_members WHERE user_id = $1 ORDER BY team_id ASC`,
      [userId],
    ),
    db.query<{ project_id: string }>(
      `SELECT project_id FROM project_members WHERE user_id = $1 ORDER BY project_id ASC`,
      [userId],
    ),
    // Org admins implicitly administer every workspace in their OWN organization.
    // Cross-org memberships (joined via invite) grant only the explicit workspace_members.role.
    db.query<{ id: string; org_id: string; role: string | null }>(
      `SELECT w.id, w.org_id, wm.role
       FROM workspaces w
       LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1
       WHERE wm.user_id IS NOT NULL OR (w.org_id = $2 AND $3 = 'admin')
       ORDER BY wm.joined_at ASC NULLS LAST, w.created_at ASC`,
      [userId, user.org_id, user.role],
    ),
  ]);
  const workspaceIds = wsRes.rows.map((r) => r.id);
  const workspaceRoles: Record<string, WorkspaceRole> = {};
  const ownerWorkspaceIds: string[] = [];
  const adminWorkspaceIds: string[] = [];
  const viewerWorkspaceIds: string[] = [];

  for (const r of wsRes.rows) {
    const effectiveRole: WorkspaceRole =
      (r.role as WorkspaceRole | null) ??
      (user.role === "admin" && r.org_id === user.org_id ? "admin" : "member");
    workspaceRoles[r.id] = effectiveRole;
    if (effectiveRole === "owner") {
      ownerWorkspaceIds.push(r.id);
      adminWorkspaceIds.push(r.id);
    } else if (effectiveRole === "admin") {
      adminWorkspaceIds.push(r.id);
    } else if (effectiveRole === "viewer") {
      viewerWorkspaceIds.push(r.id);
    }
  }
  const memberWorkspaceIds = wsRes.rows.filter((r) => r.role !== null).map((r) => r.id);
  const tokenWorkspaceId =
    overrides?.defaultWorkspaceId && workspaceIds.includes(overrides.defaultWorkspaceId)
      ? overrides.defaultWorkspaceId
      : null;
  const teamIds = teamRes.rows.map((r) => r.team_id);
  const projectIds = projMemberRes.rows.map((r) => r.project_id);

  let defaultProjectId = overrides?.defaultProjectId ?? projectIds[0] ?? null;
  if (!defaultProjectId && user.role === "admin") {
    const projRes = await db.query<{ id: string }>(
      `SELECT id FROM projects WHERE org_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [user.org_id],
    );
    defaultProjectId = projRes.rows[0]?.id ?? null;
  }

  const isInstanceAdmin = await isInstanceAdminEmail(db, user.email);

  return {
    userId: user.id,
    orgId: user.org_id,
    email: user.email,
    name: user.name,
    role: user.role,
    isInstanceAdmin,
    teamIds,
    projectIds,
    workspaceIds,
    ownerWorkspaceIds,
    adminWorkspaceIds,
    viewerWorkspaceIds,
    workspaceRoles,
    defaultTeamId: overrides?.defaultTeamId ?? teamIds[0] ?? null,
    defaultProjectId,
    defaultWorkspaceId: tokenWorkspaceId ?? memberWorkspaceIds[0] ?? workspaceIds[0] ?? null,
  };
}

export async function resolvePrincipalFromBearerWithMeta(
  db: DbClient,
  bearerToken: string,
): Promise<{ principal: UserPrincipal; authMethod: AuthMethod; tokenId: string | null } | null> {
  const trimmed = bearerToken.trim();
  if (!trimmed) return null;

  // 1. Check API tokens (mnx_ or legacy mymem_ + 32 base64url chars)
  if (hasApiTokenPrefix(trimmed)) {
    if (!isValidApiTokenFormat(trimmed)) return null;
    const tokenHash = hashApiToken(trimmed);
    const res = await db.query<{
      id: string;
      user_id: string;
      team_id: string | null;
      project_id: string | null;
      workspace_id: string | null;
      workspace_locked: boolean | null;
      expires_at: string | null;
    }>(
      `SELECT id, user_id, team_id, project_id, workspace_id, workspace_locked, expires_at
       FROM api_tokens
       WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return null;

    await db.query(`UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1`, [row.id]);
    let principal = await loadPrincipalByUserId(db, row.user_id, {
      defaultTeamId: row.team_id,
      defaultProjectId: row.project_id,
      defaultWorkspaceId: row.workspace_id,
    });
    if (principal && row.workspace_locked) {
      // A locked key whose workspace was deleted, or that the user left, stops working
      // instead of silently widening to every workspace.
      principal = row.workspace_id
        ? await lockPrincipalToWorkspace(db, principal, row.workspace_id)
        : null;
    }
    return principal ? { principal, authMethod: "api_token", tokenId: row.id } : null;
  }

  // 2. Check signed session JWT token (used by Web UI)
  const session = verifySessionTokenWithVersion(trimmed);
  if (session) {
    const verRes = await db.query<{ session_version: number }>(
      `SELECT session_version FROM users WHERE id = $1`,
      [session.userId],
    );
    const current = verRes.rows[0];
    if (!current || current.session_version !== session.version) return null;
    const principal = await loadPrincipalByUserId(db, session.userId);
    return principal ? { principal, authMethod: "session", tokenId: null } : null;
  }

  return null;
}

/**
 * Confines a principal to one workspace. Used for API keys created for a joined workspace
 * and for dashboard sessions that picked a workspace at sign-in. Returns null when the
 * user has no access to that workspace.
 *
 * Every membership list is narrowed to the workspace (and its organization's groups and
 * projects), and `lockedWorkspaceId` makes buildScopeFilter hide every row that belongs
 * to another workspace: personal notes never reach a company's agents, and one company's
 * knowledge never reaches another's.
 */
export async function lockPrincipalToWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  workspaceId: string,
): Promise<UserPrincipal | null> {
  if (!principal.workspaceIds.includes(workspaceId)) return null;
  const wsRes = await db.query<{ org_id: string }>(`SELECT org_id FROM workspaces WHERE id = $1`, [
    workspaceId,
  ]);
  const lockedOrgId = wsRes.rows[0]?.org_id;
  if (!lockedOrgId) return null;

  const [teamRes, projRes] = await Promise.all([
    principal.teamIds.length
      ? db.query<{ id: string }>(
          `SELECT id FROM teams
           WHERE id = ANY($1::text[])
             AND (workspace_id = $2 OR (workspace_id IS NULL AND org_id = $3))
           ORDER BY id ASC`,
          [principal.teamIds, workspaceId, lockedOrgId],
        )
      : Promise.resolve({ rows: [] as { id: string }[] }),
    principal.projectIds.length
      ? db.query<{ id: string }>(
          `SELECT id FROM projects WHERE id = ANY($1::text[]) AND org_id = $2 ORDER BY id ASC`,
          [principal.projectIds, lockedOrgId],
        )
      : Promise.resolve({ rows: [] as { id: string }[] }),
  ]);
  const teamIds = teamRes.rows.map((r) => r.id);
  const projectIds = projRes.rows.map((r) => r.id);
  const only = (ids: string[] | undefined) => (ids ?? []).filter((id) => id === workspaceId);
  const role = principal.workspaceRoles[workspaceId];

  return {
    ...principal,
    teamIds,
    projectIds,
    workspaceIds: [workspaceId],
    ownerWorkspaceIds: only(principal.ownerWorkspaceIds),
    adminWorkspaceIds: only(principal.adminWorkspaceIds),
    viewerWorkspaceIds: only(principal.viewerWorkspaceIds),
    workspaceRoles: role ? { [workspaceId]: role } : {},
    defaultTeamId:
      principal.defaultTeamId && teamIds.includes(principal.defaultTeamId)
        ? principal.defaultTeamId
        : (teamIds[0] ?? null),
    defaultProjectId:
      principal.defaultProjectId && projectIds.includes(principal.defaultProjectId)
        ? principal.defaultProjectId
        : (projectIds[0] ?? null),
    defaultWorkspaceId: workspaceId,
    lockedWorkspaceId: workspaceId,
    lockedOrgId,
  };
}

export async function resolvePrincipalFromBearer(
  db: DbClient,
  bearerToken: string,
): Promise<UserPrincipal | null> {
  const resolved = await resolvePrincipalFromBearerWithMeta(db, bearerToken);
  return resolved?.principal ?? null;
}
