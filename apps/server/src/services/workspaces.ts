import { randomBytes } from "node:crypto";
import type {
  HarnessType,
  MemberSummary,
  MemoryScope,
  UserPrincipal,
  WorkspaceDefaultRole,
  WorkspaceRole,
  WorkspaceSessionRecord,
  WorkspaceStats,
  WorkspaceStatsWindow,
  WorkspaceSummary,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import {
  AccessError,
  isWorkspaceAdmin,
  isWorkspaceOwner,
  resolveWorkspaceId,
} from "./scope.js";
import { slugify } from "./skills.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanAddWorkspaceMember, assertCanCreateWorkspace, recordActivationEvent } from "../edition.js";

interface WorkspaceRow {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  description: string | null;
  default_role?: WorkspaceDefaultRole | null;
  created_at: string;
}

const WINDOW_DAYS: Record<WorkspaceStatsWindow, number> = { "7d": 7, "30d": 30, "90d": 90 };

/**
 * Resolves a workspace reference the caller owns. Throws 404 when the workspace is unknown
 * or invisible to the caller, 403 when they are not an owner.
 * Gates owner-only actions: billing, workspace deletion, and ownership transfer.
 */
export async function requireOwnedWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  action = "perform this action",
): Promise<string> {
  const id = await resolveWorkspaceId(db, principal.orgId, workspaceRef, principal.workspaceIds);
  if (!id || !principal.workspaceIds.includes(id)) {
    throw new AccessError("Workspace not found", 404);
  }
  if (!isWorkspaceOwner(principal, id)) {
    throw new AccessError(`Only workspace owners can ${action}`, 403);
  }
  return id;
}

/**
 * Resolves a workspace reference the caller administers (owner or admin). Throws 404 when
 * the workspace is unknown or invisible to the caller, 403 when they are a member or viewer.
 */
export async function requireAdministeredWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
): Promise<string> {
  const id = await resolveWorkspaceId(db, principal.orgId, workspaceRef, principal.workspaceIds);
  if (!id || !principal.workspaceIds.includes(id)) {
    throw new AccessError("Workspace not found", 404);
  }
  if (!isWorkspaceAdmin(principal, id)) {
    throw new AccessError("Workspace admin access required", 403);
  }
  return id;
}

async function loadMembers(db: DbClient, workspaceIds: string[]): Promise<Map<string, MemberSummary[]>> {
  const map = new Map<string, MemberSummary[]>();
  if (workspaceIds.length === 0) return map;
  const res = await db.query<{
    workspace_id: string;
    user_id: string;
    name: string;
    email: string;
    role: string;
  }>(
    `SELECT wm.workspace_id, u.id AS user_id, u.name, u.email, wm.role
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = ANY($1::text[])
     ORDER BY CASE wm.role
                WHEN 'owner' THEN 0
                WHEN 'admin' THEN 1
                WHEN 'member' THEN 2
                WHEN 'viewer' THEN 3
                ELSE 4
              END ASC,
              u.name ASC`,
    [workspaceIds],
  );
  for (const r of res.rows) {
    const list = map.get(r.workspace_id) ?? [];
    list.push({ userId: r.user_id, name: r.name, email: r.email, role: r.role });
    map.set(r.workspace_id, list);
  }
  return map;
}

