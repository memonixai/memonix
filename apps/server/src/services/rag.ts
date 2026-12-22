import { createHash } from "node:crypto";
import type {
  DocSearchHit,
  DocTier,
  DocumentRecord,
  MemoryScope,
  ProjectSummary,
  SearchScope,
  UserPrincipal,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { INPUT_LIMITS, InputLimitError } from "../lib/inputLimits.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanIngestDocument } from "../edition.js";
import { chunkDocument } from "../lib/chunker.js";
import { redactSecrets } from "../lib/redactor.js";
import { embedText, embedTexts, toPgVectorLiteral } from "../lib/embeddings.js";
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

interface DocumentRow {
  id: string;
  org_id: string;
  team_id: string | null;
  project_id: string | null;
  workspace_id: string | null;
  owner_id: string;
  scope: MemoryScope;
  title: string;
  source_uri: string | null;
  tier: DocTier;
  mime_type: string;
  chunk_count: number;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

function toDocRecord(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id ?? null,
    ownerId: row.owner_id,
    scope: row.scope,
    title: row.title,
    sourceUri: row.source_uri,
    tier: row.tier,
    mimeType: row.mime_type,
    chunkCount: row.chunk_count,
    metadata: row.metadata ?? {},
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function ingestDocument(
  db: DbClient,
  principal: UserPrincipal,
  input: {
    title: string;
    content: string;
    sourceUri?: string;
    project?: string;
    team?: string;
    workspace?: string;
    repoUrl?: string;
    tier?: DocTier;
    scope?: MemoryScope;
    mimeType?: string;
    metadata?: Record<string, unknown>;
    maxChunks?: number;
  },
): Promise<{ document: DocumentRecord; autoCreatedProjects: ProjectSummary[] }> {
  await requireNotViewer(db, principal, input.workspace);
  // MNX-062: redact secrets on every write (all scopes) before chunking, storage and embedding.
  input = { ...input, title: redactSecrets(input.title).text, content: redactSecrets(input.content).text };
  const chunks = chunkDocument(input.content);
  const maxChunks = input.maxChunks ?? INPUT_LIMITS.maxDocumentChunks;
  if (chunks.length > maxChunks) {
    throw new InputLimitError(
      `Document produces ${chunks.length} chunks, which exceeds the maximum of ${maxChunks} chunks per ingest call. Split the document into smaller sections.`,
      413,
    );
  }
  const scope: MemoryScope = input.scope ?? "project";
  const tier: DocTier = input.tier ?? "reference";
  const workspaceId =
    scope === "workspace"
      ? await requireWorkspaceAdminTarget(db, principal, input.workspace)
      : lockedWorkspaceTag(principal);
  const [{ projectId: resolvedProjectId, autoCreatedProjects }, resolvedTeamId] = await Promise.all([
    resolveOrCreateProjectFromInputs(db, principal, {
      project: input.project,
      repoUrl: input.repoUrl,
      textHints: [input.sourceUri, input.content],
    }),
    resolveTeamId(db, principal.orgId, input.team),
  ]);
  const projectId =
    resolvedProjectId ?? (scope === "project" ? principal.defaultProjectId : null);
  const teamId =
    scope === "team" || scope === "project" ? (resolvedTeamId ?? principal.defaultTeamId) : null;
  const contentHash = createHash("sha256").update(input.content).digest("hex");
  const incomingBytes = chunks.reduce((sum, ch) => sum + Buffer.byteLength(ch.content, "utf8"), 0);

  let existingDocId: string | null = null;
  let replacedBytes = 0;
  if (input.sourceUri) {
    const existing = await db.query<{
      id: string;
      org_id: string;
      scope: MemoryScope;
      workspace_id: string | null;
      owner_id: string;
    }>(
      `SELECT id, org_id, scope, workspace_id, owner_id
       FROM documents
       WHERE org_id = $1 AND source_uri = $2 AND (scope <> 'private' OR owner_id = $3)
       LIMIT 1`,
      [principal.orgId, input.sourceUri, principal.userId],
    );
    const prev = existing.rows[0];
    if (prev && !isOutsideWorkspaceLock(principal, prev)) {
      existingDocId = prev.id;
      if (prev.scope === "workspace" && !isWorkspaceAdmin(principal, prev.workspace_id)) {
        throw new AccessError("Only workspace admins can re-index workspace documents", 403);
      }
      const bytesRes = await db.query<{ bytes: string }>(
        `SELECT COALESCE(SUM(OCTET_LENGTH(content)), 0)::text AS bytes
         FROM document_chunks WHERE document_id = $1`,
        [existingDocId],
      );
      replacedBytes = Number(bytesRes.rows[0]?.bytes ?? 0);
    }
  }

  await assertCanIngestDocument(db, principal, {
    workspaceId,
    isNewDocument: existingDocId === null,
    incomingBytes,
    replacedBytes,
  });

  let docId: string;
  if (existingDocId) {
    docId = existingDocId;
    await db.query(`DELETE FROM document_chunks WHERE document_id = $1`, [docId]);
    await db.query(
      `UPDATE documents
       SET title = $1, project_id = $2, team_id = $3, scope = $4, tier = $5,
           content_hash = $6, chunk_count = $7, metadata = $8::jsonb,
           workspace_id = $10, updated_at = NOW()
       WHERE id = $9`,
      [
        input.title.trim(),
        projectId,
        teamId,
        scope,
        tier,
        contentHash,
        chunks.length,
        JSON.stringify(input.metadata ?? {}),
        docId,
        workspaceId,
      ],
    );
  } else {
    docId = newId("doc");
    await db.query(
      `INSERT INTO documents (
         id, org_id, team_id, project_id, owner_id, scope,
         title, source_uri, tier, mime_type, content_hash, chunk_count, metadata, workspace_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)`,
      [
        docId,
        principal.orgId,
        teamId,
        projectId,
        principal.userId,
        scope,
        input.title.trim(),
        input.sourceUri ?? null,
        tier,
        input.mimeType ?? "text/markdown",
        contentHash,
        chunks.length,
        JSON.stringify(input.metadata ?? {}),
        workspaceId,
      ],
    );
  }

  const chunkTexts = chunks.map((chunk) => `${input.title}\n${chunk.heading ?? ""}\n${chunk.content}`);
  const embeddings = await embedTexts(chunkTexts, {
    db,
    orgId: principal.orgId,
    workspaceId: workspaceId ?? principal.defaultWorkspaceId,
    userId: principal.userId,
    op: "embedding:rag_chunk",
  });

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const emb = embeddings[i];
    await db.query(
      `INSERT INTO document_chunks (
         id, document_id, org_id, team_id, project_id, owner_id, scope,
         chunk_index, heading, content, token_count, metadata, embedding, workspace_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::vector,$14)`,
      [
        newId("chk"),
        docId,
        principal.orgId,
        teamId,
        projectId,
        principal.userId,
        scope,
        chunk.chunkIndex,
        chunk.heading,
        chunk.content,
        chunk.tokenCount,
        JSON.stringify(input.metadata ?? {}),
        toPgVectorLiteral(emb),
        workspaceId,
      ],
    );
  }

  const finalRes = await db.query<DocumentRow>(`SELECT * FROM documents WHERE id = $1`, [docId]);
  return { document: toDocRecord(finalRes.rows[0]), autoCreatedProjects };
}

/**
 * Hybrid search: Reciprocal Rank Fusion (RRF) combining Postgres FTS (BM25-like)
 * and pgvector cosine similarity, plus metadata filters (project, tier, scope).
 */
export async function searchDocs(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    query: string;
    project?: string;
    team?: string;
    workspace?: string;
    tier?: DocTier;
    scope?: SearchScope;
    topK?: number;
  },
): Promise<DocSearchHit[]> {
  const topK = Math.min(Math.max(options.topK ?? 8, 1), 25);
  const candidateLimit = Math.max(topK * 3, 20);
  const [projectId, teamId, workspaceId] = await Promise.all([
    resolveProjectId(db, principal.orgId, options.project),
    resolveTeamId(db, principal.orgId, options.team),
    resolveWorkspaceId(db, principal.orgId, options.workspace),
  ]);

  const scopeFilter = buildScopeFilter({
    alias: "c",
    principal,
    scope: options.scope ?? "all",
    projectId,
    teamId,
    workspaceId,
    startParamIndex: 1,
  });

  const baseParams: unknown[] = [...scopeFilter.params];
  let idx = scopeFilter.nextParamIndex;
  const extraClauses: string[] = [];

  if (options.tier) {
    baseParams.push(options.tier);
    extraClauses.push(`d.tier = $${idx++}`);
  }

  const whereBase = [scopeFilter.sql, ...extraClauses].join(" AND ");
  const queryVec = toPgVectorLiteral(
    await embedText(options.query, {
      db,
      orgId: principal.orgId,
      workspaceId: workspaceId ?? principal.defaultWorkspaceId,
      userId: principal.userId,
      op: "embedding:rag_search",
    }),
  );

  // 1. Lexical FTS candidates
  const lexParams = [...baseParams, options.query, candidateLimit];
  const qParam = `$${idx}`;
  const lexLimitParam = `$${idx + 1}`;
  const lexRes = await db.query<{
    chunk_id: string;
    document_id: string;
    title: string;
    source_uri: string | null;
    tier: DocTier;
    scope: MemoryScope;
    project_id: string | null;
    heading: string | null;
    chunk_index: number;
    content: string;
    lex_score: number;
  }>(
    `SELECT c.id AS chunk_id, c.document_id, d.title, d.source_uri, d.tier, c.scope,
            c.project_id, c.heading, c.chunk_index, c.content,
            ts_rank_cd(c.search_vector, websearch_to_tsquery('english', ${qParam})) AS lex_score
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE ${whereBase}
       AND c.search_vector @@ websearch_to_tsquery('english', ${qParam})
     ORDER BY lex_score DESC
     LIMIT ${lexLimitParam}`,
    lexParams,
  );

  // 2. Vector similarity candidates
  const vecParams = [...baseParams, queryVec, candidateLimit];
  const vecParam = `$${idx}`;
  const vecLimitParam = `$${idx + 1}`;
  const vecRes = await db.query<{
    chunk_id: string;
    document_id: string;
    title: string;
    source_uri: string | null;
    tier: DocTier;
    scope: MemoryScope;
    project_id: string | null;
    heading: string | null;
    chunk_index: number;
    content: string;
    vec_score: number;
  }>(
    `SELECT c.id AS chunk_id, c.document_id, d.title, d.source_uri, d.tier, c.scope,
            c.project_id, c.heading, c.chunk_index, c.content,
            1 - (c.embedding <=> ${vecParam}::vector) AS vec_score
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE ${whereBase}
       AND c.embedding IS NOT NULL
     ORDER BY c.embedding <=> ${vecParam}::vector ASC
     LIMIT ${vecLimitParam}`,
    vecParams,
  );

  // 3. Reciprocal Rank Fusion (k = 60) + title/heading boost rerank
  const K = 60;
  const queryLower = options.query.toLowerCase();
  const merged = new Map<string, DocSearchHit>();

  lexRes.rows.forEach((row, rank) => {
    const rrf = 1 / (K + rank + 1);
    merged.set(row.chunk_id, {
      chunkId: row.chunk_id,
      documentId: row.document_id,
      title: row.title,
      sourceUri: row.source_uri,
      tier: row.tier,
      scope: row.scope,
      projectId: row.project_id,
      heading: row.heading,
      chunkIndex: row.chunk_index,
      content: row.content,
      score: rrf,
      lexicalScore: Number(row.lex_score ?? 0),
      vectorScore: 0,
    });
  });

  vecRes.rows.forEach((row, rank) => {
    const rrf = 1 / (K + rank + 1);
    const existing = merged.get(row.chunk_id);
    if (existing) {
      existing.score += rrf;
      existing.vectorScore = Number(row.vec_score ?? 0);
    } else {
      merged.set(row.chunk_id, {
        chunkId: row.chunk_id,
        documentId: row.document_id,
        title: row.title,
        sourceUri: row.source_uri,
        tier: row.tier,
        scope: row.scope,
        projectId: row.project_id,
        heading: row.heading,
        chunkIndex: row.chunk_index,
        content: row.content,
        score: rrf,
        lexicalScore: 0,
        vectorScore: Number(row.vec_score ?? 0),
      });
    }
  });

  // Lightweight rerank boost for exact title / heading match and core tier
  const hits = Array.from(merged.values()).map((hit) => {
    let boost = 0;
    if (hit.title.toLowerCase().includes(queryLower)) boost += 0.008;
    if (hit.heading?.toLowerCase().includes(queryLower)) boost += 0.005;
    if (hit.tier === "core") boost += 0.002;
    return { ...hit, score: Number((hit.score + boost).toFixed(6)) };
  });

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, topK);
}

