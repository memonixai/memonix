import type {
  ConversationRecord,
  HarnessType,
  MemoryKind,
  MemoryRecord,
  MemoryScope,
  ProjectSummary,
  SearchScope,
  UserPrincipal,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanCreateMemory, recordActivationEvent } from "../edition.js";
import { localEmbed, toPgVectorLiteral } from "../lib/embeddings.js";
import { redactSecrets } from "../lib/redactor.js";
import { resolveOrCreateProjectFromInputs } from "./github.js";
import {
  AccessError,
  buildScopeFilter,
  isWorkspaceAdmin,
  requireNotViewer,
  requireNotViewerWorkspaceId,
  requireWorkspaceAdminTarget,
  resolveProjectId,
  resolveTeamId,
  resolveWorkspaceId,
  isOutsideWorkspaceLock,
  lockedWorkspaceTag,
} from "./scope.js";

interface MemoryRow {
  id: string;
  org_id: string;
  team_id: string | null;
  project_id: string | null;
  workspace_id: string | null;
  owner_id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  harness: HarnessType | null;
  content: string;
  tags: string[];
  source_conversation_id: string | null;
  redacted: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

interface ConversationRow {
  id: string;
  org_id: string;
  team_id: string | null;
  project_id: string | null;
  workspace_id: string | null;
  owner_id: string;
  scope: MemoryScope;
  session_id: string;
  harness: HarnessType;
  title: string;
  summary: string;
  transcript: string;
  redacted: boolean;
  distilled_at: string | null;
  created_at: string;
  updated_at: string;
}

function toMemoryRecord(row: MemoryRow, score?: number): MemoryRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id ?? null,
    ownerId: row.owner_id,
    scope: row.scope,
    kind: row.kind,
    harness: row.harness ?? null,
    content: row.content,
    tags: row.tags ?? [],
    sourceConversationId: row.source_conversation_id,
    redacted: row.redacted,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.deleted_at ? { deletedAt: new Date(row.deleted_at).toISOString() } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

export function toConversationRecord(row: ConversationRow): ConversationRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id ?? null,
    ownerId: row.owner_id,
    scope: row.scope,
    sessionId: row.session_id,
    harness: row.harness,
    title: row.title,
    summary: row.summary,
    transcript: row.transcript,
    redacted: row.redacted,
    distilledAt: row.distilled_at ? new Date(row.distilled_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function saveMemory(
  db: DbClient,
  principal: UserPrincipal,
  input: {
    content: string;
    scope?: MemoryScope;
    kind?: MemoryKind;
    harness?: HarnessType | null;
    project?: string;
    team?: string;
    workspace?: string;
    repoUrl?: string;
    tags?: string[];
    sourceConversationId?: string;
  },
): Promise<{
  memory: MemoryRecord;
  redactionFindings: string[];
  autoCreatedProjects: ProjectSummary[];
}> {
  await requireNotViewer(db, principal, input.workspace);
  const scope: MemoryScope = input.scope ?? "private";
  const kind: MemoryKind = input.kind ?? "fact";
  const workspaceId =
    scope === "workspace"
      ? await requireWorkspaceAdminTarget(db, principal, input.workspace)
      : lockedWorkspaceTag(principal);
  await assertCanCreateMemory(db, principal, workspaceId);
  const [{ projectId: resolvedProjectId, autoCreatedProjects }, resolvedTeamId] = await Promise.all([
    resolveOrCreateProjectFromInputs(db, principal, {
      project: input.project,
      repoUrl: input.repoUrl,
      textHints: [input.content],
    }),
    resolveTeamId(db, principal.orgId, input.team),
  ]);
  const projectId =
    resolvedProjectId ?? (scope === "project" ? principal.defaultProjectId : null);
  const teamId =
    scope === "team" || scope === "project" ? (resolvedTeamId ?? principal.defaultTeamId) : null;

  // MNX-062: redact secrets on every write, private scope included (launch-plan §5c).
  const redaction = redactSecrets(input.content.trim());

  // Memories use local embeddings + Postgres FTS only (OpenAI embeddings are reserved for RAG docs).
  const emb = localEmbed(redaction.text);
  const id = newId("mem");

  const res = await db.query<MemoryRow>(
    `INSERT INTO memories (
       id, org_id, team_id, project_id, owner_id, scope, kind, harness,
       content, tags, source_conversation_id, redacted, embedding, workspace_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::vector,$14)
     RETURNING *`,
    [
      id,
      principal.orgId,
      teamId,
      projectId,
      principal.userId,
      scope,
      kind,
      input.harness ?? null,
      redaction.text,
      input.tags ?? [],
      input.sourceConversationId ?? null,
      redaction.redacted,
      toPgVectorLiteral(emb),
      workspaceId,
    ],
  );

  await recordActivationEvent(db, principal.userId, "first_memory_saved", {
    scope,
    harness: input.harness ?? null,
  });

  return {
    memory: toMemoryRecord(res.rows[0]),
    redactionFindings: redaction.findings,
    autoCreatedProjects,
  };
}

export async function searchMemory(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    query?: string;
    scope?: SearchScope;
    project?: string;
    team?: string;
    workspace?: string;
    kind?: MemoryKind;
    harness?: string;
    limit?: number;
    /** Rows to skip (listing only; ignored when `query` is set). */
    offset?: number;
    /** List soft-deleted memories (the trash) instead of live ones. Listing only. */
    deleted?: boolean;
  } = {},
): Promise<MemoryRecord[]> {
  const limit = Math.min(Math.max(options.limit ?? 15, 1), 50);
  const offset = Math.max(Math.floor(options.offset ?? 0), 0);
  const [projectId, teamId, workspaceId] = await Promise.all([
    resolveProjectId(db, principal.orgId, options.project),
    resolveTeamId(db, principal.orgId, options.team),
    resolveWorkspaceId(db, principal.orgId, options.workspace),
  ]);
  const scopeFilter = buildScopeFilter({
    principal,
    scope: options.scope ?? "all",
    projectId,
    teamId,
    workspaceId,
    startParamIndex: 1,
  });

  const baseParams: unknown[] = [...scopeFilter.params];
  let idx = scopeFilter.nextParamIndex;
  const extra: string[] = [options.deleted ? "deleted_at IS NOT NULL" : "deleted_at IS NULL"];

  if (options.kind) {
    baseParams.push(options.kind);
    extra.push(`kind = $${idx++}`);
  }
  if (options.harness) {
    baseParams.push(options.harness);
    const hParam = `$${idx++}`;
    extra.push(`(harness = ${hParam} OR ${hParam} = ANY(tags))`);
  }

  const whereBase = [scopeFilter.sql, ...extra].join(" AND ");
  const q = options.query?.trim();

  if (!q || options.deleted) {
    const order = options.deleted ? "deleted_at DESC" : "updated_at DESC";
    const res = await db.query<MemoryRow>(
      `SELECT * FROM memories WHERE ${whereBase} ORDER BY ${order}, id LIMIT $${idx} OFFSET $${idx + 1}`,
      [...baseParams, limit, offset],
    );
    return res.rows.map((r) => toMemoryRecord(r));
  }

  const candidateLimit = Math.max(limit * 3, 25);
  const queryVec = toPgVectorLiteral(localEmbed(q));

  const lexRes = await db.query<MemoryRow>(
    `SELECT * FROM memories
     WHERE ${whereBase}
       AND (search_vector @@ websearch_to_tsquery('english', $${idx}) OR content ILIKE $${idx + 1})
     ORDER BY ts_rank_cd(search_vector, websearch_to_tsquery('english', $${idx})) DESC, updated_at DESC
     LIMIT $${idx + 2}`,
    [...baseParams, q, `%${q}%`, candidateLimit],
  );

  const vecRes = await db.query<MemoryRow>(
    `SELECT * FROM memories
     WHERE ${whereBase} AND embedding IS NOT NULL
     ORDER BY embedding <=> $${idx}::vector ASC
     LIMIT $${idx + 1}`,
    [...baseParams, queryVec, candidateLimit],
  );

  const K = 60;
  const scores = new Map<string, { row: MemoryRow; score: number }>();

  lexRes.rows.forEach((row, rank) => {
    scores.set(row.id, { row, score: 1 / (K + rank + 1) });
  });
  vecRes.rows.forEach((row, rank) => {
    const rrf = 1 / (K + rank + 1);
    const existing = scores.get(row.id);
    if (existing) {
      existing.score += rrf;
    } else {
      scores.set(row.id, { row, score: rrf });
    }
  });

  return Array.from(scores.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row, score }) => toMemoryRecord(row, Number(score.toFixed(6))));
}

