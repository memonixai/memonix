import type {
  MemoryKind,
  MemoryScope,
  ToolKind,
  ToolScriptRuntime,
  ToolTransport,
  UserPrincipal,
  WorkspaceGovernanceContentResponse,
  WorkspaceGovernanceDocItem,
  WorkspaceGovernanceMemoryItem,
  WorkspaceGovernanceToolRecord,
  WorkspaceRole,
  WorkspaceTokenRecord,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { requireAdministeredWorkspace } from "./workspaces.js";

// ── Agents & API Tokens ───────────────────────────────────────────────────

interface WorkspaceTokenRow {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  owner_user_id: string;
  owner_name: string;
  owner_email: string;
  owner_role: WorkspaceRole | null;
  workspace_locked: boolean;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/**
 * Lists all API tokens associated with a workspace. Restricted to workspace owners and admins.
 * Never returns raw tokens or token hashes.
 */
export async function listWorkspaceTokens(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
): Promise<WorkspaceTokenRecord[]> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const res = await db.query<WorkspaceTokenRow>(
    `SELECT t.id, t.name, t.token_prefix, t.scopes, t.workspace_locked,
            t.last_used_at, t.expires_at, t.created_at,
            u.id AS owner_user_id, u.name AS owner_name, u.email AS owner_email,
            wm.role AS owner_role
     FROM api_tokens t
     JOIN users u ON u.id = t.user_id
     LEFT JOIN workspace_members wm
       ON wm.workspace_id = $1 AND wm.user_id = t.user_id
     WHERE t.workspace_id = $1
     ORDER BY t.last_used_at DESC NULLS LAST, t.created_at DESC`,
    [workspaceId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    tokenPrefix: r.token_prefix,
    scopes: r.scopes ?? [],
    ownerUserId: r.owner_user_id,
    ownerName: r.owner_name,
    ownerEmail: r.owner_email,
    ownerRole: r.owner_role ?? null,
    workspaceLocked: Boolean(r.workspace_locked),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * Revokes any member's API token scoped to this workspace.
 * Restricted to workspace owners and admins (for offboarding and incident response).
 */
export async function revokeWorkspaceToken(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  tokenId: string,
  audit?: AuditContext,
): Promise<boolean> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const res = await db.query<{
    id: string;
    name: string;
    token_prefix: string;
    user_id: string;
    org_id: string;
    owner_email: string | null;
  }>(
    `DELETE FROM api_tokens t
     USING users u
     WHERE t.id = $1 AND t.workspace_id = $2 AND u.id = t.user_id
     RETURNING t.id, t.name, t.token_prefix, t.user_id, t.org_id, u.email AS owner_email`,
    [tokenId, workspaceId],
  );
  const revoked = res.rows[0];
  if (!revoked) return false;

  await recordAuditEvent(db, {
    orgId: revoked.org_id,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "token.revoked",
    targetType: "api_token",
    targetId: revoked.id,
    ip: audit?.ip,
    metadata: {
      name: revoked.name,
      tokenPrefix: revoked.token_prefix,
      revokedByAdmin: true,
      tokenOwnerUserId: revoked.user_id,
      tokenOwnerEmail: revoked.owner_email,
    },
  });
  return true;
}

// ── Tools Governance ──────────────────────────────────────────────────────

interface WorkspaceToolRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  scope: MemoryScope;
  kind: ToolKind;
  transport: ToolTransport;
  endpoint: string | null;
  command: string | null;
  script_filename: string | null;
  script_runtime: ToolScriptRuntime | null;
  has_script: boolean;
  enabled: boolean;
  tags: string[];
  owner_id: string;
  owner_name: string | null;
  owner_email: string | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_by_email: string | null;
  created_at: string;
  updated_at: string;
}

function toGovernanceTool(r: WorkspaceToolRow): WorkspaceGovernanceToolRecord {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    description: r.description,
    scope: r.scope,
    kind: r.kind,
    transport: r.transport,
    endpoint: r.endpoint,
    command: r.command,
    scriptFilename: r.script_filename,
    scriptRuntime: r.script_runtime,
    hasScript: Boolean(r.has_script),
    enabled: r.enabled,
    tags: r.tags ?? [],
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    ownerEmail: r.owner_email,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    approvedBy: r.approved_by,
    approvedByName: r.approved_by_name,
    approvedByEmail: r.approved_by_email,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

/**
 * Lists shared tools in a workspace for admin governance (approving script tools,
 * toggling availability, removing). Excludes private tools.
 */
export async function listWorkspaceGovernanceTools(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
): Promise<WorkspaceGovernanceToolRecord[]> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const res = await db.query<WorkspaceToolRow>(
    `SELECT t.id, t.name, t.slug, t.description, t.scope, t.kind, t.transport,
            t.endpoint, t.command, t.script_filename, t.script_runtime,
            (t.script_content IS NOT NULL AND length(t.script_content) > 0) AS has_script,
            t.enabled, t.tags, t.owner_id,
            u.name AS owner_name, u.email AS owner_email,
            t.approved_at, t.approved_by,
            au.name AS approved_by_name, au.email AS approved_by_email,
            t.created_at, t.updated_at
     FROM tools t
     LEFT JOIN users u ON u.id = t.owner_id
     LEFT JOIN users au ON au.id = t.approved_by
     WHERE t.workspace_id = $1 AND t.scope <> 'private'
     ORDER BY
       (t.script_content IS NOT NULL AND t.approved_at IS NULL) DESC,
       t.updated_at DESC`,
    [workspaceId],
  );
  return res.rows.map(toGovernanceTool);
}

/**
 * Approves or revokes approval for a shared tool (especially script tools) in a workspace.
 * Restricted to workspace owners and admins.
 */
export async function setWorkspaceToolApproval(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  toolId: string,
  approved: boolean,
  audit?: AuditContext,
): Promise<WorkspaceGovernanceToolRecord | null> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const upd = await db.query<{ id: string; org_id: string; name: string; slug: string }>(
    `UPDATE tools
     SET approved_at = CASE WHEN $3::boolean THEN NOW() ELSE NULL END,
         approved_by = CASE WHEN $3::boolean THEN $4 ELSE NULL END,
         updated_at = NOW()
     WHERE id = $1 AND workspace_id = $2 AND scope <> 'private'
     RETURNING id, org_id, name, slug`,
    [toolId, workspaceId, approved, principal.userId],
  );
  const updated = upd.rows[0];
  if (!updated) return null;

  await recordAuditEvent(db, {
    orgId: updated.org_id,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: approved ? "tool.approved" : "tool.approval_revoked",
    targetType: "tool",
    targetId: updated.id,
    ip: audit?.ip,
    metadata: { name: updated.name, slug: updated.slug },
  });

  const rows = await db.query<WorkspaceToolRow>(
    `SELECT t.id, t.name, t.slug, t.description, t.scope, t.kind, t.transport,
            t.endpoint, t.command, t.script_filename, t.script_runtime,
            (t.script_content IS NOT NULL AND length(t.script_content) > 0) AS has_script,
            t.enabled, t.tags, t.owner_id,
            u.name AS owner_name, u.email AS owner_email,
            t.approved_at, t.approved_by,
            au.name AS approved_by_name, au.email AS approved_by_email,
            t.created_at, t.updated_at
     FROM tools t
     LEFT JOIN users u ON u.id = t.owner_id
     LEFT JOIN users au ON au.id = t.approved_by
     WHERE t.id = $1`,
    [updated.id],
  );
  return rows.rows[0] ? toGovernanceTool(rows.rows[0]) : null;
}

// ── Content Governance (Workspace Memories & Docs) ────────────────────────

export type WorkspaceContentType = "skill" | "memory" | "doc";

/**
 * Lists workspace-scoped memories and documents with author provenance.
 * Excludes private items. Restricted to workspace owners and admins.
 */
export async function listWorkspaceGovernanceContent(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  options: { query?: string } = {},
): Promise<WorkspaceGovernanceContentResponse> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const q = options.query?.trim();
  const likeParam = q ? `%${q}%` : null;

  const memParams: unknown[] = [workspaceId];
  let memWhere = `m.workspace_id = $1 AND m.scope = 'workspace' AND m.deleted_at IS NULL`;
  if (likeParam) {
    memParams.push(likeParam);
    memWhere += ` AND (m.content ILIKE $2 OR COALESCE(u.name, '') ILIKE $2 OR COALESCE(u.email, '') ILIKE $2)`;
  }

  const docParams: unknown[] = [workspaceId];
  let docWhere = `d.workspace_id = $1 AND d.scope = 'workspace'`;
  if (likeParam) {
    docParams.push(likeParam);
    docWhere += ` AND (d.title ILIKE $2 OR COALESCE(d.source_uri, '') ILIKE $2 OR COALESCE(u.name, '') ILIKE $2)`;
  }

  const [memRes, docRes] = await Promise.all([
    db.query<{
      id: string;
      kind: MemoryKind;
      harness: string | null;
      content: string;
      tags: string[];
      source_conversation_id: string | null;
      owner_id: string;
      owner_name: string | null;
      owner_email: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT m.id, m.kind, m.harness, m.content, m.tags, m.source_conversation_id,
              m.owner_id, u.name AS owner_name, u.email AS owner_email,
              m.created_at, m.updated_at
       FROM memories m
       LEFT JOIN users u ON u.id = m.owner_id
       WHERE ${memWhere}
       ORDER BY m.updated_at DESC
       LIMIT 100`,
      memParams,
    ),
    db.query<{
      id: string;
      title: string;
      tier: string;
      mime_type: string;
      source_uri: string | null;
      chunk_count: number;
      owner_id: string;
      owner_name: string | null;
      owner_email: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT d.id, d.title, d.tier, d.mime_type, d.source_uri, d.chunk_count,
              d.owner_id, u.name AS owner_name, u.email AS owner_email,
              d.created_at, d.updated_at
       FROM documents d
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE ${docWhere}
       ORDER BY d.updated_at DESC
       LIMIT 100`,
      docParams,
    ),
  ]);

  const memories: WorkspaceGovernanceMemoryItem[] = memRes.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    harness: r.harness ?? null,
    content: r.content,
    tags: r.tags ?? [],
    sourceConversationId: r.source_conversation_id ?? null,
    ownerId: r.owner_id,
    ownerName: r.owner_name ?? null,
    ownerEmail: r.owner_email ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));

  const docs: WorkspaceGovernanceDocItem[] = docRes.rows.map((r) => ({
    id: r.id,
    title: r.title,
    tier: r.tier,
    mimeType: r.mime_type,
    sourceUri: r.source_uri ?? null,
    chunkCount: Number(r.chunk_count ?? 0),
    ownerId: r.owner_id,
    ownerName: r.owner_name ?? null,
    ownerEmail: r.owner_email ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));

  return { memories, docs };
}

