import type {
  MemoryScope,
  ProjectSummary,
  SearchScope,
  SkillFileRecord,
  SkillRecord,
  SkillVersionRecord,
  UserPrincipal,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { redactSecrets } from "../lib/redactor.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanCreateSkill } from "../edition.js";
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
  lockedWorkspaceTag,
} from "./scope.js";

interface SkillRow {
  id: string;
  org_id: string;
  team_id: string | null;
  project_id: string | null;
  workspace_id: string | null;
  owner_id: string;
  scope: MemoryScope;
  name: string;
  slug: string;
  description: string;
  content: string;
  harness_tags: string[];
  tags: string[];
  version: number;
  created_at: string;
  updated_at: string;
  disabled?: boolean | null;
}

function toSkillRecord(row: SkillRow): SkillRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    teamId: row.team_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id ?? null,
    ownerId: row.owner_id,
    scope: row.scope,
    name: row.name,
    slug: row.slug,
    description: row.description,
    content: row.content,
    harnessTags: row.harness_tags ?? [],
    tags: row.tags ?? [],
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.disabled !== undefined && row.disabled !== null ? { disabled: !!row.disabled } : {}),
  };
}

/** Workspace-scoped skills can only be changed by admins of that workspace. */
function assertCanModifySkill(principal: UserPrincipal, skill: { scope: MemoryScope; workspaceId: string | null }) {
  if (skill.scope === "workspace" && !isWorkspaceAdmin(principal, skill.workspaceId)) {
    throw new AccessError("Workspace skills are managed by workspace admins; you can only enable or disable them for yourself", 403);
  }
}

const SKILL_LIST_COLUMNS = `id, org_id, team_id, project_id, workspace_id, owner_id, scope, name, slug, description,
              harness_tags, tags, version, created_at, updated_at`;

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export async function searchSkills(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    query?: string;
    harness?: string;
    scope?: SearchScope;
    project?: string;
    team?: string;
    workspace?: string;
    limit?: number;
    /** Hide skills the caller switched off (used for MCP/harness discovery). */
    excludeDisabled?: boolean;
  } = {},
): Promise<Array<Omit<SkillRecord, "content"> & { rank?: number }>> {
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
  const extraClauses: string[] = [];

  params.push(principal.userId);
  const userParam = `$${idx++}`;
  const disabledExpr = `EXISTS (SELECT 1 FROM user_skill_preferences usp
     WHERE usp.skill_id = skills.id AND usp.user_id = ${userParam} AND usp.enabled = FALSE)`;
  if (options.excludeDisabled) {
    extraClauses.push(`NOT ${disabledExpr}`);
  }

  if (options.harness) {
    params.push(options.harness);
    extraClauses.push(`$${idx++} = ANY(harness_tags)`);
  }

  // Callers cap their own limits; 500 is for `memonix pull skills` (MNX-093).
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 500);
  const q = options.query?.trim();

  if (q) {
    const qParam = `$${idx++}`;
    params.push(q);
    const likeParam = `$${idx++}`;
    params.push(`%${q}%`);
    params.push(limit);
    const limitParam = `$${idx++}`;

    const where = [
      scopeFilter.sql,
      ...extraClauses,
      `(search_vector @@ websearch_to_tsquery('english', ${qParam}) OR name ILIKE ${likeParam} OR description ILIKE ${likeParam})`,
    ].join(" AND ");

    const res = await db.query<SkillRow & { rank: number }>(
      `SELECT ${SKILL_LIST_COLUMNS}, ${disabledExpr} AS disabled,
              ts_rank_cd(search_vector, websearch_to_tsquery('english', ${qParam})) AS rank
       FROM skills
       WHERE ${where}
       ORDER BY rank DESC, updated_at DESC
       LIMIT ${limitParam}`,
      params,
    );
    return res.rows.map((r) => ({
      ...toSkillRecord({ ...r, content: "" }),
      rank: Number(r.rank ?? 0),
    }));
  }

  params.push(limit);
  const limitParam = `$${idx++}`;
  const where = [scopeFilter.sql, ...extraClauses].join(" AND ");

  const res = await db.query<SkillRow>(
    `SELECT ${SKILL_LIST_COLUMNS}, ${disabledExpr} AS disabled
     FROM skills
     WHERE ${where}
     ORDER BY updated_at DESC
     LIMIT ${limitParam}`,
    params,
  );
  return res.rows.map((r) => toSkillRecord({ ...r, content: "" }));
}