/** Who made a memory write and through what: recorded in the audit log. */
export interface MemoryWriteContext extends AuditContext {
  via?: "web" | "mcp" | "api";
  harness?: string | null;
  sessionId?: string | null;
}

function writeMetadata(ctx: MemoryWriteContext | undefined): Record<string, unknown> {
  return {
    via: ctx?.via ?? "web",
    ...(ctx?.harness ? { harness: ctx.harness } : {}),
    ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
  };
}

/**
 * Loads a memory by id for a write and enforces the same rules as the web UI:
 * same org, inside the caller's workspace lock, not a viewer in its workspace;
 * workspace memories need a workspace admin; private memories need the owner; everything else
 * needs the owner or an org admin.
 * Returns null (→ 404) when the id is unknown, in another org, or not the caller's to change,
 * so ids from other tenants or other people's private memories are never confirmed.
 */
async function loadMemoryForWrite(
  db: DbClient,
  principal: UserPrincipal,
  memoryId: string,
  opts: { deleted: boolean },
): Promise<MemoryRow | null> {
  const found = await db.query<MemoryRow>(
    `SELECT * FROM memories WHERE id = $1 AND org_id = $2 AND deleted_at IS ${opts.deleted ? "NOT NULL" : "NULL"}`,
    [memoryId, principal.orgId],
  );
  const row = found.rows[0];
  if (!row || isOutsideWorkspaceLock(principal, row)) return null;
  requireNotViewerWorkspaceId(principal, row.workspace_id);
  if (row.scope === "workspace") {
    // Workspace memories belong to the workspace, not their author.
    if (!isWorkspaceAdmin(principal, row.workspace_id)) {
      throw new AccessError("Only workspace admins can change workspace memories", 403);
    }
    return row;
  }
  if (row.owner_id === principal.userId) return row;
  // MNX-062: private memories are the owner's alone. Org admins can't read or change them
  // (an update returns the content), and the id is never confirmed to them.
  if (row.scope === "private") return null;
  if (principal.role === "admin") return row;
  // Not theirs to change: 403 only if they can at least see it, else act as if it doesn't exist.
  const visible =
    (row.scope === "project" && !!row.project_id && principal.projectIds.includes(row.project_id)) ||
    (row.scope === "team" && !!row.team_id && principal.teamIds.includes(row.team_id)) ||
    row.scope === "org";
  if (!visible) return null;
  throw new AccessError("Only the memory's author or an org admin can change it", 403);
}

