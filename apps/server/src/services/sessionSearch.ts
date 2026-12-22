import type { SearchScope, UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { buildScopeFilter, resolveProjectId, resolveTeamId, resolveWorkspaceId } from "./scope.js";

/**
 * MNX-091: session lookup for harnesses.
 * - findSessionsForTask: rank past sessions against the task text (any-word full-text),
 *   so start_session can return related older sessions, not only the newest ones.
 * - grepConversations: exact keyword / regex matching over title, summary and transcript
 *   with grep-like snippets, for identifiers full-text ranking misses (MNX-054, file paths).
 * Both use buildScopeFilter, so private sessions stay owner-only and the workspace lock holds.
 */

/** Light row: never loads whole transcripts, only the tail where handoff notes live. */
interface SessionLiteRow {
  id: string;
  session_id: string;
  title: string;
  harness: string;
  scope: string;
  project_id: string | null;
  updated_at: string | Date;
  summary: string;
  transcript_tail: string;
  rank?: number | string | null;
}

export interface SessionBrief {
  session_id: string;
  date: string;
  harness: string;
  title: string;
  scope: string;
  project_id: string | null;
  summary: string;
  /** The latest handoff "Next:" line, from the summary or the end of the transcript. */
  next: string | null;
}

export interface SessionSnippet {
  field: "title" | "summary" | "transcript";
  line: number;
  text: string;
}

export interface SessionGrepHit extends SessionBrief {
  matched_keywords: string[];
  snippets: SessionSnippet[];
}

const LITE_COLUMNS = `id, session_id, title, harness, scope, project_id, updated_at,
  left(summary, 4000) AS summary, right(transcript, 20000) AS transcript_tail`;

const SUMMARY_PREVIEW = 300;
const NEXT_MAX = 300;
const MAX_KEYWORDS = 10;
const MAX_KEYWORD_LENGTH = 200;
const SNIPPET_WIDTH = 240;

const NEXT_LINE_RE = /^[\s>*_-]*(?:\*\*|__)?\s*next(?:\s+steps?)?\s*(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+)$/gim;

/** Last "Next:" line of a handoff note, searching the summary first, then the transcript tail. */
export function extractNextLine(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    if (!text) continue;
    let last: string | null = null;
    for (const m of text.matchAll(NEXT_LINE_RE)) {
      const value = m[1]?.replace(/[*_`]+$/g, "").trim();
      if (value) last = value;
    }
    if (last) return last.length > NEXT_MAX ? `${last.slice(0, NEXT_MAX - 1)}…` : last;
  }
  return null;
}

/**
 * Turns free task text into an any-word websearch query ("a or b or c"), so a long task
 * description still matches sessions that share a few of its words.
 */
export function toAnyWordQuery(text: string | null | undefined, maxTerms = 12): string | null {
  if (!text) return null;
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && w !== "or" && w !== "and" && w !== "not");
  const unique = [...new Set(words)].slice(0, maxTerms);
  return unique.length > 0 ? unique.join(" or ") : null;
}

function toBrief(row: SessionLiteRow): SessionBrief {
  const updated = row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at);
  const summary = row.summary ?? "";
  return {
    session_id: row.session_id,
    date: updated.slice(0, 10),
    harness: row.harness,
    title: row.title,
    scope: row.scope,
    project_id: row.project_id,
    summary: summary.length > SUMMARY_PREVIEW ? `${summary.slice(0, SUMMARY_PREVIEW - 1)}…` : summary,
    next: extractNextLine(summary, row.transcript_tail),
  };
}

interface ScopeOptions {
  scope?: SearchScope;
  project?: string;
  team?: string;
  workspace?: string;
  harness?: string;
}

async function scopeWhere(db: DbClient, principal: UserPrincipal, options: ScopeOptions) {
  const [projectId, teamId, workspaceId] = await Promise.all([
    resolveProjectId(db, principal.orgId, options.project),
    resolveTeamId(db, principal.orgId, options.team),
    resolveWorkspaceId(db, principal.orgId, options.workspace),
  ]);
  const filter = buildScopeFilter({
    principal,
    scope: options.scope ?? "all",
    projectId,
    teamId,
    workspaceId,
    startParamIndex: 1,
  });
  const params: unknown[] = [...filter.params];
  const clauses = [filter.sql];
  let idx = filter.nextParamIndex;
  if (options.harness) {
    params.push(options.harness);
    clauses.push(`harness = $${idx++}`);
  }
  return { clauses, params, idx, projectId };
}

/** The most recent sessions, light (no full transcripts), with their handoff Next: line. */
export async function recentSessions(
  db: DbClient,
  principal: UserPrincipal,
  options: ScopeOptions & { limit?: number; excludeSessionIds?: string[] } = {},
): Promise<SessionBrief[]> {
  const { clauses, params, idx } = await scopeWhere(db, principal, options);
  let i = idx;
  if (options.excludeSessionIds?.length) {
    params.push(options.excludeSessionIds);
    clauses.push(`NOT (session_id = ANY($${i++}::text[]))`);
  }
  params.push(Math.min(Math.max(options.limit ?? 5, 1), 50));
  const res = await db.query<SessionLiteRow>(
    `SELECT ${LITE_COLUMNS} FROM conversations WHERE ${clauses.join(" AND ")}
     ORDER BY updated_at DESC LIMIT $${i}`,
    params,
  );
  return res.rows.map(toBrief);
}

/**
 * Past sessions related to a task: any-word full-text over title (A), summary (B) and
 * transcript (C), ranked, with sessions of the current project ranked higher. With
 * keywords, matches are the sessions containing them (match "all") or one of them
 * ("any"), and the task words only rank them.
 */
export async function findSessionsForTask(
  db: DbClient,
  principal: UserPrincipal,
  options: ScopeOptions & {
    text?: string | null;
    keywords?: string[];
    match?: "any" | "all";
    boostProjectId?: string | null;
    excludeSessionIds?: string[];
    limit?: number;
  },
): Promise<SessionBrief[]> {
  const query = toAnyWordQuery(options.text);
  const keywords = cleanKeywords(options.keywords);
  if (!query && keywords.length === 0) return [];

  const { clauses, params, idx } = await scopeWhere(db, principal, options);
  let i = idx;
  let rankExpr = "0";
  if (query) {
    params.push(query);
    const qParam = `$${i++}`;
    // With keywords, they decide what matches and the task words only rank.
    if (keywords.length === 0) clauses.push(`search_vector @@ websearch_to_tsquery('english', ${qParam})`);
    rankExpr = `ts_rank_cd(search_vector, websearch_to_tsquery('english', ${qParam}))`;
  }
  if (keywords.length > 0) {
    const parts = keywords.map((k) => {
      params.push(likePattern(k));
      const p = `$${i++}`;
      return `(title ILIKE ${p} OR summary ILIKE ${p} OR transcript ILIKE ${p})`;
    });
    clauses.push(`(${parts.join(options.match === "all" ? " AND " : " OR ")})`);
  }
  if (options.excludeSessionIds?.length) {
    params.push(options.excludeSessionIds);
    clauses.push(`NOT (session_id = ANY($${i++}::text[]))`);
  }
  if (options.boostProjectId) {
    params.push(options.boostProjectId);
    rankExpr = `(${rankExpr}) * (CASE WHEN project_id = $${i++} THEN 2 ELSE 1 END)`;
  }
  params.push(Math.min(Math.max(options.limit ?? 5, 1), 50));
  const res = await db.query<SessionLiteRow>(
    `SELECT ${LITE_COLUMNS}, ${rankExpr} AS rank FROM conversations
     WHERE ${clauses.join(" AND ")}
     ORDER BY rank DESC, updated_at DESC LIMIT $${i}`,
    params,
  );
  return res.rows.map(toBrief);
}

export class SessionGrepError extends Error {}

function cleanKeywords(keywords: string[] | undefined): string[] {
  return [...new Set((keywords ?? []).map((k) => k.trim()).filter(Boolean))]
    .slice(0, MAX_KEYWORDS)
    .map((k) => k.slice(0, MAX_KEYWORD_LENGTH));
}

function likePattern(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Grep over logged sessions: sessions whose title, summary or transcript contains the
 * keywords (substring, case-insensitive; or POSIX regex with regex=true), newest first,
 * each with up to `maxSnippets` matching lines and one line of context on each side.
 */
export async function grepConversations(
  db: DbClient,
  principal: UserPrincipal,
  options: ScopeOptions & {
    keywords: string[];
    match?: "any" | "all";
    regex?: boolean;
    limit?: number;
    maxSnippets?: number;
  },
): Promise<SessionGrepHit[]> {
  const keywords = cleanKeywords(options.keywords);
  if (keywords.length === 0) return [];

  const matchers: Array<{ keyword: string; re: RegExp }> = keywords.map((k) => {
    try {
      return { keyword: k, re: new RegExp(options.regex ? k : escapeRegExp(k), "i") };
    } catch {
      throw new SessionGrepError(`Invalid regular expression: ${k}`);
    }
  });

  const { clauses, params, idx } = await scopeWhere(db, principal, options);
  let i = idx;
  const parts = keywords.map((k) => {
    params.push(options.regex ? k : likePattern(k));
    const p = `$${i++}`;
    const op = options.regex ? "~*" : "ILIKE";
    return `(title ${op} ${p} OR summary ${op} ${p} OR transcript ${op} ${p})`;
  });
  clauses.push(`(${parts.join(options.match === "all" ? " AND " : " OR ")})`);
  params.push(Math.min(Math.max(options.limit ?? 10, 1), 20));

  let rows: SessionLiteRow[];
  try {
    const res = await db.query<SessionLiteRow>(
      `SELECT ${LITE_COLUMNS} FROM conversations WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC LIMIT $${i}`,
      params,
    );
    rows = res.rows;
  } catch (err) {
    if (options.regex) throw new SessionGrepError(`Regular expression rejected: ${(err as Error).message}`);
    throw err;
  }

  const maxSnippets = Math.min(Math.max(options.maxSnippets ?? 5, 1), 20);
  const hits: SessionGrepHit[] = [];
  // One transcript in memory at a time: transcripts can be up to 2 MB each.
  for (const row of rows) {
    const full = await db.query<{ summary: string; transcript: string }>(
      `SELECT summary, transcript FROM conversations WHERE id = $1`,
      [row.id],
    );
    const { summary = "", transcript = "" } = full.rows[0] ?? {};
    const snippets: SessionSnippet[] = [];
    const matched = new Set<string>();
    for (const [field, text] of [
      ["title", row.title],
      ["summary", summary],
      ["transcript", transcript],
    ] as const) {
      collectSnippets(field, text, matchers, snippets, matched, maxSnippets);
    }
    hits.push({ ...toBrief(row), matched_keywords: [...matched], snippets });
  }
  return hits;
}

function collectSnippets(
  field: SessionSnippet["field"],
  text: string,
  matchers: Array<{ keyword: string; re: RegExp }>,
  out: SessionSnippet[],
  matched: Set<string>,
  max: number,
): void {
  if (!text) return;
  // Note every keyword the field contains, even after the snippet cap is reached.
  for (const m of matchers) if (m.re.test(text)) matched.add(m.keyword);
  if (out.length >= max) return;
  const lines = text.split("\n");
  for (let n = 0; n < lines.length && out.length < max; n++) {
    const line = lines[n];
    let hit: RegExpExecArray | null = null;
    for (const m of matchers) {
      hit = m.re.exec(line);
      if (hit) break;
    }
    if (!hit) continue;
    const context: string[] = [];
    if (n > 0) context.push(clip(lines[n - 1], 0));
    context.push(clip(line, hit.index));
    if (n + 1 < lines.length) context.push(clip(lines[n + 1], 0));
    out.push({ field, line: n + 1, text: context.filter((l) => l.trim()).join("\n") });
    n++; // the next line is already shown as context
  }
}

/** A window of the line around `at`, so long JSON lines don't flood the result. */
function clip(line: string, at: number): string {
  if (line.length <= SNIPPET_WIDTH) return line;
  const start = Math.max(0, Math.min(at - SNIPPET_WIDTH / 3, line.length - SNIPPET_WIDTH));
  const s = Math.floor(start);
  return `${s > 0 ? "…" : ""}${line.slice(s, s + SNIPPET_WIDTH)}${s + SNIPPET_WIDTH < line.length ? "…" : ""}`;
}
