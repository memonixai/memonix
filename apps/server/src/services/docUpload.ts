/**
 * File uploads into the RAG knowledge base (MNX-092): POST /api/docs/upload.
 *
 * The file's text is extracted server-side (lib/fileExtract.ts), split into parts
 * that each fit one document (≤ INPUT_LIMITS.maxDocumentChunks chunks), and every
 * part goes through ingestDocument, which redacts secrets, enforces plan limits and
 * embeds. The same file (by SHA-256) uploaded again returns the documents already
 * indexed instead of embedding it twice.
 */
import { createHash } from "node:crypto";
import type { DocTier, DocumentRecord, MemoryScope, ProjectSummary, UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { chunkDocument } from "../lib/chunker.js";
import { extractUploadedFile, FileExtractError, splitIntoParts } from "../lib/fileExtract.js";
import { INPUT_LIMITS } from "../lib/inputLimits.js";
import { deleteDocument, getDocumentsByIds, ingestDocument } from "./rag.js";
import { isOutsideWorkspaceLock, requireNotViewer } from "./scope.js";

export interface UploadDocumentInput {
  filename: string;
  bytes: Uint8Array;
  title?: string;
  sourceUri?: string;
  project?: string;
  team?: string;
  workspace?: string;
  repoUrl?: string;
  tier?: DocTier;
  scope?: MemoryScope;
  /** Largest file accepted, from the caller's plan (routes pass it; core stays plan-agnostic). */
  maxBytes?: number;
}

export interface UploadDocumentResult {
  documents: DocumentRecord[];
  deduplicated: boolean;
  file: { name: string; kind: string; bytes: number; sha256: string; pageCount: number | null; characters: number };
  autoCreatedProjects: ProjectSummary[];
}

function titleFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const noExt = base.replace(/\.[a-z0-9]+$/i, "");
  return noExt.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Untitled upload";
}

/** Splits sections into parts whose chunk count fits one document. */
function partsWithinChunkLimit(sections: Parameters<typeof splitIntoParts>[0]): string[] {
  let maxChars: number = INPUT_LIMITS.uploadPartChars;
  for (let attempt = 0; attempt < 6; attempt++) {
    const parts = splitIntoParts(sections, maxChars);
    if (parts.every((p) => chunkDocument(p).length <= INPUT_LIMITS.maxDocumentChunks)) return parts;
    maxChars = Math.floor(maxChars * 0.7);
  }
  throw new FileExtractError("File can't be split into documents of an allowed size.", 422);
}

