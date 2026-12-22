import type { UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { searchDocs } from "../services/rag.js";
import { buildScopeFilter, resolveWorkspaceId } from "../services/scope.js";
import { getSkill, listSkillFiles, searchSkills } from "../services/skills.js";
import { getTool, listTools } from "../services/tools.js";
import { toAnyWordQuery } from "../services/sessionSearch.js";

/**
 * MNX-091: what the hub holds, told to the harness without a search first.
 * Used by start_session, the memonix://catalog resource, prompts (one per skill) and the
 * live summary in the initialize instructions. Every query goes through buildScopeFilter
 * (private = owner only, workspace lock honoured) and skips skills the caller disabled.
 */

export const CATALOG_MAX_BYTES = 4096;

export interface CatalogSkill {
  slug: string;
  description: string;
  scope: string;
}
export interface CatalogTool {
  id: string;
  name: string;
  description: string;
  kind: string;
  scope: string;
  enabled: boolean;
}
export interface CatalogProject {
  id: string;
  slug: string;
  name: string;
}
export interface CatalogDoc {
  id: string;
  title: string;
  tier: string;
  project: string;
}

export interface CatalogCounts {
  projects: number;
  skills: number;
  docs: number;
  tools: number;
  memories: number;
  sessions: number;
}

export interface Catalog {
  projects: CatalogProject[];
  skills: CatalogSkill[];
  /** Doc titles grouped by project slug, then tier. */
  docs: Record<string, Record<string, string[]>>;
  tools: CatalogTool[];
  counts: CatalogCounts;
  /** Set when the lists were cut to fit the size cap. */
  more?: string;
}

/** Full (uncapped) lists, as loaded; `capCatalog` turns them into a Catalog. */
export interface CatalogData {
  projects: CatalogProject[];
  skills: CatalogSkill[];
  docs: CatalogDoc[];
  tools: CatalogTool[];
  counts: CatalogCounts;
}

const NO_PROJECT = "(no project)";

function oneLine(text: string | null | undefined, max = 120): string {
  const first = (text ?? "").replace(/\s+/g, " ").trim();
  const sentence = first.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? first;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

async function scoped(db: DbClient, principal: UserPrincipal, workspace: string | undefined) {
  const workspaceId = workspace ? await resolveWorkspaceId(db, principal.orgId, workspace) : null;
  return buildScopeFilter({ principal, scope: "all", workspaceId, startParamIndex: 1 });
}

export async function loadCatalogData(
  db: DbClient,
  principal: UserPrincipal,
  options: { workspace?: string } = {},
): Promise<CatalogData> {
  const filter = await scoped(db, principal, options.workspace);
  const userParam = `$${filter.nextParamIndex}`;
  const disabled = `EXISTS (SELECT 1 FROM user_skill_preferences usp
     WHERE usp.skill_id = skills.id AND usp.user_id = ${userParam} AND usp.enabled = FALSE)`;

  const [projectsRes, skills, skillCount, docsRes, docCount, tools, toolCount, memCount, sessCount] =
    await Promise.all([
      principal.projectIds.length > 0
        ? db.query<CatalogProject>(
            `SELECT id, slug, name FROM projects WHERE id = ANY($1::text[]) ORDER BY name LIMIT 100`,
            [principal.projectIds],
          )
        : Promise.resolve({ rows: [] as CatalogProject[] }),
      searchSkills(db, principal, { workspace: options.workspace, limit: 50, excludeDisabled: true }),
      db.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM skills WHERE ${filter.sql} AND NOT ${disabled}`,
        [...filter.params, principal.userId],
      ),
      db.query<{ id: string; title: string; tier: string; project_slug: string | null }>(
        `SELECT d.id, d.title, d.tier, p.slug AS project_slug
         FROM (SELECT id, title, tier, project_id, updated_at FROM documents WHERE ${filter.sql}
               ORDER BY updated_at DESC LIMIT 200) d
         LEFT JOIN projects p ON p.id = d.project_id
         ORDER BY d.updated_at DESC`,
        filter.params,
      ),
      db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM documents WHERE ${filter.sql}`, filter.params),
      listTools(db, principal, { workspace: options.workspace, limit: 100 }),
      db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM tools WHERE ${filter.sql}`, filter.params),
      db.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM memories WHERE ${filter.sql} AND deleted_at IS NULL`,
        filter.params,
      ),
      db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM conversations WHERE ${filter.sql}`, filter.params),
    ]);

  return {
    projects: projectsRes.rows.map((p) => ({ id: p.id, slug: p.slug, name: p.name })),
    skills: skills.map((s) => ({ slug: s.slug, description: oneLine(s.description), scope: s.scope })),
    docs: docsRes.rows.map((d) => ({
      id: d.id,
      title: d.title,
      tier: d.tier,
      project: d.project_slug ?? NO_PROJECT,
    })),
    tools: tools.map((t) => ({
      id: t.id,
      name: t.name,
      description: oneLine(t.description),
      kind: t.kind,
      scope: t.scope,
      enabled: t.enabled,
    })),
    counts: {
      projects: projectsRes.rows.length,
      skills: Number(skillCount.rows[0]?.n ?? 0),
      docs: Number(docCount.rows[0]?.n ?? 0),
      tools: Number(toolCount.rows[0]?.n ?? 0),
      memories: Number(memCount.rows[0]?.n ?? 0),
      sessions: Number(sessCount.rows[0]?.n ?? 0),
    },
  };
}

/**
 * Fits the catalog into `maxBytes` of JSON: projects first, then skills, tools and doc
 * titles, item by item while the budget lasts. What doesn't fit is named in `more` with
 * the search tool that finds it.
 */
export function capCatalog(data: CatalogData, maxBytes = CATALOG_MAX_BYTES): Catalog {
  const catalog: Catalog = { projects: [], skills: [], docs: {}, tools: [], counts: data.counts };
  // Reserve room for the counts and the "more" note.
  let used = JSON.stringify(catalog).length + 160;
  const fits = (item: unknown, extra = 0) => {
    const size = JSON.stringify(item).length + 1 + extra;
    if (used + size > maxBytes) return false;
    used += size;
    return true;
  };

  const omitted = { projects: 0, skills: 0, tools: 0, docs: 0 };
  for (const p of data.projects) {
    if (fits(p)) catalog.projects.push(p);
    else omitted.projects++;
  }
  // Skills/tools/docs beyond the loaded page also count as omitted.
  omitted.skills = Math.max(0, data.counts.skills - data.skills.length);
  omitted.tools = Math.max(0, data.counts.tools - data.tools.length);
  omitted.docs = Math.max(0, data.counts.docs - data.docs.length);
  for (const s of data.skills) {
    if (fits(s)) catalog.skills.push(s);
    else omitted.skills++;
  }
  for (const t of data.tools) {
    if (fits(t)) catalog.tools.push(t);
    else omitted.tools++;
  }
  for (const d of data.docs) {
    // A new project or tier key costs its name plus JSON punctuation.
    const byTier = catalog.docs[d.project];
    const extra = (byTier ? 0 : d.project.length + 6) + (byTier?.[d.tier] ? 0 : d.tier.length + 6);
    if (!fits(d.title, extra)) {
      omitted.docs++;
      continue;
    }
    const tiers = (catalog.docs[d.project] ??= {});
    (tiers[d.tier] ??= []).push(d.title);
  }

  const notes: string[] = [];
  if (omitted.skills) notes.push(`${omitted.skills} more skills (search_skills)`);
  if (omitted.tools) notes.push(`${omitted.tools} more tools (memonix://catalog or the web UI)`);
  if (omitted.docs) notes.push(`${omitted.docs} more docs (search_docs)`);
  if (omitted.projects) notes.push(`${omitted.projects} more projects`);
  if (notes.length) catalog.more = `${notes.join(", ")}.`;
  return catalog;
}

export async function buildCatalog(
  db: DbClient,
  principal: UserPrincipal,
  options: { workspace?: string; maxBytes?: number } = {},
): Promise<Catalog> {
  return capCatalog(await loadCatalogData(db, principal, options), options.maxBytes);
}

/** Docs chunks, tools and skills that match the task's words (any word). */
export async function matchTask(
  db: DbClient,
  principal: UserPrincipal,
  options: { task?: string | null; workspace?: string; project?: string },
) {
  const query = toAnyWordQuery(options.task);
  if (!options.task?.trim() || !query) return { docs: [], tools: [], skills: [] };
  const [docs, tools, skills] = await Promise.all([
    searchDocs(db, principal, { query, workspace: options.workspace, topK: 3 }).catch(() => []),
    listTools(db, principal, { query, workspace: options.workspace, limit: 5 }),
    searchSkills(db, principal, { query, workspace: options.workspace, limit: 5, excludeDisabled: true }),
  ]);
  return {
    docs: docs.map((h) => ({
      document_id: h.documentId,
      citation: `${h.title}${h.heading ? ` > ${h.heading}` : ""}`,
      tier: h.tier,
      source_uri: h.sourceUri,
      excerpt: h.content.length > 300 ? `${h.content.slice(0, 299)}…` : h.content,
    })),
    tools: tools.map((t) => ({ id: t.id, name: t.name, description: oneLine(t.description), kind: t.kind })),
    skills: skills.map((s) => ({ slug: s.slug, description: oneLine(s.description) })),
  };
}

/** Short live summary for the initialize instructions: counts and the top skill names. */
export function liveSummary(data: CatalogData): string {
  const c = data.counts;
  const top = data.skills
    .slice(0, 8)
    .map((s) => s.slug)
    .join(", ");
  return [
    `This workspace holds ${c.skills} skills, ${c.docs} docs, ${c.tools} tool integrations, ${c.memories} memories and ${c.sessions} logged sessions across ${c.projects} projects.`,
    top ? `Skills include: ${top}. Each skill is also an MCP prompt.` : "",
    "Resources: memonix://catalog (everything, by name), memonix://skills/{slug}, memonix://docs/{id}, memonix://tools/{id}.",
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Resource bodies ────────────────────────────────────────────────────────

export async function readSkillResource(db: DbClient, principal: UserPrincipal, slug: string) {
  const skill = await getSkill(db, principal, slug, { excludeDisabled: true });
  if (!skill) return null;
  const files = await listSkillFiles(db, skill.id);
  const parts = [
    `# ${skill.name} (v${skill.version})`,
    `Scope: ${skill.scope} | Slug: ${skill.slug} | Harnesses: ${skill.harnessTags.join(", ")}`,
    `---`,
    skill.content,
  ];
  if (files.length > 0) {
    parts.push("", "## Attached Skill Files");
    for (const f of files) parts.push("", `### ${f.path}`, "```", f.content, "```");
  }
  return { skill, text: parts.join("\n") };
}

export async function readDocResource(db: DbClient, principal: UserPrincipal, id: string) {
  const filter = buildScopeFilter({ principal, scope: "all", startParamIndex: 1 });
  const idParam = `$${filter.nextParamIndex}`;
  const doc = await db.query<{ id: string; title: string; tier: string; source_uri: string | null; scope: string }>(
    `SELECT id, title, tier, source_uri, scope FROM documents WHERE ${filter.sql} AND id = ${idParam} LIMIT 1`,
    [...filter.params, id],
  );
  const row = doc.rows[0];
  if (!row) return null;
  const chunks = await db.query<{ heading: string | null; content: string }>(
    `SELECT heading, content FROM document_chunks WHERE document_id = $1 ORDER BY chunk_index`,
    [row.id],
  );
  const header = [`# ${row.title}`, `Tier: ${row.tier} | Scope: ${row.scope}${row.source_uri ? ` | Source: ${row.source_uri}` : ""}`, "---"];
  return { doc: row, text: [...header, ...chunks.rows.map((c) => c.content)].join("\n\n") };
}

/** A tool's setup, without secrets: header and env values are never included, only names. */
export async function readToolResource(db: DbClient, principal: UserPrincipal, id: string) {
  const tool = await getTool(db, principal, id);
  if (!tool) return null;
  const body = {
    id: tool.id,
    name: tool.name,
    slug: tool.slug,
    description: tool.description,
    kind: tool.kind,
    transport: tool.transport,
    scope: tool.scope,
    enabled: tool.enabled,
    endpoint: tool.endpoint,
    command: tool.command,
    args: tool.args,
    script_filename: tool.scriptFilename,
    header_names: Object.keys(tool.headers ?? {}),
    env_names: Object.keys(tool.env ?? {}),
    tags: tool.tags,
  };
  return { tool, text: JSON.stringify(body, null, 2) };
}