export async function updateMemory(
  db: DbClient,
  principal: UserPrincipal,
  memoryId: string,
  input: { content?: string; kind?: MemoryKind; scope?: MemoryScope; tags?: string[] },
  ctx?: MemoryWriteContext,
): Promise<{ memory: MemoryRecord; redactionFindings: string[] } | null> {
  await requireNotViewer(db, principal);
  const row = await loadMemoryForWrite(db, principal, memoryId, { deleted: false });
  if (!row) return null;

  const scope: MemoryScope = input.scope ?? row.scope;
  const kind: MemoryKind = input.kind ?? row.kind;
  let workspaceId = row.workspace_id;
  let projectId = row.project_id;
  let teamId = row.team_id;
  if (scope !== row.scope) {
    if (scope === "workspace") {
      workspaceId = await requireWorkspaceAdminTarget(db, principal, row.workspace_id ?? undefined);
    } else if (row.scope === "workspace") {
      // Leaving workspace scope: keep it tagged to the locked workspace, if any.
      workspaceId = lockedWorkspaceTag(principal);
    }
    if (scope === "project") projectId = projectId ?? principal.defaultProjectId;
    if (scope === "project" || scope === "team") teamId = teamId ?? principal.defaultTeamId;
    if (scope === "project" && !projectId) throw new AccessError("No project to share this memory with", 400);
    if (scope === "team" && !teamId) throw new AccessError("No team to share this memory with", 400);
  }

  const rawContent = (input.content ?? row.content).trim();
  // MNX-062: every scope is redacted, so a scope change can never publish an unredacted secret.
  const redaction = redactSecrets(rawContent);
  const contentChanged = redaction.text !== row.content;

  const res = await db.query<MemoryRow>(
    `UPDATE memories
     SET content = $3, kind = $4, scope = $5, workspace_id = $6, project_id = $7, team_id = $8,
         tags = $9, redacted = $10,
         embedding = COALESCE($11::vector, embedding),
         updated_at = NOW()
     WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL
     RETURNING *`,
    [
      memoryId,
      principal.orgId,
      redaction.text,
      kind,
      scope,
      workspaceId,
      projectId,
      teamId,
      input.tags ?? row.tags ?? [],
      redaction.redacted || (row.redacted && !contentChanged),
      contentChanged ? toPgVectorLiteral(localEmbed(redaction.text)) : null,
    ],
  );
  const updated = res.rows[0];
  if (!updated) return null;
  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId: updated.workspace_id ?? row.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "memory.updated",
    targetType: "memory",
    targetId: memoryId,
    ip: ctx?.ip,
    metadata: {
      ...writeMetadata(ctx),
      fields: Object.keys(input).filter((k) => input[k as keyof typeof input] !== undefined),
      ...(scope !== row.scope ? { fromScope: row.scope, scope } : { scope }),
    },
  });
  return { memory: toMemoryRecord(updated), redactionFindings: redaction.findings };
}