/** Loads documents by id, in the given order, without access checks (callers check). */
export async function getDocumentsByIds(db: DbClient, ids: string[]): Promise<DocumentRecord[]> {
  if (ids.length === 0) return [];
  const res = await db.query<DocumentRow>(`SELECT * FROM documents WHERE id = ANY($1::text[])`, [ids]);
  const byId = new Map(res.rows.map((r) => [r.id, toDocRecord(r)]));
  return ids.map((id) => byId.get(id)).filter((d): d is DocumentRecord => !!d);
}

export async function listDocuments(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    project?: string;
    team?: string;
    workspace?: string;
    tier?: DocTier;
    scope?: SearchScope;
    /** MNX-093: only documents whose source_uri starts with this (memonix push diffs). */
    sourcePrefix?: string;
  } = {},
): Promise<DocumentRecord[]> {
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

  if (options.tier) {
    params.push(options.tier);
    extra.push(`tier = $${idx++}`);
  }
  if (options.sourcePrefix) {
    params.push(options.sourcePrefix);
    extra.push(`starts_with(source_uri, $${idx++})`);
  }

  const where = [scopeFilter.sql, ...extra].join(" AND ");
  const limit = options.sourcePrefix ? 2000 : 100;
  const res = await db.query<DocumentRow>(
    `SELECT * FROM documents WHERE ${where} ORDER BY updated_at DESC LIMIT ${limit}`,
    params,
  );
  return res.rows.map(toDocRecord);
}