export async function listWorkspaces(
  db: DbClient,
  principal: UserPrincipal,
): Promise<WorkspaceSummary[]> {
  if (principal.workspaceIds.length === 0) return [];
  const res = await db.query<WorkspaceRow & { member_count: string }>(
    `SELECT w.id, w.org_id, w.slug, w.name, w.description, w.default_role, w.created_at,
            (SELECT COUNT(*) FROM workspace_members wm WHERE wm.workspace_id = w.id)::text AS member_count
     FROM workspaces w
     WHERE w.id = ANY($1::text[])
     ORDER BY w.created_at ASC`,
    [principal.workspaceIds],
  );
  // Members see the roster too (Slack-style directory), but only admins/owners can change it.
  const members = await loadMembers(
    db,
    res.rows.map((r) => r.id),
  );
  return res.rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    defaultRole: r.default_role === "viewer" ? "viewer" : "member",
    role: principal.workspaceRoles?.[r.id] ?? (isWorkspaceAdmin(principal, r.id) ? "admin" : "member"),
    memberCount: Number(r.member_count),
    members: members.get(r.id) ?? [],
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export interface PersonalTenant {
  userId: string;
  orgId: string;
  workspaceId: string;
  teamId: string;
  projectId: string;
}

/**
 * Provisions an isolated organization, user (org & workspace admin), personal workspace,
 * default team, and default project for a newly registered user.
 * Never attaches the user to any existing organization or workspace.
 */
export async function createPersonalTenant(
  db: DbClient,
  input: { name: string; email: string; passwordHash: string; emailVerified?: boolean },
): Promise<PersonalTenant> {
  const displayName = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const orgId = newId("org");
  const userId = newId("usr");
  const workspaceId = newId("ws");
  const teamId = newId("team");
  const projectId = newId("prj");

  const baseSlug = slugify(displayName) || "personal";
  const orgSlug = `${baseSlug.slice(0, 60)}-${randomBytes(3).toString("hex")}`;
  const workspaceName = `${displayName}'s Workspace`;

  await db.query(
    `INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3)`,
    [orgId, orgSlug, workspaceName],
  );

  await db.query(
    `INSERT INTO users (id, org_id, email, name, role, password_hash, email_verified_at)
     VALUES ($1, $2, $3, $4, 'admin', $5, ${input.emailVerified ? "NOW()" : "NULL"})`,
    [userId, orgId, email, displayName, input.passwordHash],
  );

  await db.query(
    `INSERT INTO workspaces (id, org_id, slug, name, description, created_by)
     VALUES ($1, $2, 'personal', $3, 'Personal workspace', $4)`,
    [workspaceId, orgId, workspaceName, userId],
  );

  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [workspaceId, userId],
  );

  await db.query(
    `INSERT INTO teams (id, org_id, workspace_id, slug, name, created_by) VALUES ($1, $2, $3, 'general', 'General', $4)`,
    [teamId, orgId, workspaceId, userId],
  );

  await db.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'admin')`,
    [teamId, userId],
  );

  await db.query(
    `INSERT INTO projects (id, org_id, team_id, slug, name, description)
     VALUES ($1, $2, $3, 'default', 'Default Project', 'Default personal project')`,
    [projectId, orgId, teamId],
  );

  await db.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'admin')`,
    [projectId, userId],
  );

  await recordActivationEvent(db, userId, "signup", {
    method: input.emailVerified ? "oauth" : "email",
  });
  if (input.emailVerified) {
    await recordActivationEvent(db, userId, "verified", { method: "oauth" });
  }

  return { userId, orgId, workspaceId, teamId, projectId };
}

export async function createWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  input: { name: string; description?: string },
  audit?: AuditContext,
): Promise<WorkspaceSummary> {
  if (principal.role !== "admin") {
    throw new AccessError("Only organization admins can create workspaces", 403);
  }
  await assertCanCreateWorkspace(db, principal);
  const id = newId("ws");
  const baseSlug = slugify(input.name) || "workspace";
  const dup = await db.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE org_id = $1 AND slug = $2 LIMIT 1`,
    [principal.orgId, baseSlug],
  );
  const slug = dup.rows.length > 0 ? `${baseSlug}-${id.slice(-4).toLowerCase()}` : baseSlug;
  const res = await db.query<WorkspaceRow>(
    `INSERT INTO workspaces (id, org_id, slug, name, description, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, org_id, slug, name, description, created_at`,
    [id, principal.orgId, slug, input.name.trim(), input.description?.trim() || null, principal.userId],
  );
  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')
     ON CONFLICT DO NOTHING`,
    [id, principal.userId],
  );
  const w = res.rows[0];
  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId: w.id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.created",
    targetType: "workspace",
    targetId: w.id,
    ip: audit?.ip,
    metadata: { name: w.name, slug: w.slug },
  });
  return {
    id: w.id,
    orgId: w.org_id,
    slug: w.slug,
    name: w.name,
    description: w.description,
    role: "owner",
    memberCount: 1,
    members: [{ userId: principal.userId, name: principal.name, email: principal.email, role: "owner" }],
    createdAt: new Date(w.created_at).toISOString(),
  };
}