/** Soft-deletes a memory: it leaves search, lists and plan counts and can be restored. */
export async function deleteMemory(
  db: DbClient,
  principal: UserPrincipal,
  memoryId: string,
  ctx?: MemoryWriteContext,
): Promise<boolean> {
  await requireNotViewer(db, principal);
  const row = await loadMemoryForWrite(db, principal, memoryId, { deleted: false });
  if (!row) return false;
  const res = await db.query(
    `UPDATE memories SET deleted_at = NOW(), deleted_by = $3
     WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
    [memoryId, principal.orgId, principal.userId],
  );
  if (res.rowCount === 0) return false;
  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId: row.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "memory.deleted",
    targetType: "memory",
    targetId: memoryId,
    ip: ctx?.ip,
    metadata: { ...writeMetadata(ctx), scope: row.scope, soft: true },
  });
  return true;
}

/** Brings back a soft-deleted memory. Counts against the plan's memory limit again. */
export async function restoreMemory(
  db: DbClient,
  principal: UserPrincipal,
  memoryId: string,
  ctx?: MemoryWriteContext,
): Promise<MemoryRecord | null> {
  await requireNotViewer(db, principal);
  const row = await loadMemoryForWrite(db, principal, memoryId, { deleted: true });
  if (!row) return null;
  await assertCanCreateMemory(db, principal, row.workspace_id);
  const res = await db.query<MemoryRow>(
    `UPDATE memories SET deleted_at = NULL, deleted_by = NULL, updated_at = NOW()
     WHERE id = $1 AND org_id = $2 AND deleted_at IS NOT NULL
     RETURNING *`,
    [memoryId, principal.orgId],
  );
  const restored = res.rows[0];
  if (!restored) return null;
  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId: restored.workspace_id,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "memory.restored",
    targetType: "memory",
    targetId: memoryId,
    ip: ctx?.ip,
    metadata: { ...writeMetadata(ctx), scope: restored.scope },
  });
  return toMemoryRecord(restored);
}

export async function logConversation(
  db: DbClient,
  principal: UserPrincipal,
  input: {
    sessionId: string;
    harness: HarnessType;
    title: string;
    summary: string;
    transcript: string;
    scope?: MemoryScope;
    project?: string;
    team?: string;
    workspace?: string;
    repoUrl?: string;
  },
): Promise<{
  conversation: ConversationRecord;
  redactionFindings: string[];
  autoCreatedProjects: ProjectSummary[];
}> {
  // Conversations default to private; redact secrets automatically if shared
  const scope: MemoryScope = input.scope ?? "private";

  // Every session is attributed to a workspace (explicit, token-bound, or the user's
  // default) so workspace admins can audit sessions and usage. Members may log into
  // any workspace they belong to but cannot opt out of attribution.
  let workspaceId: string | null = principal.defaultWorkspaceId;
  if (input.workspace) {
    const resolved = await resolveWorkspaceId(db, principal.orgId, input.workspace, principal.workspaceIds);
    if (!resolved || !principal.workspaceIds.includes(resolved)) {
      throw new AccessError("Workspace not found or you are not a member", 404);
    }
    workspaceId = resolved;
  }
  requireNotViewerWorkspaceId(principal, workspaceId);
  if (scope === "workspace" && !workspaceId) {
    throw new AccessError("No workspace available for a workspace-scoped session", 400);
  }
  const [{ projectId: resolvedProjectId, autoCreatedProjects }, resolvedTeamId] = await Promise.all([
    resolveOrCreateProjectFromInputs(db, principal, {
      project: input.project,
      repoUrl: input.repoUrl,
      textHints: [input.title, input.summary, input.transcript],
    }),
    resolveTeamId(db, principal.orgId, input.team),
  ]);
  const projectId =
    resolvedProjectId ?? (scope === "project" ? principal.defaultProjectId : null);
  const teamId =
    scope === "team" || scope === "project" ? (resolvedTeamId ?? principal.defaultTeamId) : null;

  // MNX-062: redact secrets on every write, private sessions included (launch-plan §5c).
  const titleRedaction = redactSecrets(input.title.trim());
  const summaryRedaction = redactSecrets(input.summary);
  const transcriptRedaction = redactSecrets(input.transcript);

  let redacted = titleRedaction.redacted || summaryRedaction.redacted || transcriptRedaction.redacted;
  const findingsSet = new Set<string>([
    ...titleRedaction.findings,
    ...summaryRedaction.findings,
    ...transcriptRedaction.findings,
  ]);

  const existing = await db.query<{
    id: string;
    owner_id: string;
    summary: string;
    transcript: string;
  }>(
    `SELECT id, owner_id, summary, transcript FROM conversations WHERE org_id = $1 AND session_id = $2 LIMIT 1`,
    [principal.orgId, input.sessionId],
  );

  if (existing.rows[0] && existing.rows[0].owner_id !== principal.userId) {
    throw new AccessError("A session with this id was logged by another user", 403);
  }

  if (existing.rows[0]) {
    // When summary/transcript are left empty the stored text is kept. Re-redact it, so rows
    // written before every scope was redacted cannot carry a secret into a shared scope.
    let nextSummary = summaryRedaction.text;
    let nextTranscript = transcriptRedaction.text;
    if (!nextSummary && existing.rows[0].summary) {
      const existingSummaryRedaction = redactSecrets(existing.rows[0].summary);
      if (existingSummaryRedaction.redacted) {
        nextSummary = existingSummaryRedaction.text;
        redacted = true;
        for (const f of existingSummaryRedaction.findings) findingsSet.add(f);
      }
    }
    if (!nextTranscript && existing.rows[0].transcript) {
      const existingTranscriptRedaction = redactSecrets(existing.rows[0].transcript);
      if (existingTranscriptRedaction.redacted) {
        nextTranscript = existingTranscriptRedaction.text;
        redacted = true;
        for (const f of existingTranscriptRedaction.findings) findingsSet.add(f);
      }
    }

    const res = await db.query<ConversationRow>(
      `UPDATE conversations
       SET harness = $1, title = $2,
           -- Empty values keep what is stored, so a summary-only update from the agent
           -- never wipes a transcript uploaded by a harness hook (and vice versa).
           summary = COALESCE(NULLIF($3, ''), summary),
           transcript = COALESCE(NULLIF($4, ''), transcript),
           scope = $5, project_id = COALESCE($6, project_id), team_id = $7, redacted = (redacted OR $8),
           workspace_id = $10, updated_at = NOW()
       WHERE id = $9
       RETURNING *`,
      [
        input.harness,
        titleRedaction.text,
        nextSummary,
        nextTranscript,
        scope,
        projectId,
        teamId,
        redacted,
        existing.rows[0].id,
        workspaceId,
      ],
    );
    return {
      conversation: toConversationRecord(res.rows[0]),
      redactionFindings: Array.from(findingsSet),
      autoCreatedProjects,
    };
  }

  const res = await db.query<ConversationRow>(
    `INSERT INTO conversations (
       id, org_id, team_id, project_id, owner_id, scope,
       session_id, harness, title, summary, transcript, redacted, workspace_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      newId("ses"),
      principal.orgId,
      teamId,
      projectId,
      principal.userId,
      scope,
      input.sessionId,
      input.harness,
      titleRedaction.text,
      summaryRedaction.text,
      transcriptRedaction.text,
      redacted,
      workspaceId,
    ],
  );
  return {
    conversation: toConversationRecord(res.rows[0]),
    redactionFindings: Array.from(findingsSet),
    autoCreatedProjects,
  };
}