export async function deleteDocument(
  db: DbClient,
  principal: UserPrincipal,
  documentId: string,
  audit?: AuditContext,
): Promise<boolean> {
  await requireNotViewer(db, principal);
  const prev = await db.query<{
    scope: MemoryScope;
    workspace_id: string | null;
    org_id: string;
    owner_id: string;
    title: string;
  }>(
    `SELECT scope, workspace_id, org_id, owner_id, title FROM documents WHERE id = $1 AND org_id = $2`,
    [documentId, principal.orgId],
  );
  const row = prev.rows[0];
  if (!row || isOutsideWorkspaceLock(principal, row)) return false;
  // MNX-062: another user's private document is invisible: not deletable, not confirmed.
  if (row.scope === "private" && row.owner_id !== principal.userId) return false;
  requireNotViewerWorkspaceId(principal, row?.workspace_id);
  if (row?.scope === "workspace" && !isWorkspaceAdmin(principal, row.workspace_id)) {
    throw new AccessError("Only workspace admins can remove workspace documents", 403);
  }
  const res = await db.query(
    `DELETE FROM documents WHERE id = $1 AND org_id = $2`,
    [documentId, principal.orgId],
  );
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: row?.workspace_id ?? null,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "document.deleted",
      targetType: "document",
      targetId: documentId,
      ip: audit?.ip,
      metadata: {
        // Private titles stay out of the audit log, which workspace admins can read.
        ...(row?.title && row.scope !== "private" ? { title: row.title } : {}),
        ...(row?.scope ? { scope: row.scope } : {}),
      },
    });
    return true;
  }
  return false;
}