/**
 * A team (company) workspace for the Workspace plan, kept apart from the user's Personal
 * workspace. It gets its own organization (like a signup tenant), so locking a session or
 * key to it never shows personal notes, groups or projects, and vice versa. The creator is
 * its owner and starts the trial or subscribes from its admin Billing tab.
 *
 * Not subject to the plan's maxWorkspaces limit (that counts workspaces in the user's own
 * organization), but a user may hold only one team workspace that has never had a
 * subscription or trial, so empty workspaces can't be piled up for free.
 */
export async function createTeamWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  input: { name: string },
  audit?: AuditContext,
): Promise<WorkspaceSummary> {
  const name = input.name.trim();
  if (name.length < 2) throw new AccessError("Workspace name must be at least 2 characters", 400);

  const pending = await db.query<{ id: string; name: string }>(
    `SELECT w.id, w.name
     FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1 AND wm.role = 'owner'
     WHERE w.slug <> 'personal'
       AND NOT EXISTS (
         SELECT 1 FROM subscriptions s WHERE s.subject_type = 'workspace' AND s.subject_id = w.id
       )
     LIMIT 1`,
    [principal.userId],
  );
  if (pending.rows[0]) {
    throw new AccessError(
      `You already have a team workspace without a plan ("${pending.rows[0].name}"). Start its trial or subscribe first.`,
      403,
    );
  }

  const orgId = newId("org");
  const workspaceId = newId("ws");
  const teamId = newId("team");
  const projectId = newId("prj");
  const baseSlug = slugify(name) || "workspace";
  // `personal` is reserved for the signup workspace (the dashboard labels it "Personal").
  const slug = (baseSlug === "personal" ? "team" : baseSlug).slice(0, 60);
  const orgSlug = `${slug}-${randomBytes(3).toString("hex")}`;

  await db.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3)`, [orgId, orgSlug, name]);
  const res = await db.query<WorkspaceRow>(
    `INSERT INTO workspaces (id, org_id, slug, name, description, created_by)
     VALUES ($1, $2, $3, $4, 'Team workspace', $5)
     RETURNING id, org_id, slug, name, description, created_at`,
    [workspaceId, orgId, slug, name, principal.userId],
  );
  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [workspaceId, principal.userId],
  );
  await db.query(
    `INSERT INTO teams (id, org_id, workspace_id, slug, name, created_by) VALUES ($1, $2, $3, 'general', 'General', $4)`,
    [teamId, orgId, workspaceId, principal.userId],
  );
  await db.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'admin')`, [
    teamId,
    principal.userId,
  ]);
  await db.query(
    `INSERT INTO projects (id, org_id, team_id, slug, name, description)
     VALUES ($1, $2, $3, 'default', 'Default Project', 'Default team project')`,
    [projectId, orgId, teamId],
  );
  await db.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'admin')`, [
    projectId,
    principal.userId,
  ]);

  const w = res.rows[0];
  await recordAuditEvent(db, {
    orgId,
    workspaceId: w.id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.created",
    targetType: "workspace",
    targetId: w.id,
    ip: audit?.ip,
    metadata: { name: w.name, slug: w.slug, kind: "team" },
  });
  return {
    id: w.id,
    orgId: w.org_id,
    slug: w.slug,
    name: w.name,
    description: w.description,
    role: "owner",
    memberCount: 1,
    members: [{ userId: principal.userId, name: principal.name, email: principal.email, role: "owner" }],
    createdAt: new Date(w.created_at).toISOString(),
  };
}

export async function updateWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  input: {
    name?: string;
    slug?: string;
    description?: string | null;
    defaultRole?: WorkspaceDefaultRole;
  },
  audit?: AuditContext,
): Promise<{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  defaultRole: WorkspaceDefaultRole;
}> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const currentRes = await db.query<{
    org_id: string;
    slug: string;
    name: string;
    description: string | null;
    default_role: WorkspaceDefaultRole | null;
  }>(`SELECT org_id, slug, name, description, default_role FROM workspaces WHERE id = $1`, [id]);
  const current = currentRes.rows[0];
  if (!current) throw new AccessError("Workspace not found", 404);

  let nextSlug: string | null = null;
  if (input.slug !== undefined) {
    const cleaned = slugify(input.slug).slice(0, 60);
    if (!cleaned || cleaned.length < 2) {
      throw new AccessError("Slug must contain at least 2 alphanumeric characters", 400);
    }
    if (cleaned === "personal" && current.slug !== "personal") {
      throw new AccessError('The slug "personal" is reserved', 400);
    }
    if (cleaned !== current.slug) {
      const dup = await db.query<{ id: string }>(
        `SELECT id FROM workspaces WHERE org_id = $1 AND slug = $2 AND id <> $3 LIMIT 1`,
        [current.org_id, cleaned, id],
      );
      if (dup.rows.length > 0) {
        throw new AccessError(`Slug "${cleaned}" is already used in this organization`, 400);
      }
    }
    nextSlug = cleaned;
  }

  const upd = await db.query<{
    id: string;
    slug: string;
    name: string;
    description: string | null;
    default_role: WorkspaceDefaultRole;
  }>(
    `UPDATE workspaces
     SET name = COALESCE($2, name),
         slug = COALESCE($3, slug),
         description = CASE WHEN $4::boolean THEN $5 ELSE description END,
         default_role = COALESCE($6, default_role)
     WHERE id = $1
     RETURNING id, slug, name, description, default_role`,
    [
      id,
      input.name?.trim() || null,
      nextSlug,
      input.description !== undefined,
      input.description?.trim() || null,
      input.defaultRole ?? null,
    ],
  );
  const updated = upd.rows[0]!;
  await recordAuditEvent(db, {
    orgId: current.org_id,
    workspaceId: id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.updated",
    targetType: "workspace",
    targetId: id,
    ip: audit?.ip,
    metadata: {
      ...(input.name !== undefined ? { name: updated.name } : {}),
      ...(input.slug !== undefined ? { slug: updated.slug } : {}),
      ...(input.description !== undefined ? { description: updated.description } : {}),
      ...(input.defaultRole !== undefined ? { defaultRole: updated.default_role } : {}),
    },
  });
  return {
    id: updated.id,
    slug: updated.slug,
    name: updated.name,
    description: updated.description,
    defaultRole: updated.default_role === "viewer" ? "viewer" : "member",
  };
}

export async function deleteWorkspace(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  audit?: AuditContext,
): Promise<boolean> {
  const id = await requireOwnedWorkspace(db, principal, workspaceRef, "delete a workspace");
  // Workspace-scoped content would become unreachable; demote it to org-private ownership.
  for (const table of ["skills", "memories", "documents", "document_chunks", "tools"]) {
    await db.query(
      `UPDATE ${table} SET scope = 'private' WHERE workspace_id = $1 AND scope = 'workspace'`,
      [id],
    );
  }
  const res = await db.query(`DELETE FROM workspaces WHERE id = $1`, [id]);
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: null,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "workspace.deleted",
      targetType: "workspace",
      targetId: id,
      ip: audit?.ip,
      metadata: { workspaceId: id },
    });
    return true;
  }
  return false;
}

async function countOwners(db: DbClient, workspaceId: string): Promise<number> {
  const res = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'`,
    [workspaceId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function transferWorkspaceOwnership(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  newOwnerUserId: string,
  audit?: AuditContext,
): Promise<{ workspaceId: string; previousOwnerId: string; newOwnerId: string }> {
  const id = await requireOwnedWorkspace(db, principal, workspaceRef, "transfer workspace ownership");
  if (newOwnerUserId === principal.userId) {
    throw new AccessError("You are already an owner of this workspace", 400);
  }
  const target = await db.query<{ role: WorkspaceRole }>(
    `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
    [id, newOwnerUserId],
  );
  if (!target.rows[0]) {
    throw new AccessError("Target user must already be a member of this workspace", 404);
  }
  if (target.rows[0].role === "owner") {
    throw new AccessError("Target user is already an owner of this workspace", 400);
  }
  await db.query(
    `UPDATE workspace_members SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2`,
    [id, newOwnerUserId],
  );
  await db.query(
    `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2`,
    [id, principal.userId],
  );
  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId: id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.ownership_transferred",
    targetType: "user",
    targetId: newOwnerUserId,
    ip: audit?.ip,
    metadata: {
      previousOwnerId: principal.userId,
      newOwnerId: newOwnerUserId,
      previousTargetRole: target.rows[0].role,
    },
  });
  return { workspaceId: id, previousOwnerId: principal.userId, newOwnerId: newOwnerUserId };
}

export async function setWorkspaceMember(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  userId: string,
  role: WorkspaceRole,
  audit?: AuditContext,
): Promise<void> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const callerIsOwner = isWorkspaceOwner(principal, id);
  if (role === "owner" && !callerIsOwner) {
    throw new AccessError("Only workspace owners can assign the owner role", 403);
  }
  const current = await db.query<{ role: WorkspaceRole }>(
    `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
    [id, userId],
  );
  if (!current.rows[0]) {
    // Only allow adding an existing user from the same organization directly; cross-org users must join via invite.
    const userCheck = await db.query<{ id: string }>(
      `SELECT u.id FROM users u
       JOIN workspaces w ON w.id = $2
       WHERE u.id = $1 AND u.org_id = w.org_id`,
      [userId, id],
    );
    if (!userCheck.rows[0]) throw new AccessError("User not found in this organization", 404);
    await assertCanAddWorkspaceMember(db, id);
  } else if (current.rows[0].role === "owner") {
    if (!callerIsOwner) {
      throw new AccessError("Only workspace owners can modify an owner's role", 403);
    }
    if (role !== "owner" && (await countOwners(db, id)) <= 1) {
      throw new AccessError("A workspace must keep at least one owner. Transfer ownership first.", 400);
    }
  }
  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [id, userId, role],
  );
  const previousRole = current.rows[0]?.role ?? null;
  if (!previousRole) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: id,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "member.added",
      targetType: "user",
      targetId: userId,
      ip: audit?.ip,
      metadata: { role },
    });
  } else if (previousRole !== role) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: id,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "member.role_changed",
      targetType: "user",
      targetId: userId,
      ip: audit?.ip,
      metadata: { previousRole, newRole: role },
    });
  }
}