export async function getConversation(
  db: DbClient,
  principal: UserPrincipal,
  sessionIdOrId: string,
): Promise<ConversationRecord | null> {
  const scopeFilter = buildScopeFilter({
    principal,
    scope: "all",
    startParamIndex: 1,
  });
  const p1 = `$${scopeFilter.nextParamIndex}`;
  const res = await db.query<ConversationRow>(
    `SELECT * FROM conversations
     WHERE ${scopeFilter.sql}
       AND (session_id = ${p1} OR id = ${p1})
     LIMIT 1`,
    [...scopeFilter.params, sessionIdOrId],
  );
  return res.rows[0] ? toConversationRecord(res.rows[0]) : null;
}

export async function listConversations(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    scope?: SearchScope;
    project?: string;
    team?: string;
    workspace?: string;
    harness?: string;
    query?: string;
    /** With scope "project": also return the caller's own private sessions linked to the project(s). */
    includePrivate?: boolean;
  } = {},
): Promise<ConversationRecord[]> {
  const [projectId, teamId, workspaceId] = await Promise.all([
    resolveProjectId(db, principal.orgId, options.project),
    resolveTeamId(db, principal.orgId, options.team),
    resolveWorkspaceId(db, principal.orgId, options.workspace),
  ]);
  const scopeFilter = buildScopeFilter({
    principal,
    scope: options.scope ?? "all",
    projectId,
    teamId,
    workspaceId,
    startParamIndex: 1,
  });

  const params: unknown[] = [...scopeFilter.params];
  let idx = scopeFilter.nextParamIndex;
  const extra: string[] = [];
  let scopeSql = scopeFilter.sql;

  if (options.scope === "project" && options.includePrivate) {
    // The caller's own private sessions linked to the selected project (or any of
    // their projects). Owner-only, so other members' private sessions stay hidden.
    const priv = buildScopeFilter({ principal, scope: "private", startParamIndex: idx });
    params.push(...priv.params);
    idx = priv.nextParamIndex;
    let projectMatch: string;
    if (options.project) {
      params.push(projectId);
      projectMatch = `project_id = $${idx++}`;
    } else {
      params.push(principal.projectIds);
      projectMatch = `project_id = ANY($${idx++}::text[])`;
    }
    scopeSql = `((${scopeFilter.sql}) OR ((${priv.sql}) AND ${projectMatch}))`;
  }

  if (options.harness) {
    params.push(options.harness);
    extra.push(`harness = $${idx++}`);
  }
  if (options.query?.trim()) {
    params.push(options.query.trim());
    const qParam = `$${idx++}`;
    params.push(`%${options.query.trim()}%`);
    const likeParam = `$${idx++}`;
    extra.push(
      `(search_vector @@ websearch_to_tsquery('english', ${qParam}) OR title ILIKE ${likeParam} OR summary ILIKE ${likeParam})`,
    );
  }

  const where = [scopeSql, ...extra].join(" AND ");
  const res = await db.query<ConversationRow>(
    `SELECT * FROM conversations WHERE ${where} ORDER BY updated_at DESC LIMIT 50`,
    params,
  );
  return res.rows.map(toConversationRecord);
}
