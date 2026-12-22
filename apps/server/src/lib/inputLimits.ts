/**
 * Centralized request body, tool input, and chunking size limits (MNX-072).
 * Shared across Hono bodyLimit middleware, MCP tool schemas, REST routes,
 * and document ingestion.
 */
export const INPUT_LIMITS = {
  /** Max HTTP request body size for /mcp, /api/*, and /webhooks/* (5 MB). */
  maxRequestBodyBytes: 5 * 1024 * 1024,

  /** Max characters for save_memory.content / POST /api/memories content (20 KB). */
  memoryContent: 20 * 1024,

  /** Max characters for upsert_skill.content / POST /api/skills content (200 KB). */
  skillContent: 200 * 1024,

  /** Max characters for an attached skill file's content (200 KB). */
  skillFileContent: 200 * 1024,

  /** Max attached files in a single POST /api/skills request. */
  skillFilesMaxCount: 50,

  /** Max characters for an uploaded MCP tool script (200 KB). */
  toolScriptContent: 200 * 1024,

  /** Max characters for ingest_document.content / POST /api/docs content (2 MB). */
  documentContent: 2 * 1024 * 1024,

  /** Max characters for log_conversation.transcript / POST /api/sessions transcript (2 MB). */
  transcript: 2 * 1024 * 1024,

  /** Max characters for log_conversation.summary / POST /api/sessions summary (50 KB). */
  summary: 50 * 1024,

  /** Max characters for search queries across MCP and REST (2 KB). */
  query: 2 * 1024,

  /** Max characters for start_session.task (2 KB). */
  task: 2 * 1024,

  /** Max characters for document/session titles. */
  title: 200,

  /** Max characters for session IDs. */
  sessionId: 200,

  /** Max characters for slugs, names, and short identifiers (project, team, workspace, harness). */
  identifier: 200,

  /** Max characters for URLs and source URIs. */
  url: 2048,

  /** Max characters for skill changelogs. */
  changelog: 2000,

  /** Max characters for a single tag or harness tag. */
  tag: 64,

  /** Max number of tags / harness_tags per item. */
  maxTags: 50,

  /** Max file size for POST /api/docs/upload on paid plans (25 MB, MNX-092). */
  maxUploadBytes: 25 * 1024 * 1024,

  /** Max file size for POST /api/docs/upload on the Free plan (10 MB). */
  maxUploadBytesFree: 10 * 1024 * 1024,

  /** Target characters per document when an upload is split into parts. */
  uploadPartChars: 300 * 1024,

  /** Max documents one upload may be split into. */
  maxUploadParts: 30,

  /** Max chunks produced by a single ingest_document call. */
  maxDocumentChunks: 500,
} as const;

export class InputLimitError extends Error {
  readonly status: 400 | 413;

  constructor(message: string, status: 400 | 413 = 413) {
    super(message);
    this.name = "InputLimitError";
    this.status = status;
  }
}