export async function removeWorkspaceMember(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  userId: string,
  audit?: AuditContext,
): Promise<boolean> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const current = await db.query<{ role: WorkspaceRole }>(
    `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
    [id, userId],
  );
  if (!current.rows[0]) return false;
  if (current.rows[0].role === "owner") {
    if (!isWorkspaceOwner(principal, id)) {
      throw new AccessError("Only workspace owners can remove an owner", 403);
    }
    if ((await countOwners(db, id)) <= 1) {
      throw new AccessError("A workspace must keep at least one owner. Transfer ownership first.", 400);
    }
  }
  const res = await db.query(
    `DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
    [id, userId],
  );
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: id,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "member.removed",
      targetType: "user",
      targetId: userId,
      ip: audit?.ip,
      metadata: { previousRole: current.rows[0].role },
    });
    return true;
  }
  return false;
}

export async function getWorkspaceStats(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  window: WorkspaceStatsWindow = "30d",
): Promise<WorkspaceStats> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const days = WINDOW_DAYS[window];
  const since = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

  const [totalsRes, harnessRes, dailyRes, memberRes, adoptionRes] = await Promise.all([
    db.query<Record<string, string>>(
      `SELECT
         (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = $1)::text AS members,
         (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = $1 AND role IN ('owner', 'admin'))::text AS admins,
         (SELECT COUNT(*) FROM conversations WHERE workspace_id = $1)::text AS sessions,
         (SELECT COUNT(*) FROM conversations WHERE workspace_id = $1 AND updated_at >= $2)::text AS sessions_in_window,
         (SELECT COUNT(DISTINCT owner_id) FROM conversations WHERE workspace_id = $1 AND updated_at >= $2)::text AS active_members,
         (SELECT COUNT(*) FROM skills WHERE workspace_id = $1 AND scope = 'workspace')::text AS skills,
         (SELECT COUNT(*) FROM memories WHERE workspace_id = $1 AND scope = 'workspace' AND deleted_at IS NULL)::text AS memories,
         (SELECT COUNT(*) FROM documents WHERE workspace_id = $1 AND scope = 'workspace')::text AS documents,
         (SELECT COUNT(*) FROM tools WHERE workspace_id = $1 AND scope = 'workspace')::text AS tools,
         (SELECT COUNT(*) FROM request_logs rl
            JOIN workspace_members wm ON wm.user_id = rl.user_id AND wm.workspace_id = $1
            WHERE rl.route_group = 'mcp' AND rl.created_at >= $2)::text AS mcp_calls`,
      [id, since],
    ),
    db.query<{ harness: string; sessions: string }>(
      `SELECT harness, COUNT(*)::text AS sessions
       FROM conversations WHERE workspace_id = $1 AND updated_at >= $2
       GROUP BY harness ORDER BY COUNT(*) DESC`,
      [id, since],
    ),
    db.query<{ day: string; sessions: string; mcp_calls: string }>(
      `WITH days AS (
         SELECT generate_series(date_trunc('day', $2::timestamptz), date_trunc('day', NOW()), interval '1 day') AS day
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              (SELECT COUNT(*) FROM conversations c
                 WHERE c.workspace_id = $1 AND date_trunc('day', c.updated_at) = d.day)::text AS sessions,
              (SELECT COUNT(*) FROM request_logs rl
                 JOIN workspace_members wm ON wm.user_id = rl.user_id AND wm.workspace_id = $1
                 WHERE rl.route_group = 'mcp' AND date_trunc('day', rl.created_at) = d.day)::text AS mcp_calls
       FROM days d
       ORDER BY d.day ASC`,
      [id, since],
    ),
    db.query<{
      user_id: string;
      name: string;
      email: string;
      role: WorkspaceRole;
      sessions: string;
      sessions_in_window: string;
      mcp_calls: string;
      last_session_at: string | null;
    }>(
      `SELECT u.id AS user_id, u.name, u.email, wm.role,
              (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = $1 AND c.owner_id = u.id)::text AS sessions,
              (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = $1 AND c.owner_id = u.id AND c.updated_at >= $2)::text AS sessions_in_window,
              (SELECT COUNT(*) FROM request_logs rl WHERE rl.user_id = u.id AND rl.route_group = 'mcp' AND rl.created_at >= $2)::text AS mcp_calls,
              (SELECT MAX(c.updated_at) FROM conversations c WHERE c.workspace_id = $1 AND c.owner_id = u.id) AS last_session_at
       FROM workspace_members wm
       JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1
       ORDER BY u.name ASC`,
      [id, since],
    ),
    db.query<{ id: string; name: string; slug: string; disabled_by: string }>(
      `SELECT s.id, s.name, s.slug,
              (SELECT COUNT(*) FROM user_skill_preferences p
                 JOIN workspace_members wm ON wm.user_id = p.user_id AND wm.workspace_id = $1
                 WHERE p.skill_id = s.id AND p.enabled = FALSE)::text AS disabled_by
       FROM skills s
       WHERE s.workspace_id = $1 AND s.scope = 'workspace'
       ORDER BY s.name ASC`,
      [id],
    ),
  ]);

  const t = totalsRes.rows[0] ?? {};
  const n = (v: string | undefined) => Number(v ?? 0);
  return {
    workspaceId: id,
    window,
    generatedAt: new Date().toISOString(),
    totals: {
      members: n(t.members),
      admins: n(t.admins),
      activeMembers: n(t.active_members),
      sessions: n(t.sessions),
      sessionsInWindow: n(t.sessions_in_window),
      skills: n(t.skills),
      memories: n(t.memories),
      documents: n(t.documents),
      tools: n(t.tools),
      mcpCallsInWindow: n(t.mcp_calls),
    },
    harnessBreakdown: harnessRes.rows.map((r) => ({ harness: r.harness, sessions: n(r.sessions) })),
    daily: dailyRes.rows.map((r) => ({ day: r.day, sessions: n(r.sessions), mcpCalls: n(r.mcp_calls) })),
    memberActivity: memberRes.rows
      .map((r) => ({
        userId: r.user_id,
        name: r.name,
        email: r.email,
        role: r.role,
        sessions: n(r.sessions),
        sessionsInWindow: n(r.sessions_in_window),
        mcpCallsInWindow: n(r.mcp_calls),
        lastSessionAt: r.last_session_at ? new Date(r.last_session_at).toISOString() : null,
      }))
      .sort((a, b) => b.sessionsInWindow - a.sessionsInWindow || b.mcpCallsInWindow - a.mcpCallsInWindow),
    skillAdoption: adoptionRes.rows.map((r) => ({
      skillId: r.id,
      name: r.name,
      slug: r.slug,
      disabledBy: n(r.disabled_by),
    })),
  };
}