/**
 * Returns EXACT verbatim skill content (never summarized or mangled).
 */
export async function getSkill(
  db: DbClient,
  principal: UserPrincipal,
  nameOrSlug: string,
  options: { excludeDisabled?: boolean } = {},
): Promise<SkillRecord | null> {
  const scopeFilter = buildScopeFilter({
    principal,
    scope: "all",
    startParamIndex: 1,
  });
  const params = [...scopeFilter.params, nameOrSlug, slugify(nameOrSlug), principal.userId];
  const p1 = `$${scopeFilter.nextParamIndex}`;
  const p2 = `$${scopeFilter.nextParamIndex + 1}`;
  const p3 = `$${scopeFilter.nextParamIndex + 2}`;
  const disabledExpr = `EXISTS (SELECT 1 FROM user_skill_preferences usp
     WHERE usp.skill_id = skills.id AND usp.user_id = ${p3} AND usp.enabled = FALSE)`;

  const res = await db.query<SkillRow>(
    `SELECT *, ${disabledExpr} AS disabled FROM skills
     WHERE ${scopeFilter.sql}
       AND (id = ${p1} OR slug = ${p2} OR lower(name) = lower(${p1}))
       ${options.excludeDisabled ? `AND NOT ${disabledExpr}` : ""}
     LIMIT 1`,
    params,
  );
  return res.rows[0] ? toSkillRecord(res.rows[0]) : null;
}