export async function uploadDocument(
  db: DbClient,
  principal: UserPrincipal,
  input: UploadDocumentInput,
): Promise<UploadDocumentResult> {
  await requireNotViewer(db, principal, input.workspace);
  const limit = Math.min(input.maxBytes ?? INPUT_LIMITS.maxUploadBytes, INPUT_LIMITS.maxUploadBytes);
  if (input.bytes.length > limit) {
    throw new FileExtractError(
      `File is ${input.bytes.length} bytes; your plan allows uploads up to ${limit} bytes.`,
      413,
    );
  }

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const filename = input.filename.split(/[\\/]/).pop()?.slice(0, 200) || "upload";

  // Same file already indexed and visible to this user: return it instead of embedding again.
  // MNX-093: with a sourceUri (memonix push), only the document(s) at that path count, so
  // the same file pushed to two paths or projects is indexed at each.
  const requestedUri = input.sourceUri?.trim() || null;
  const dup = await db.query<{ id: string; org_id: string; scope: MemoryScope; workspace_id: string | null; owner_id: string }>(
    `SELECT id, org_id, scope, workspace_id, owner_id FROM documents
     WHERE org_id = $1 AND metadata->>'fileSha256' = $2 AND (scope <> 'private' OR owner_id = $3)
       AND ($4::text IS NULL OR source_uri = $4 OR starts_with(source_uri, $4 || '#part-'))
       AND ($4::text IS NULL OR $5::text IS NULL OR tier = $5)
     ORDER BY created_at`,
    [principal.orgId, sha256, principal.userId, requestedUri, input.tier ?? null],
  );
  const visibleDupIds = dup.rows.filter((r) => !isOutsideWorkspaceLock(principal, r)).map((r) => r.id);
  if (visibleDupIds.length > 0) {
    const documents = await getDocumentsByIds(db, visibleDupIds);
    if (documents.length > 0) {
      const meta = (documents[0].metadata as { upload?: { kind?: string; pageCount?: number | null; characters?: number } }).upload;
      return {
        documents,
        deduplicated: true,
        file: {
          name: filename,
          kind: meta?.kind ?? "unknown",
          bytes: input.bytes.length,
          sha256,
          pageCount: meta?.pageCount ?? null,
          characters: meta?.characters ?? 0,
        },
        autoCreatedProjects: [],
      };
    }
  }

  const extracted = await extractUploadedFile(filename, input.bytes);
  const characters = extracted.sections.reduce((n, s) => n + s.text.length, 0);
  if (characters < 10) {
    throw new FileExtractError(
      extracted.kind === "pdf"
        ? "No text found in this PDF. Scanned PDFs need OCR first."
        : "No text found in this file.",
      422,
    );
  }

  const parts = partsWithinChunkLimit(extracted.sections);
  if (parts.length > INPUT_LIMITS.maxUploadParts) {
    throw new FileExtractError(
      `File splits into ${parts.length} documents; the maximum per upload is ${INPUT_LIMITS.maxUploadParts}.`,
      413,
    );
  }

  const baseTitle = (input.title?.trim() || extracted.title || titleFromFilename(filename)).slice(0, INPUT_LIMITS.title - 20);
  const baseUri = input.sourceUri?.trim() || `upload:${sha256.slice(0, 16)}/${encodeURIComponent(filename)}`;
  const documents: DocumentRecord[] = [];
  const autoCreatedProjects: ProjectSummary[] = [];
  try {
    for (let i = 0; i < parts.length; i++) {
      const multi = parts.length > 1;
      const res = await ingestDocument(db, principal, {
        title: multi ? `${baseTitle} (part ${i + 1}/${parts.length})` : baseTitle,
        content: parts[i],
        sourceUri: multi ? `${baseUri}#part-${i + 1}` : baseUri,
        project: input.project,
        team: input.team,
        workspace: input.workspace,
        repoUrl: input.repoUrl,
        tier: input.tier,
        scope: input.scope,
        mimeType: extracted.mimeType,
        metadata: {
          fileSha256: sha256,
          upload: {
            filename,
            kind: extracted.kind,
            bytes: input.bytes.length,
            pageCount: extracted.pageCount ?? null,
            characters,
            part: i + 1,
            parts: parts.length,
          },
        },
      });
      documents.push(res.document);
      autoCreatedProjects.push(...res.autoCreatedProjects);
    }
  } catch (err) {
    // All or nothing: don't leave half a book indexed (e.g. a plan limit hit on part 3).
    for (const doc of documents) {
      await deleteDocument(db, principal, doc.id).catch(() => undefined);
    }
    throw err;
  }

  // MNX-093: a re-pushed file that now splits into fewer parts (or none) leaves the old
  // extra parts behind; remove them so the path holds only the current text.
  if (requestedUri) {
    const kept = new Set(documents.map((d) => d.id));
    const stale = await db.query<{ id: string }>(
      `SELECT id FROM documents
       WHERE org_id = $1 AND (source_uri = $2 OR starts_with(source_uri, $2 || '#part-'))
         AND (scope <> 'private' OR owner_id = $3)`,
      [principal.orgId, requestedUri, principal.userId],
    );
    for (const row of stale.rows) {
      if (!kept.has(row.id)) await deleteDocument(db, principal, row.id).catch(() => undefined);
    }
  }

  return {
    documents,
    deduplicated: false,
    file: {
      name: filename,
      kind: extracted.kind,
      bytes: input.bytes.length,
      sha256,
      pageCount: extracted.pageCount ?? null,
      characters,
    },
    autoCreatedProjects,
  };
}