interface WorkspaceSessionRow {
  id: string;
  org_id: string;
  team_id: string | null;
  project_id: string | null;
  workspace_id: string | null;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  scope: MemoryScope;
  session_id: string;
  harness: HarnessType;
  title: string;
  summary: string;
  transcript?: string;
  redacted: boolean;
  distilled_at: string | null;
  created_at: string;
  updated_at: string;
}

function toWorkspaceSession(row: WorkspaceSessionRow): WorkspaceSessionRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    ownerEmail: row.owner_email,
    scope: row.scope,
    sessionId: row.session_id,
    harness: row.harness,
    title: row.title,
    summary: row.summary,
    ...(row.transcript !== undefined ? { transcript: row.transcript } : {}),
    redacted: row.redacted,
    distilledAt: row.distilled_at ? new Date(row.distilled_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Admin oversight: every session attributed to the workspace, regardless of scope. */
export async function listWorkspaceSessions(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  options: { query?: string; harness?: string; memberId?: string; limit?: number } = {},
): Promise<WorkspaceSessionRecord[]> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const params: unknown[] = [id];
  // MNX-062: admins can't read private sessions; they only show up as counts in stats.
  const where = ["c.workspace_id = $1", "c.scope <> 'private'"];
  if (options.harness) {
    params.push(options.harness);
    where.push(`c.harness = $${params.length}`);
  }
  if (options.memberId) {
    params.push(options.memberId);
    where.push(`c.owner_id = $${params.length}`);
  }
  const q = options.query?.trim();
  if (q) {
    params.push(q);
    const qp = `$${params.length}`;
    params.push(`%${q}%`);
    const lp = `$${params.length}`;
    where.push(
      `(c.search_vector @@ websearch_to_tsquery('english', ${qp}) OR c.title ILIKE ${lp} OR c.summary ILIKE ${lp})`,
    );
  }
  params.push(Math.min(Math.max(options.limit ?? 100, 1), 200));
  const res = await db.query<WorkspaceSessionRow>(
    `SELECT c.id, c.org_id, c.team_id, c.project_id, c.workspace_id, c.owner_id, c.scope,
            c.session_id, c.harness, c.title, c.summary, c.redacted, c.distilled_at,
            c.created_at, c.updated_at, u.name AS owner_name, u.email AS owner_email
     FROM conversations c
     JOIN users u ON u.id = c.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY c.updated_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return res.rows.map(toWorkspaceSession);
}

export async function getWorkspaceSession(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  sessionIdOrId: string,
): Promise<WorkspaceSessionRecord | null> {
  const id = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const res = await db.query<WorkspaceSessionRow>(
    `SELECT c.*, u.name AS owner_name, u.email AS owner_email
     FROM conversations c
     JOIN users u ON u.id = c.owner_id
     WHERE c.workspace_id = $1 AND c.scope <> 'private' AND (c.id = $2 OR c.session_id = $2)
     LIMIT 1`,
    [id, sessionIdOrId],
  );
  return res.rows[0] ? toWorkspaceSession(res.rows[0]) : null;
}
