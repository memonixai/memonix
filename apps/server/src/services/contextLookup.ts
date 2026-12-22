import type { UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { buildScopeFilter, resolveWorkspaceId } from "./scope.js";
import { toAnyWordQuery } from "./sessionSearch.js";

/**
 * MNX-094: context lookup for every prompt. The Claude Code UserPromptSubmit hook sends the
 * prompt to POST /api/context/lookup and injects the answer as additionalContext, so a matching
 * skill is named to the model without it calling search_skills first.
 *
 * Kept cheap on purpose: lexical matches only (Postgres FTS + the local memory embedding), no
 * paid embedding call, every source bounded by a deadline, output capped to the user's budget.
 */

export const PROMPT_CONTEXT_DEFAULT_TOKENS = 300;
export const PROMPT_CONTEXT_MIN_TOKENS = 50;
export const PROMPT_CONTEXT_MAX_TOKENS = 2000;
/** Each source gets this long; a slow one is left out instead of delaying the prompt. */
export const LOOKUP_DEADLINE_MS = 350;
const CHARS_PER_TOKEN = 4;
const PER_SOURCE = 3;

// Words that carry no topic: "yes please continue" is trivial, "fix the deploy script" is not.
// English stopwords are here too: Postgres FTS drops them, so they could never count as a hit.
const FILLER = new Set(
  [
    "yes yeah yep nope okay sure please thanks thank continue proceed ahead next done good great nice fine cool",
    "looks keep going again more that this then now just also what why how can you could would should let lets",
    "the and for with from into onto are was were been being has have had our your its their them they there",
    "here when where which who whom will about after before does did doing not all any some each very too",
    "than out off over under again further once only own same both few most other such",
  ]
    .join(" ")
    .split(" "),
);

export interface PromptContextSettings {
  enabled: boolean;
  maxTokens: number;
}

export interface LookupItem {
  key: string;
  type: "skill" | "memory" | "doc" | "tool";
  label: string;
}

export interface LookupResult {
  enabled: boolean;
  skipped?: "disabled" | "trivial" | "no_match";
  context: string;
  items: LookupItem[];
  took_ms: number;
}

/** Topic words of a prompt, or null when it is trivial (a slash command, "ok", "yes continue"…). */
export function promptTerms(prompt: string): string[] | null {
  const text = prompt.trim();
  if (!text || text.startsWith("/")) return null;
  const query = toAnyWordQuery(text, 12);
  const terms = (query ?? "").split(" or ").filter((w) => w && !FILLER.has(w));
  return terms.length >= 2 ? terms : null;
}

export async function getPromptContextSettings(db: DbClient, userId: string): Promise<PromptContextSettings> {
  const res = await db.query<{ prompt_context_enabled: boolean | null; prompt_context_tokens: number | null }>(
    `SELECT prompt_context_enabled, prompt_context_tokens FROM users WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  return {
    enabled: row?.prompt_context_enabled ?? true,
    maxTokens: row?.prompt_context_tokens ?? PROMPT_CONTEXT_DEFAULT_TOKENS,
  };
}

export async function updatePromptContextSettings(
  db: DbClient,
  userId: string,
  input: Partial<PromptContextSettings>,
): Promise<PromptContextSettings> {
  const current = await getPromptContextSettings(db, userId);
  const next = {
    enabled: input.enabled ?? current.enabled,
    maxTokens: clampTokens(input.maxTokens ?? current.maxTokens),
  };
  await db.query(`UPDATE users SET prompt_context_enabled = $2, prompt_context_tokens = $3 WHERE id = $1`, [
    userId,
    next.enabled,
    next.maxTokens,
  ]);
  return next;
}

function clampTokens(n: number): number {
  return Math.min(Math.max(Math.round(n), PROMPT_CONTEXT_MIN_TOKENS), PROMPT_CONTEXT_MAX_TOKENS);
}

function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise.catch(() => fallback), timeout]).finally(() => clearTimeout(timer));
}

function oneLine(text: string | null | undefined, max: number): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

interface SkillHit {
  slug: string;
  description: string | null;
}
interface MemoryHit {
  id: string;
  kind: string;
  content: string;
}
interface ToolHit {
  id: string;
  name: string;
  kind: string;
  description: string | null;
}
interface DocHit {
  document_id: string;
  title: string;
  heading: string | null;
}

type Source = "skills" | "memories" | "tools" | "docs";

/**
 * Lexical matches only, and only rows that contain at least two distinct prompt terms:
 * a prompt shares one common word with almost everything, so a single hit is noise.
 */
async function lexicalMatches<T>(
  db: DbClient,
  principal: UserPrincipal,
  source: Source,
  terms: string[],
  workspaceId: string | null,
  limit: number,
): Promise<T[]> {
  const alias = source === "docs" ? "c" : "t";
  const filter = buildScopeFilter({ alias, principal, scope: "all", workspaceId, startParamIndex: 1 });
  const params: unknown[] = [...filter.params];
  let i = filter.nextParamIndex;
  const termsParam = `$${i++}`;
  params.push(terms);
  const anyParam = `$${i++}`;
  params.push(terms.join(" or "));
  const minParam = `$${i++}`;
  params.push(Math.min(2, terms.length));
  const sv = `${alias}.search_vector`;
  const hits = `(SELECT COUNT(*) FROM unnest(${termsParam}::text[]) w WHERE ${sv} @@ plainto_tsquery('english', w))`;
  const rank = `ts_rank_cd(${sv}, websearch_to_tsquery('english', ${anyParam}))`;
  const match = `${sv} @@ websearch_to_tsquery('english', ${anyParam})`;

  let select: string;
  let from: string;
  const extra: string[] = [];
  if (source === "skills") {
    params.push(principal.userId);
    select = "t.slug, t.description";
    from = "skills t";
    extra.push(`NOT EXISTS (SELECT 1 FROM user_skill_preferences usp
      WHERE usp.skill_id = t.id AND usp.user_id = $${i++} AND usp.enabled = FALSE)`);
  } else if (source === "memories") {
    select = "t.id, t.kind, t.content";
    from = "memories t";
    extra.push("t.deleted_at IS NULL");
  } else if (source === "tools") {
    select = "t.id, t.name, t.kind, t.description";
    from = "tools t";
    extra.push("t.enabled = TRUE");
  } else {
    select = "DISTINCT ON (c.document_id) c.document_id, d.title, c.heading";
    from = "document_chunks c JOIN documents d ON d.id = c.document_id";
  }
  params.push(limit);
  const limitParam = `$${i++}`;
  const where = [filter.sql, match, ...extra, `${hits} >= ${minParam}`].join(" AND ");
  const sql =
    source === "docs"
      ? `SELECT * FROM (
           SELECT ${select}, ${hits} AS hits, ${rank} AS rank FROM ${from} WHERE ${where}
           ORDER BY c.document_id, ${hits} DESC, ${rank} DESC
         ) x ORDER BY hits DESC, rank DESC LIMIT ${limitParam}`
      : `SELECT ${select}, ${hits} AS hits, ${rank} AS rank FROM ${from} WHERE ${where}
         ORDER BY hits DESC, rank DESC LIMIT ${limitParam}`;
  const res = await db.query<T & { hits: number; rank: number }>(sql, params);
  return res.rows;
}

export async function lookupPromptContext(
  db: DbClient,
  principal: UserPrincipal,
  input: { prompt: string; workspace?: string; exclude?: string[]; maxTokens?: number },
  options: { deadlineMs?: number } = {},
): Promise<LookupResult> {
  const started = Date.now();
  const done = (r: Omit<LookupResult, "took_ms">): LookupResult => ({ ...r, took_ms: Date.now() - started });

  const settings = await getPromptContextSettings(db, principal.userId);
  if (!settings.enabled) return done({ enabled: false, skipped: "disabled", context: "", items: [] });

  const terms = promptTerms(input.prompt);
  if (!terms) return done({ enabled: true, skipped: "trivial", context: "", items: [] });

  const deadline = options.deadlineMs ?? LOOKUP_DEADLINE_MS;
  const workspaceId = input.workspace
    ? await withDeadline(resolveWorkspaceId(db, principal.orgId, input.workspace), deadline, null)
    : null;
  const find = <T>(source: Source) =>
    withDeadline(lexicalMatches<T>(db, principal, source, terms, workspaceId, PER_SOURCE + 2), deadline, [] as T[]);
  const [skills, memories, docs, tools] = await Promise.all([
    find<SkillHit>("skills"),
    find<MemoryHit>("memories"),
    find<DocHit>("docs"),
    find<ToolHit>("tools"),
  ]);

  const exclude = new Set(input.exclude ?? []);
  const budget = clampTokens(input.maxTokens ?? settings.maxTokens) * CHARS_PER_TOKEN;
  const items: LookupItem[] = [];
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let used = 0;

  const add = (heading: string, entries: Array<{ item: LookupItem; line: string }>) => {
    const lines: string[] = [];
    for (const { item, line } of entries) {
      if (exclude.has(item.key) || lines.length >= PER_SOURCE) continue;
      const cost = line.length + 1 + (lines.length === 0 ? heading.length + 1 : 0);
      if (used + cost > budget) break;
      used += cost;
      lines.push(line);
      items.push(item);
    }
    if (lines.length) sections.push({ heading, lines });
  };

  add(
    "Skills (load with get_skill before following one):",
    skills.map((s) => ({
      item: { key: `skill:${s.slug}`, type: "skill" as const, label: s.slug },
      line: `- ${s.slug}: ${oneLine(s.description, 160)}`,
    })),
  );
  add(
    "Memories:",
    memories.map((m) => ({
      item: { key: `memory:${m.id}`, type: "memory" as const, label: oneLine(m.content, 60) },
      line: `- (${m.kind}) ${oneLine(m.content, 240)}`,
    })),
  );
  add(
    "Docs (search_docs for the text):",
    docs.map((d) => ({
      item: { key: `doc:${d.document_id}`, type: "doc" as const, label: d.title },
      line: `- ${oneLine(d.title, 100)}${d.heading ? ` > ${oneLine(d.heading, 80)}` : ""}`,
    })),
  );
  add(
    "Tools (get_tool for the install config):",
    tools.map((t) => ({
      item: { key: `tool:${t.id}`, type: "tool" as const, label: t.name },
      line: `- ${t.name} (${t.kind}): ${oneLine(t.description, 140)}`,
    })),
  );

  if (!items.length) return done({ enabled: true, skipped: "no_match", context: "", items: [] });
  const context = [
    "Memonix matched this prompt (automatic lookup; earlier matches in this session are not repeated):",
    ...sections.flatMap((s) => [s.heading, ...s.lines]),
  ].join("\n");
  return done({ enabled: true, context, items });
}