export async function upsertSkill(
  db: DbClient,
  principal: UserPrincipal,
  input: {
    name: string;
    description: string;
    content: string;
    scope?: MemoryScope;
    project?: string;
    team?: string;
    workspace?: string;
    repoUrl?: string;
    harnessTags?: string[];
    tags?: string[];
    changelog?: string;
    files?: Array<{ path: string; content: string; mimeType?: string }>;
  },
  options: {
    /**
     * MNX-093 (memonix push): leave the skill alone, without a new version, when nothing
     * in it would change, and remove stored files missing from `files`.
     */
    sync?: boolean;
  } = {},
): Promise<{ skill: SkillRecord; autoCreatedProjects: ProjectSummary[]; unchanged?: boolean }> {
  await requireNotViewer(db, principal, input.workspace);
  // MNX-062: redact secrets on every write (all scopes), files and versions included.
  input = {
    ...input,
    description: redactSecrets(input.description).text,
    content: redactSecrets(input.content).text,
    changelog: input.changelog === undefined ? undefined : redactSecrets(input.changelog).text,
    files: input.files?.map((f) => ({ ...f, content: redactSecrets(f.content).text })),
  };
  const slug = slugify(input.name);
  const scope: MemoryScope = input.scope ?? "team";
  const workspaceId =
    scope === "workspace"
      ? await requireWorkspaceAdminTarget(db, principal, input.workspace)
      : lockedWorkspaceTag(principal);
  const [{ projectId: resolvedProjectId, autoCreatedProjects }, resolvedTeamId] = await Promise.all([
    resolveOrCreateProjectFromInputs(db, principal, {
      project: input.project,
      repoUrl: input.repoUrl,
      textHints: [input.description, input.content],
    }),
    resolveTeamId(db, principal.orgId, input.team),
  ]);
  const projectId =
    resolvedProjectId ?? (scope === "project" ? principal.defaultProjectId : null);
  const teamId =
    scope === "team"
      ? (resolvedTeamId ?? principal.defaultTeamId)
      : scope === "project"
        ? (resolvedTeamId ?? principal.defaultTeamId)
        : null;
  const harnessTags =
    input.harnessTags && input.harnessTags.length > 0
      ? input.harnessTags
      : ["claude-code", "cursor", "codex", "gemini-cli", "antigravity"];
  const tags = input.tags ?? [];

  const existing = await db.query<SkillRow>(
    `SELECT * FROM skills WHERE org_id = $1 AND slug = $2 LIMIT 1`,
    [principal.orgId, slug],
  );

  if (existing.rows[0]) {
    const prev = existing.rows[0];
    // MNX-062: someone else's private skill is never overwritten (its versions would leak).
    if (prev.scope === "private" && prev.owner_id !== principal.userId) {
      throw new AccessError("A skill with this name already exists; choose another name", 409);
    }
    assertCanModifySkill(principal, { scope: prev.scope, workspaceId: prev.workspace_id });
    if (options.sync) {
      const prevFiles = await listSkillFiles(db, prev.id);
      const wanted = new Map(
        (input.files ?? []).map((f) => [normalizeSkillFilePath(f.path), { content: f.content, mimeType: f.mimeType?.trim() || "text/plain" }]),
      );
      const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
      const filesSame =
        prevFiles.length === wanted.size &&
        prevFiles.every((f) => {
          const w = wanted.get(f.path);
          return w !== undefined && w.content === f.content && w.mimeType === f.mimeType;
        });
      const same =
        filesSame &&
        prev.name === input.name.trim() &&
        prev.description === input.description.trim() &&
        prev.content === input.content &&
        prev.scope === scope &&
        (prev.project_id ?? null) === (projectId ?? null) &&
        (prev.team_id ?? null) === (teamId ?? null) &&
        (prev.workspace_id ?? null) === (workspaceId ?? null) &&
        sameList(prev.harness_tags ?? [], harnessTags) &&
        sameList(prev.tags ?? [], tags);
      if (same) return { skill: toSkillRecord(prev), autoCreatedProjects, unchanged: true };
      const stale = prevFiles.filter((f) => !wanted.has(f.path)).map((f) => f.id);
      if (stale.length > 0) {
        await db.query(`DELETE FROM skill_files WHERE skill_id = $1 AND id = ANY($2::text[])`, [prev.id, stale]);
      }
    }
    const nextVersion = prev.version + 1;
    const updated = await db.query<SkillRow>(
      `UPDATE skills
       SET name = $1, description = $2, content = $3, scope = $4,
           project_id = $5, team_id = $6, harness_tags = $7, tags = $8,
           version = $9, workspace_id = $11, updated_at = NOW()
       WHERE id = $10
       RETURNING *`,
      [
        input.name.trim(),
        input.description.trim(),
        input.content,
        scope,
        projectId,
        teamId,
        harnessTags,
        tags,
        nextVersion,
        prev.id,
        workspaceId,
      ],
    );

    await db.query(
      `INSERT INTO skill_versions (id, skill_id, version, content, changelog, author_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        newId("skv"),
        prev.id,
        nextVersion,
        input.content,
        input.changelog ?? `Updated to v${nextVersion}`,
        principal.userId,
      ],
    );

    if (input.files && input.files.length > 0) {
      for (const f of input.files) {
        await upsertSkillFileRecord(db, prev.id, f);
      }
    }

    return { skill: toSkillRecord(updated.rows[0]), autoCreatedProjects };
  }

  await assertCanCreateSkill(db, principal, workspaceId);

  const id = newId("skl");
  const inserted = await db.query<SkillRow>(
    `INSERT INTO skills (
       id, org_id, team_id, project_id, owner_id, scope,
       name, slug, description, content, harness_tags, tags, version, workspace_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13)
     RETURNING *`,
    [
      id,
      principal.orgId,
      teamId,
      projectId,
      principal.userId,
      scope,
      input.name.trim(),
      slug,
      input.description.trim(),
      input.content,
      harnessTags,
      tags,
      workspaceId,
    ],
  );

  await db.query(
    `INSERT INTO skill_versions (id, skill_id, version, content, changelog, author_id)
     VALUES ($1, $2, 1, $3, $4, $5)`,
    [newId("skv"), id, input.content, input.changelog ?? "Initial version", principal.userId],
  );

  if (input.files && input.files.length > 0) {
    for (const f of input.files) {
      await upsertSkillFileRecord(db, id, f);
    }
  }

  return { skill: toSkillRecord(inserted.rows[0]), autoCreatedProjects };
}

export async function listSkillVersions(
  db: DbClient,
  skillId: string,
): Promise<SkillVersionRecord[]> {
  const res = await db.query<{
    id: string;
    skill_id: string;
    version: number;
    content: string;
    changelog: string | null;
    author_id: string;
    created_at: string;
  }>(
    `SELECT id, skill_id, version, content, changelog, author_id, created_at
     FROM skill_versions
     WHERE skill_id = $1
     ORDER BY version DESC`,
    [skillId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    skillId: r.skill_id,
    version: r.version,
    content: r.content,
    changelog: r.changelog,
    authorId: r.author_id,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function deleteSkill(
  db: DbClient,
  principal: UserPrincipal,
  skillId: string,
  audit?: AuditContext,
): Promise<boolean> {
  await requireNotViewer(db, principal);
  const existing = await getSkill(db, principal, skillId);
  if (!existing) return false;
  requireNotViewerWorkspaceId(principal, existing.workspaceId);
  assertCanModifySkill(principal, existing);
  const res = await db.query(
    `DELETE FROM skills WHERE id = $1 AND org_id = $2`,
    [existing.id, principal.orgId],
  );
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: existing.workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "skill.deleted",
      targetType: "skill",
      targetId: existing.id,
      ip: audit?.ip,
      // Private names stay out of the audit log, which workspace admins can read (MNX-062).
      metadata:
        existing.scope === "private"
          ? { scope: existing.scope }
          : { name: existing.name, slug: existing.slug, scope: existing.scope },
    });
    return true;
  }
  return false;
}

/**
 * Enables or disables a visible skill for the caller only. Disabled skills stay in the
 * workspace (and visible in the Web UI) but are hidden from the caller's MCP harnesses.
 */
export async function setSkillPreference(
  db: DbClient,
  principal: UserPrincipal,
  skillIdOrSlug: string,
  enabled: boolean,
): Promise<SkillRecord | null> {
  await requireNotViewer(db, principal);
  const skill = await getSkill(db, principal, skillIdOrSlug);
  if (!skill) return null;
  requireNotViewerWorkspaceId(principal, skill.workspaceId);
  await db.query(
    `INSERT INTO user_skill_preferences (user_id, skill_id, enabled, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id, skill_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
    [principal.userId, skill.id, enabled],
  );
  return { ...skill, disabled: !enabled };
}

export async function moveSkill(
  db: DbClient,
  principal: UserPrincipal,
  skillIdOrSlug: string,
  input: {
    scope: MemoryScope;
    project?: string;
    team?: string;
    workspace?: string;
  },
): Promise<{ skill: SkillRecord } | { error: string; status: 400 | 403 | 404 | 409 }> {
  try {
    await requireNotViewer(db, principal, input.workspace);
  } catch (err) {
    if (err instanceof AccessError) return { error: err.message, status: err.status };
    throw err;
  }
  const existing = await getSkill(db, principal, skillIdOrSlug);
  if (!existing) {
    return { error: "Skill not found", status: 404 };
  }
  try {
    requireNotViewerWorkspaceId(principal, existing.workspaceId);
  } catch (err) {
    if (err instanceof AccessError) return { error: err.message, status: err.status };
    throw err;
  }
  if (existing.scope === "workspace" && !isWorkspaceAdmin(principal, existing.workspaceId)) {
    return { error: "Only workspace admins can move workspace skills", status: 403 };
  }

  let nextProjectId: string | null = null;
  let nextTeamId: string | null = null;
  let nextWorkspaceId: string | null = null;

  if (input.scope === "workspace") {
    try {
      nextWorkspaceId = await requireWorkspaceAdminTarget(db, principal, input.workspace);
    } catch (err) {
      if (err instanceof AccessError) return { error: err.message, status: err.status };
      throw err;
    }
  } else if (input.scope === "project") {
    const resolvedProjectId =
      (await resolveProjectId(db, principal.orgId, input.project)) ??
      (input.project ? null : principal.defaultProjectId);
    if (!resolvedProjectId) {
      return { error: "Target project not found", status: 400 };
    }
    if (principal.role !== "admin" && !principal.projectIds.includes(resolvedProjectId)) {
      return { error: "You are not a member of the target project", status: 403 };
    }
    const projRes = await db.query<{ team_id: string | null }>(
      `SELECT team_id FROM projects WHERE id = $1 AND org_id = $2 LIMIT 1`,
      [resolvedProjectId, principal.orgId],
    );
    nextProjectId = resolvedProjectId;
    nextTeamId = projRes.rows[0]?.team_id ?? null;
  } else if (input.scope === "team") {
    const resolvedTeamId =
      (await resolveTeamId(db, principal.orgId, input.team)) ??
      (input.team ? null : principal.defaultTeamId);
    if (!resolvedTeamId) {
      return { error: "Target team not found", status: 400 };
    }
    if (principal.role !== "admin" && !principal.teamIds.includes(resolvedTeamId)) {
      return { error: "You are not a member of the target team", status: 403 };
    }
    nextTeamId = resolvedTeamId;
    nextProjectId = null;
  }

  const updated = await db.query<SkillRow>(
    `UPDATE skills
     SET scope = $1, project_id = $2, team_id = $3, workspace_id = $6, updated_at = NOW()
     WHERE id = $4 AND org_id = $5
     RETURNING *`,
    [input.scope, nextProjectId, nextTeamId, existing.id, principal.orgId, nextWorkspaceId],
  );

  return { skill: toSkillRecord(updated.rows[0]) };
}

interface SkillFileRow {
  id: string;
  skill_id: string;
  path: string;
  content: string;
  mime_type: string;
  created_at: string;
  updated_at: string;
}

function toSkillFileRecord(row: SkillFileRow): SkillFileRecord {
  return {
    id: row.id,
    skillId: row.skill_id,
    path: row.path,
    content: row.content,
    mimeType: row.mime_type,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function normalizeSkillFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\.\.+/g, ".");
}

async function upsertSkillFileRecord(
  db: DbClient,
  skillId: string,
  input: { path: string; content: string; mimeType?: string },
): Promise<SkillFileRecord> {
  input = { ...input, content: redactSecrets(input.content).text };
  const normalizedPath = normalizeSkillFilePath(input.path);
  const mimeType = input.mimeType?.trim() || "text/plain";
  const id = newId("skf");
  const res = await db.query<SkillFileRow>(
    `INSERT INTO skill_files (id, skill_id, path, content, mime_type)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (skill_id, path) DO UPDATE
       SET content = EXCLUDED.content,
           mime_type = EXCLUDED.mime_type,
           updated_at = NOW()
     RETURNING *`,
    [id, skillId, normalizedPath, input.content, mimeType],
  );
  return toSkillFileRecord(res.rows[0]);
}

export async function listSkillFiles(
  db: DbClient,
  skillId: string,
): Promise<SkillFileRecord[]> {
  const res = await db.query<SkillFileRow>(
    `SELECT * FROM skill_files WHERE skill_id = $1 ORDER BY path ASC`,
    [skillId],
  );
  return res.rows.map(toSkillFileRecord);
}

export async function upsertSkillFile(
  db: DbClient,
  principal: UserPrincipal,
  skillIdOrSlug: string,
  input: { path: string; content: string; mimeType?: string },
): Promise<SkillFileRecord | null> {
  await requireNotViewer(db, principal);
  const skill = await getSkill(db, principal, skillIdOrSlug);
  if (!skill) return null;
  requireNotViewerWorkspaceId(principal, skill.workspaceId);
  assertCanModifySkill(principal, skill);
  return upsertSkillFileRecord(db, skill.id, input);
}

export async function deleteSkillFile(
  db: DbClient,
  principal: UserPrincipal,
  skillIdOrSlug: string,
  fileId: string,
  audit?: AuditContext,
): Promise<boolean> {
  await requireNotViewer(db, principal);
  const skill = await getSkill(db, principal, skillIdOrSlug);
  if (!skill) return false;
  requireNotViewerWorkspaceId(principal, skill.workspaceId);
  assertCanModifySkill(principal, skill);
  const res = await db.query(
    `DELETE FROM skill_files WHERE id = $1 AND skill_id = $2`,
    [fileId, skill.id],
  );
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: skill.workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "skill_file.deleted",
      targetType: "skill_file",
      targetId: fileId,
      ip: audit?.ip,
      metadata: { skillId: skill.id, skillSlug: skill.slug, scope: skill.scope },
    });
    return true;
  }
  return false;
}