/**
 * Retracts a workspace-scoped skill, memory, or document back to the author's private scope.
 * Restricted to workspace owners and admins.
 */
export async function retractWorkspaceContent(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  type: WorkspaceContentType,
  itemId: string,
  audit?: AuditContext,
): Promise<boolean> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);

  if (type === "skill") {
    const res = await db.query<{ id: string; org_id: string; name: string }>(
      `UPDATE skills SET scope = 'private', updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
       RETURNING id, org_id, name`,
      [itemId, workspaceId],
    );
    const row = res.rows[0];
    if (!row) return false;
    await recordAuditEvent(db, {
      orgId: row.org_id,
      workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "skill.retracted",
      targetType: "skill",
      targetId: row.id,
      ip: audit?.ip,
      metadata: { name: row.name },
    });
    return true;
  }

  if (type === "memory") {
    const res = await db.query<{ id: string; org_id: string; kind: string }>(
      `UPDATE memories SET scope = 'private', updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
       RETURNING id, org_id, kind`,
      [itemId, workspaceId],
    );
    const row = res.rows[0];
    if (!row) return false;
    await recordAuditEvent(db, {
      orgId: row.org_id,
      workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "memory.retracted",
      targetType: "memory",
      targetId: row.id,
      ip: audit?.ip,
      metadata: { kind: row.kind },
    });
    return true;
  }

  const res = await db.query<{ id: string; org_id: string; title: string }>(
    `UPDATE documents SET scope = 'private', updated_at = NOW()
     WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
     RETURNING id, org_id, title`,
    [itemId, workspaceId],
  );
  const row = res.rows[0];
  if (!row) return false;
  await db.query(
    `UPDATE document_chunks SET scope = 'private' WHERE document_id = $1 AND workspace_id = $2`,
    [itemId, workspaceId],
  );
  await recordAuditEvent(db, {
    orgId: row.org_id,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "document.retracted",
    targetType: "document",
    targetId: row.id,
    ip: audit?.ip,
    metadata: { title: row.title },
  });
  return true;
}

