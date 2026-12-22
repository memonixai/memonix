import type { UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { buildScopeFilter, requireNotViewer, resolveWorkspaceId } from "./scope.js";
import { slugify } from "./skills.js";

/** Slugs are lowercase words joined by single hyphens, as `slugify` makes them. */
export const PROJECT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ProjectRecord {
  id: string;
  org_id: string;
  team_id: string | null;
  slug: string;
  name: string;
  repo_url: string | null;
  description: string | null;
  created_at: string;
}

/** A project that blocks a create because its slug or repository URL is already taken. */
export class ProjectConflictError extends Error {
  readonly status = 409 as const;

  constructor(
    message: string,
    readonly existing: { id: string; slug: string; name: string },
  ) {
    super(message);
    this.name = "ProjectConflictError";
  }
}

export class ProjectInputError extends Error {
  readonly status = 400 as const;

  constructor(message: string) {
    super(message);
    this.name = "ProjectInputError";
  }
}

function repoVariants(repoUrl: string): string[] {
  const base = repoUrl.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  return [base.toLowerCase(), `${base}.git`.toLowerCase()];
}

/**
 * Creates a project in the caller's org and makes the caller its admin. Shared by
 * POST /api/projects and the create_project MCP tool. No repository is required.
 *
 * Refuses workspace viewers (AccessError) and a slug or repository URL another project
 * in the org already uses (ProjectConflictError), then runs `assertCanCreate` (the
 * hosted plan's project cap, which throws PlanLimitError) before inserting. The cap
 * check is passed in so this core service doesn't import the private plan code.
 */
export async function createProject(
  db: DbClient,
  principal: UserPrincipal,
  input: { name: string; slug?: string | null; repoUrl?: string | null; description?: string | null; workspace?: string | null },
  assertCanCreate: (db: DbClient, principal: UserPrincipal) => Promise<unknown> = async () => undefined,
): Promise<ProjectRecord> {
  await requireNotViewer(db, principal, input.workspace ?? null);

  const name = input.name.trim();
  if (name.length < 2) throw new ProjectInputError("Project name must be at least 2 characters");
  const slug = input.slug?.trim() ? input.slug.trim().toLowerCase() : slugify(name);
  if (!slug || !PROJECT_SLUG_PATTERN.test(slug) || slug.length > 80) {
    throw new ProjectInputError(
      "Project slug must be 1-80 lowercase letters, digits and single hyphens (for example my-project)",
    );
  }
  const repoUrl = input.repoUrl?.trim() || null;
  const description = input.description?.trim() || null;

  const clash = await db.query<{ id: string; slug: string; name: string; repo_url: string | null }>(
    `SELECT id, slug, name, repo_url FROM projects
     WHERE org_id = $1 AND (slug = $2 OR ($3::text[] IS NOT NULL AND lower(repo_url) = ANY($3::text[])))
     ORDER BY (slug = $2) DESC
     LIMIT 1`,
    [principal.orgId, slug, repoUrl ? repoVariants(repoUrl) : null],
  );
  const existing = clash.rows[0];
  if (existing) {
    const what = existing.slug === slug ? `slug "${slug}"` : `repository ${repoUrl}`;
    throw new ProjectConflictError(
      `A project with ${what} already exists: "${existing.name}" (slug ${existing.slug}). Use it, or pick another slug.`,
      { id: existing.id, slug: existing.slug, name: existing.name },
    );
  }

  await assertCanCreate(db, principal);

  const id = newId("prj");
  const res = await db.query<ProjectRecord>(
    `INSERT INTO projects (id, org_id, team_id, slug, name, repo_url, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, slug) DO NOTHING
     RETURNING *`,
    [id, principal.orgId, principal.defaultTeamId, slug, name, repoUrl, description],
  );
  const project = res.rows[0];
  if (!project) {
    // Lost a race with a concurrent create of the same slug.
    throw new ProjectConflictError(`A project with slug "${slug}" already exists. Pick another slug.`, {
      id: "",
      slug,
      name: slug,
    });
  }

  await db.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'admin') ON CONFLICT DO NOTHING`,
    [id, principal.userId],
  );
  if (!principal.projectIds.includes(id)) principal.projectIds.push(id);
  return project;
}

export interface ProjectListItem {
  id: string;
  slug: string;
  name: string;
  repo_url: string | null;
  description: string | null;
  created_at: string;
  counts: { skills: number; docs: number; memories: number };
}

/**
 * Lists the projects the caller is a member of, with how many skills, docs and
 * (non-deleted) memories each holds that the caller can see. Projects belong to the
 * org, not to a workspace, so `workspace` only narrows the counts.
 */
export async function listProjects(
  db: DbClient,
  principal: UserPrincipal,
  options: { workspace?: string | null; limit?: number } = {},
): Promise<ProjectListItem[]> {
  if (principal.projectIds.length === 0) return [];
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);
  const projects = await db.query<Omit<ProjectListItem, "counts">>(
    `SELECT id, slug, name, repo_url, description, created_at FROM projects
     WHERE org_id = $1 AND id = ANY($2::text[])
     ORDER BY name
     LIMIT $3`,
    [principal.orgId, principal.projectIds, limit],
  );
  if (projects.rows.length === 0) return [];

  const workspaceId = options.workspace
    ? await resolveWorkspaceId(db, principal.orgId, options.workspace, principal.workspaceIds)
    : null;
  const filter = buildScopeFilter({ principal, scope: "all", workspaceId, startParamIndex: 1 });
  const idsParam = `$${filter.nextParamIndex}`;
  const ids = projects.rows.map((p) => p.id);
  const countIn = (table: string, extra = "") =>
    db.query<{ project_id: string; n: string }>(
      `SELECT project_id, COUNT(*)::text AS n FROM ${table}
       WHERE ${filter.sql} AND project_id = ANY(${idsParam}::text[]) ${extra}
       GROUP BY project_id`,
      [...filter.params, ids],
    );
  const [skills, docs, memories] = await Promise.all([
    countIn("skills"),
    countIn("documents"),
    countIn("memories", "AND deleted_at IS NULL"),
  ]);
  const byProject = (rows: Array<{ project_id: string; n: string }>) =>
    new Map(rows.map((r) => [r.project_id, Number(r.n)]));
  const skillN = byProject(skills.rows);
  const docN = byProject(docs.rows);
  const memN = byProject(memories.rows);

  return projects.rows.map((p) => ({
    ...p,
    created_at: new Date(p.created_at).toISOString(),
    counts: { skills: skillN.get(p.id) ?? 0, docs: docN.get(p.id) ?? 0, memories: memN.get(p.id) ?? 0 },
  }));
}
