import type { SearchScope, UserPrincipal, WorkspaceRole } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { extractGitHubRepos } from "./github.js";

/**
 * Resolves a project slug, ID, or GitHub repo URL into a project ID within the caller's org.
 */
export async function resolveProjectId(
  db: DbClient,
  orgId: string,
  projectRef?: string | null,
): Promise<string | null> {
  if (!projectRef) return null;
  const trimmed = projectRef.trim();
  const gh = extractGitHubRepos(trimmed)[0];
  if (gh) {
    const res = await db.query<{ id: string }>(
      `SELECT id FROM projects
       WHERE org_id = $1 AND (lower(repo_url) = lower($2) OR lower(repo_url) = lower($3))
       LIMIT 1`,
      [orgId, gh.repoUrl, `${gh.repoUrl}.git`],
    );
    if (res.rows[0]?.id) return res.rows[0].id;
  }

  const res = await db.query<{ id: string }>(
    `SELECT id FROM projects WHERE org_id = $1 AND (id = $2 OR slug = $2) LIMIT 1`,
    [orgId, trimmed],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Resolves a team slug, ID, or name into a team ID within the caller's org.
 */
export async function resolveTeamId(
  db: DbClient,
  orgId: string,
  teamRef?: string | null,
  allowedIds?: string[],
): Promise<string | null> {
  if (!teamRef) return null;
  const trimmed = teamRef.trim();
  if (allowedIds && allowedIds.length > 0) {
    const res = await db.query<{ id: string }>(
      `SELECT id FROM teams
       WHERE (org_id = $1 OR id = ANY($3::text[]))
         AND (id = $2 OR slug = $2 OR lower(name) = lower($2))
       ORDER BY (org_id = $1) DESC
       LIMIT 1`,
      [orgId, trimmed, allowedIds],
    );
    return res.rows[0]?.id ?? null;
  }
  const res = await db.query<{ id: string }>(
    `SELECT id FROM teams WHERE org_id = $1 AND (id = $2 OR slug = $2 OR lower(name) = lower($2)) LIMIT 1`,
    [orgId, trimmed],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Resolves a workspace slug, ID, or name into a workspace ID within the caller's org
 * (or any workspace the caller is explicitly a member of via allowedIds).
 */
export async function resolveWorkspaceId(
  db: DbClient,
  orgId: string,
  workspaceRef?: string | null,
  allowedIds?: string[],
): Promise<string | null> {
  if (!workspaceRef) return null;
  const trimmed = workspaceRef.trim();
  if (allowedIds && allowedIds.length > 0) {
    const res = await db.query<{ id: string }>(
      `SELECT id FROM workspaces
       WHERE (org_id = $1 OR id = ANY($3::text[]))
         AND (id = $2 OR slug = $2 OR lower(name) = lower($2))
       ORDER BY (org_id = $1) DESC
       LIMIT 1`,
      [orgId, trimmed, allowedIds],
    );
    return res.rows[0]?.id ?? null;
  }
  const res = await db.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE org_id = $1 AND (id = $2 OR slug = $2 OR lower(name) = lower($2)) LIMIT 1`,
    [orgId, trimmed],
  );
  return res.rows[0]?.id ?? null;
}

/** Raised by services when the caller lacks permission; routes map it to an HTTP status. */
export class AccessError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 403,
  ) {
    super(message);
    this.name = "AccessError";
  }
}

export function getWorkspaceRole(
  principal: UserPrincipal,
  workspaceId: string | null,
): WorkspaceRole | null {
  if (!workspaceId) return null;
  return principal.workspaceRoles?.[workspaceId] ?? null;
}

export function isWorkspaceOwner(principal: UserPrincipal, workspaceId: string | null): boolean {
  return !!workspaceId && (principal.ownerWorkspaceIds ?? []).includes(workspaceId);
}

export function isWorkspaceAdmin(principal: UserPrincipal, workspaceId: string | null): boolean {
  return !!workspaceId && principal.adminWorkspaceIds.includes(workspaceId);
}

export function isWorkspaceViewer(principal: UserPrincipal, workspaceId: string | null): boolean {
  return !!workspaceId && (principal.viewerWorkspaceIds ?? []).includes(workspaceId);
}

/**
 * Throws 403 if the caller holds the read-only `viewer` role in the given workspace.
 */
export function requireNotViewerWorkspaceId(
  principal: UserPrincipal,
  workspaceId: string | null | undefined,
): void {
  if (workspaceId && isWorkspaceViewer(principal, workspaceId)) {
    throw new AccessError("Workspace viewers have read-only access", 403);
  }
}

/**
 * Resolves the target workspace (explicit `workspaceRef` or caller's default workspace)
 * and throws 403 if the caller holds the read-only `viewer` role in it.
 */
export async function requireNotViewer(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef?: string | null,
): Promise<void> {
  const targetWorkspaceId = workspaceRef
    ? await resolveWorkspaceId(db, principal.orgId, workspaceRef, principal.workspaceIds)
    : principal.defaultWorkspaceId;
  requireNotViewerWorkspaceId(principal, targetWorkspaceId);
}

/**
 * Resolves the target workspace for a write into workspace scope and verifies the caller
 * administers it. Members can never create, edit, move, or delete workspace content.
 */
export async function requireWorkspaceAdminTarget(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef?: string | null,
): Promise<string> {
  const resolved = workspaceRef
    ? await resolveWorkspaceId(db, principal.orgId, workspaceRef, principal.workspaceIds)
    : principal.defaultWorkspaceId;
  if (!resolved) {
    throw new AccessError("Target workspace not found", workspaceRef ? 404 : 400);
  }
  if (!isWorkspaceAdmin(principal, resolved)) {
    throw new AccessError("Only workspace admins can manage workspace-scoped content", 403);
  }
  return resolved;
}

/**
 * True when a row lies outside the caller's workspace lock (see buildScopeFilter).
 * For by-id writes that don't go through buildScopeFilter.
 */
export function isOutsideWorkspaceLock(
  principal: UserPrincipal,
  row: { workspace_id: string | null; org_id: string },
): boolean {
  const locked = principal.lockedWorkspaceId;
  if (!locked) return false;
  if (row.workspace_id) return row.workspace_id !== locked;
  return row.org_id !== (principal.lockedOrgId ?? principal.orgId);
}

/**
 * The workspace a new private/project/group item is tagged with: the locked workspace,
 * so it stays inside it, or null for unlocked callers (the historical behaviour).
 */
export function lockedWorkspaceTag(principal: UserPrincipal): string | null {
  return principal.lockedWorkspaceId ?? null;
}

/**
 * Builds a parameterized SQL WHERE clause enforcing multi-tenant & scope isolation.
 * Never trusts user_id or org_id from LLM input — always derives from `principal`.
 *
 * Access rules:
 * - private: only items owned by principal
 * - project: only items in projects the principal is a member of
 * - team: only items in specific teams the principal is a member of
 * - workspace: only items in workspaces the principal belongs to
 * - org: all org-scoped items in principal's org
 */
export function buildScopeFilter(options: {
  alias?: string;
  principal: UserPrincipal;
  scope: SearchScope;
  projectId?: string | null;
  teamId?: string | null;
  workspaceId?: string | null;
  startParamIndex: number;
}): { sql: string; params: unknown[]; nextParamIndex: number } {
  const p = options.alias ? `${options.alias}.` : "";
  const params: unknown[] = [];
  let idx = options.startParamIndex;

  const push = (val: unknown): string => {
    params.push(val);
    return `$${idx++}`;
  };

  const clauses: string[] = [];

  const hasProjects = options.principal.projectIds.length > 0;
  const hasTeams = options.principal.teamIds.length > 0;
  const workspaceIds = options.principal.workspaceIds ?? [];
  const hasWorkspaces = workspaceIds.length > 0;

  if (options.scope === "private") {
    const orgParam = push(options.principal.orgId);
    const ownerParam = push(options.principal.userId);
    clauses.push(`${p}org_id = ${orgParam}`);
    clauses.push(`${p}scope = 'private' AND ${p}owner_id = ${ownerParam}`);
  } else if (options.scope === "project") {
    clauses.push(`${p}scope = 'project'`);
    if (!hasProjects) {
      clauses.push("FALSE");
    } else if (options.projectId) {
      if (!options.principal.projectIds.includes(options.projectId)) {
        clauses.push("FALSE");
      } else {
        const projParam = push(options.projectId);
        clauses.push(`${p}project_id = ${projParam}`);
      }
    } else {
      const projsParam = push(options.principal.projectIds);
      clauses.push(`${p}project_id = ANY(${projsParam}::text[])`);
    }
  } else if (options.scope === "team") {
    clauses.push(`${p}scope = 'team'`);
    if (!hasTeams) {
      clauses.push("FALSE");
    } else if (options.teamId) {
      if (!options.principal.teamIds.includes(options.teamId)) {
        clauses.push("FALSE");
      } else {
        const teamParam = push(options.teamId);
        clauses.push(`${p}team_id = ${teamParam}`);
      }
    } else {
      const teamsParam = push(options.principal.teamIds);
      clauses.push(`${p}team_id = ANY(${teamsParam}::text[])`);
    }
  } else if (options.scope === "workspace") {
    clauses.push(`${p}scope = 'workspace'`);
    if (!hasWorkspaces) {
      clauses.push("FALSE");
    } else if (options.workspaceId) {
      if (!workspaceIds.includes(options.workspaceId)) {
        clauses.push("FALSE");
      } else {
        const wsParam = push(options.workspaceId);
        clauses.push(`${p}workspace_id = ${wsParam}`);
      }
    } else {
      const wsParam = push(workspaceIds);
      clauses.push(`${p}workspace_id = ANY(${wsParam}::text[])`);
    }
  } else if (options.scope === "org") {
    const orgParam = push(options.principal.orgId);
    clauses.push(`${p}org_id = ${orgParam}`);
    clauses.push(`${p}scope = 'org'`);
  } else {
    // scope === 'all': merge private (owned by user) + allowed project + allowed team + allowed workspace + own org
    const orgParam = push(options.principal.orgId);
    const ownerParam = push(options.principal.userId);
    const orParts: string[] = [
      `(${p}scope = 'private' AND ${p}owner_id = ${ownerParam})`,
      `(${p}scope = 'org' AND ${p}org_id = ${orgParam})`,
    ];

    if (hasTeams) {
      if (options.teamId) {
        if (options.principal.teamIds.includes(options.teamId)) {
          const teamParam = push(options.teamId);
          orParts.push(`(${p}scope = 'team' AND ${p}team_id = ${teamParam})`);
        }
      } else {
        const teamsParam = push(options.principal.teamIds);
        orParts.push(`(${p}scope = 'team' AND ${p}team_id = ANY(${teamsParam}::text[]))`);
      }
    }

    if (hasWorkspaces) {
      if (options.workspaceId) {
        if (workspaceIds.includes(options.workspaceId)) {
          const wsParam = push(options.workspaceId);
          orParts.push(`(${p}scope = 'workspace' AND ${p}workspace_id = ${wsParam})`);
        }
      } else {
        const wsParam = push(workspaceIds);
        orParts.push(`(${p}scope = 'workspace' AND ${p}workspace_id = ANY(${wsParam}::text[]))`);
      }
    }

    if (hasProjects) {
      if (options.projectId) {
        if (options.principal.projectIds.includes(options.projectId)) {
          const projParam = push(options.projectId);
          orParts.push(`(${p}scope = 'project' AND ${p}project_id = ${projParam})`);
        }
      } else {
        const projsParam = push(options.principal.projectIds);
        orParts.push(`(${p}scope = 'project' AND ${p}project_id = ANY(${projsParam}::text[]))`);
      }
    }

    clauses.push(`(${orParts.join(" OR ")})`);
  }

  // Workspace lock (API key for a joined workspace, or a dashboard session that picked
  // one): only rows tagged with that workspace, or untagged rows of its organization.
  const locked = options.principal.lockedWorkspaceId;
  if (locked) {
    const wsParam = push(locked);
    const orgParam = push(options.principal.lockedOrgId ?? options.principal.orgId);
    clauses.push(
      `(${p}workspace_id = ${wsParam} OR (${p}workspace_id IS NULL AND ${p}org_id = ${orgParam}))`,
    );
  }

  return {
    sql: clauses.join(" AND "),
    params,
    nextParamIndex: idx,
  };
}