/**
 * Permanently deletes a workspace-scoped skill, memory, or document.
 * Restricted to workspace owners and admins.
 */
export async function deleteWorkspaceContent(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  type: WorkspaceContentType,
  itemId: string,
  audit?: AuditContext,
): Promise<boolean> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);

  if (type === "skill") {
    const res = await db.query<{ id: string; org_id: string; name: string }>(
      `DELETE FROM skills
       WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
       RETURNING id, org_id, name`,
      [itemId, workspaceId],
    );
    const row = res.rows[0];
    if (!row) return false;
    await recordAuditEvent(db, {
      orgId: row.org_id,
      workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "skill.deleted",
      targetType: "skill",
      targetId: row.id,
      ip: audit?.ip,
      metadata: { name: row.name, deletedByAdmin: true },
    });
    return true;
  }

  if (type === "memory") {
    const res = await db.query<{ id: string; org_id: string; kind: string }>(
      `DELETE FROM memories
       WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
       RETURNING id, org_id, kind`,
      [itemId, workspaceId],
    );
    const row = res.rows[0];
    if (!row) return false;
    await recordAuditEvent(db, {
      orgId: row.org_id,
      workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "memory.deleted",
      targetType: "memory",
      targetId: row.id,
      ip: audit?.ip,
      metadata: { kind: row.kind, deletedByAdmin: true },
    });
    return true;
  }

  const res = await db.query<{ id: string; org_id: string; title: string }>(
    `DELETE FROM documents
     WHERE id = $1 AND workspace_id = $2 AND scope = 'workspace'
     RETURNING id, org_id, title`,
    [itemId, workspaceId],
  );
  const row = res.rows[0];
  if (!row) return false;
  await recordAuditEvent(db, {
    orgId: row.org_id,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "document.deleted",
    targetType: "document",
    targetId: row.id,
    ip: audit?.ip,
    metadata: { title: row.title, deletedByAdmin: true },
  });
  return true;
}
