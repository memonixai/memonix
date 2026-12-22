import type { ProjectSummary, UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { canAutoCreateProject } from "../edition.js";

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
  repoUrl: string;
}

const IGNORED_OWNERS = new Set([
  "about",
  "apps",
  "codespaces",
  "collections",
  "contact",
  "copilot",
  "customer-stories",
  "discussions",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "readme",
  "resources",
  "search",
  "security",
  "settings",
  "signup",
  "site",
  "solutions",
  "sponsors",
  "topics",
  "trending",
]);

function slugifyRepo(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Extracts unique GitHub repository references from arbitrary text or URLs.
 * Supports HTTPS (`https://github.com/owner/repo`), bare (`github.com/owner/repo`),
 * and SSH (`git@github.com:owner/repo.git`) formats.
 */
export function extractGitHubRepos(text: string): ParsedGitHubRepo[] {
  if (!text) return [];
  const found = new Map<string, ParsedGitHubRepo>();

  const patterns = [
    /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
    /(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
    /(?:^|[\s([{"'`])github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const rawOwner = match[1]?.trim() ?? "";
      let rawRepo = match[2]?.trim() ?? "";
      rawRepo = rawRepo.replace(/[.,;:!?)'"`\]]+$/g, "").replace(/\.git$/i, "");

      if (!rawOwner || !rawRepo) continue;
      if (IGNORED_OWNERS.has(rawOwner.toLowerCase())) continue;
      if (rawRepo.startsWith(".") || rawOwner.startsWith(".")) continue;

      const key = `${rawOwner.toLowerCase()}/${rawRepo.toLowerCase()}`;
      if (!found.has(key)) {
        found.set(key, {
          owner: rawOwner,
          repo: rawRepo,
          fullName: `${rawOwner}/${rawRepo}`,
          repoUrl: `https://github.com/${rawOwner}/${rawRepo}`,
        });
      }
    }
  }

  return Array.from(found.values());
}

interface ProjectRow {
  id: string;
  org_id: string;
  team_id: string | null;
  slug: string;
  name: string;
  repo_url: string | null;
  description: string | null;
  created_at: string;
}

function toProjectSummary(row: ProjectRow): ProjectSummary {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    slug: row.slug,
    name: row.name,
    repoUrl: row.repo_url,
    description: row.description,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Finds an existing project matching a GitHub repository in the caller's org,
 * or automatically creates one if it doesn't exist yet.
 */
export async function ensureProjectForGitHubRepo(
  db: DbClient,
  principal: UserPrincipal,
  parsed: ParsedGitHubRepo,
): Promise<{ project: ProjectSummary; created: boolean } | null> {
  const existing = await db.query<ProjectRow>(
    `SELECT * FROM projects
     WHERE org_id = $1
       AND (
         lower(repo_url) = lower($2)
         OR lower(repo_url) = lower($3)
         OR slug = $4
       )
     LIMIT 1`,
    [
      principal.orgId,
      parsed.repoUrl,
      `${parsed.repoUrl}.git`,
      slugifyRepo(`${parsed.owner}-${parsed.repo}`),
    ],
  );

  if (existing.rows[0]) {
    return { project: toProjectSummary(existing.rows[0]), created: false };
  }

  // Respect plan project cap so passive GitHub URL detection never bypasses limits
  // and never breaks unrelated writes (e.g. save_memory, upsert_skill).
  if (!(await canAutoCreateProject(db, principal))) {
    return null;
  }

  const slug = slugifyRepo(`${parsed.owner}-${parsed.repo}`);
  const id = newId("prj");
  const inserted = await db.query<ProjectRow>(
    `INSERT INTO projects (id, org_id, team_id, slug, name, repo_url, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, slug) DO UPDATE
       SET repo_url = COALESCE(projects.repo_url, EXCLUDED.repo_url)
     RETURNING *`,
    [
      id,
      principal.orgId,
      principal.defaultTeamId,
      slug,
      parsed.fullName,
      parsed.repoUrl,
      `Auto-created from GitHub repository ${parsed.fullName}`,
    ],
  );

  const created = inserted.rows[0].id === id;
  if (created) {
    await db.query(
      `INSERT INTO project_members (project_id, user_id, role)
       VALUES ($1, $2, 'admin')
       ON CONFLICT DO NOTHING`,
      [inserted.rows[0].id, principal.userId],
    );
    if (!principal.projectIds.includes(inserted.rows[0].id)) {
      principal.projectIds.push(inserted.rows[0].id);
    }
  }

  return {
    project: toProjectSummary(inserted.rows[0]),
    created,
  };
}

/**
 * Resolves an explicit project ref (ID, slug, or GitHub URL) and scans any
 * supplied repoUrl / text hints for GitHub repos, automatically creating
 * projects for newly seen repositories.
 */
export async function resolveOrCreateProjectFromInputs(
  db: DbClient,
  principal: UserPrincipal,
  input: {
    project?: string | null;
    repoUrl?: string | null;
    textHints?: Array<string | null | undefined>;
  },
): Promise<{ projectId: string | null; autoCreatedProjects: ProjectSummary[] }> {
  const autoCreatedProjects: ProjectSummary[] = [];
  let resolvedProjectId: string | null = null;

  // 1. Check explicit `project` ref
  if (input.project?.trim()) {
    const ref = input.project.trim();
    const ghFromRef = extractGitHubRepos(ref);
    if (ghFromRef.length > 0) {
      const ensured = await ensureProjectForGitHubRepo(db, principal, ghFromRef[0]);
      if (ensured) {
        resolvedProjectId = ensured.project.id;
        if (ensured.created) autoCreatedProjects.push(ensured.project);
      }
    } else {
      const existing = await db.query<{ id: string }>(
        `SELECT id FROM projects WHERE org_id = $1 AND (id = $2 OR slug = $2 OR lower(name) = lower($2)) LIMIT 1`,
        [principal.orgId, ref],
      );
      if (existing.rows[0]) {
        resolvedProjectId = existing.rows[0].id;
      }
    }
  }

  // 2. Check explicit `repoUrl`
  if (input.repoUrl?.trim()) {
    const ghFromUrl = extractGitHubRepos(input.repoUrl.trim());
    if (ghFromUrl.length > 0) {
      const ensured = await ensureProjectForGitHubRepo(db, principal, ghFromUrl[0]);
      if (ensured) {
        if (!resolvedProjectId) resolvedProjectId = ensured.project.id;
        if (ensured.created && !autoCreatedProjects.some((p) => p.id === ensured.project.id)) {
          autoCreatedProjects.push(ensured.project);
        }
      }
    }
  }

  // 3. Scan text hints (content, title, summary, transcript, sourceUri) for GitHub repos
  if (input.textHints && input.textHints.length > 0) {
    const combined = input.textHints.filter(Boolean).join("\n");
    const detected = extractGitHubRepos(combined).slice(0, 5);
    for (const repo of detected) {
      const ensured = await ensureProjectForGitHubRepo(db, principal, repo);
      if (!ensured) continue;
      if (!resolvedProjectId) resolvedProjectId = ensured.project.id;
      if (ensured.created && !autoCreatedProjects.some((p) => p.id === ensured.project.id)) {
        autoCreatedProjects.push(ensured.project);
      }
    }
  }

  return { projectId: resolvedProjectId, autoCreatedProjects };
}
