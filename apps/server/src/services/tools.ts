import type {
  MemoryScope,
  SearchScope,
  ToolKind,
  ToolRecord,
  ToolScriptRuntime,
  ToolTransport,
  UserPrincipal,
} from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { assertCanCreateTool } from "../edition.js";
import { redactSecrets } from "../lib/redactor.js";
import { decryptStringMap, encryptStringMap } from "../lib/secretBox.js";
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
import { slugify } from "./skills.js";

interface ToolRow {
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
  kind: ToolKind;
  transport: ToolTransport;
  endpoint: string | null;
  command: string | null;
  args: string[];
  script_filename: string | null;
  script_runtime: ToolScriptRuntime | null;
  script_content: string | null;
  headers: Record<string, string>;
  env: Record<string, string>;
  config: Record<string, unknown>;
  enabled: boolean;
  tags: string[];
  redacted: boolean;
  approved_at?: string | null;
  approved_by?: string | null;
  created_at: string;
  updated_at: string;
}

function toToolRecord(row: ToolRow): ToolRecord {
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
    kind: row.kind,
    transport: row.transport,
    endpoint: row.endpoint,
    command: row.command,
    args: row.args ?? [],
    scriptFilename: row.script_filename ?? null,
    scriptRuntime: row.script_runtime ?? null,
    scriptContent: row.script_content ?? null,
    // Header/env values are stored encrypted (MNX-062); decrypt for whoever can see the tool.
    headers: decryptStringMap(row.headers),
    env: decryptStringMap(row.env),
    config: row.config ?? {},
    enabled: row.enabled,
    tags: row.tags ?? [],
    redacted: row.redacted,
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : null,
    approvedBy: row.approved_by ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function redactStringMap(
  map: Record<string, string>,
  shouldRedact: boolean,
): { value: Record<string, string>; findings: string[] } {
  if (!shouldRedact) return { value: map, findings: [] };
  const findings = new Set<string>();
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    const res = redactSecrets(v);
    out[k] = res.text;
    for (const f of res.findings) findings.add(f);
  }
  return { value: out, findings: Array.from(findings) };
}

export function sanitizeScriptFilename(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const base = raw.trim().replace(/^.*[/\\]/, "").replace(/\.\.+/g, ".");
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 160) || null;
}

export function inferScriptRuntime(filename: string | null): ToolScriptRuntime {
  const lower = (filename ?? "").toLowerCase();
  if (lower.endsWith(".py")) return "uv";
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return "tsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "node";
  if (lower.endsWith(".sh") || lower.endsWith(".bash")) return "bash";
  return "uv";
}

export function defaultCommandForScript(
  runtime: ToolScriptRuntime,
  slug: string,
  filename: string,
): { command: string; args: string[] } {
  const localPath = `~/.memonix/tools/${slug}/${filename}`;
  switch (runtime) {
    case "uv":
      return { command: "uv", args: ["run", localPath] };
    case "python":
      return { command: "python3", args: [localPath] };
    case "node":
      return { command: "node", args: [localPath] };
    case "tsx":
      return { command: "npx", args: ["-y", "tsx", localPath] };
    case "bash":
      return { command: "bash", args: [localPath] };
  }
}

export async function listTools(
  db: DbClient,
  principal: UserPrincipal,
  options: {
    query?: string;
    scope?: SearchScope;
    project?: string;
    team?: string;
    workspace?: string;
    kind?: ToolKind;
    enabled?: boolean;
    limit?: number;
  } = {},
): Promise<ToolRecord[]> {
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

  if (options.kind) {
    params.push(options.kind);
    extraClauses.push(`kind = $${idx++}`);
  }
  if (typeof options.enabled === "boolean") {
    params.push(options.enabled);
    extraClauses.push(`enabled = $${idx++}`);
  }

  const q = options.query?.trim();
  if (q) {
    const qParam = `$${idx++}`;
    params.push(q);
    const likeParam = `$${idx++}`;
    params.push(`%${q}%`);
    extraClauses.push(
      `(search_vector @@ websearch_to_tsquery('english', ${qParam}) OR name ILIKE ${likeParam} OR description ILIKE ${likeParam} OR endpoint ILIKE ${likeParam} OR command ILIKE ${likeParam})`,
    );
  }

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  params.push(limit);
  const limitParam = `$${idx++}`;

  const where = [scopeFilter.sql, ...extraClauses].join(" AND ");
  const res = await db.query<ToolRow>(
    `SELECT * FROM tools
     WHERE ${where}
     ORDER BY enabled DESC, updated_at DESC
     LIMIT ${limitParam}`,
    params,
  );
  return res.rows.map(toToolRecord);
}

export async function getTool(
  db: DbClient,
  principal: UserPrincipal,
  id: string,
): Promise<ToolRecord | null> {
  const scopeFilter = buildScopeFilter({
    principal,
    scope: "all",
    startParamIndex: 1,
  });
  const params = [...scopeFilter.params, id];
  const idParam = `$${scopeFilter.nextParamIndex}`;
  const res = await db.query<ToolRow>(
    `SELECT * FROM tools WHERE ${scopeFilter.sql} AND id = ${idParam} LIMIT 1`,
    params,
  );
  return res.rows[0] ? toToolRecord(res.rows[0]) : null;
}

/**
 * Find a visible tool by ID, slug or name (case-insensitive), for MCP get/update/delete.
 * An exact ID wins; among same-slug tools in different scopes, an optional `scope`
 * narrows the match, otherwise the most recently updated one is returned.
 */
export async function findTool(
  db: DbClient,
  principal: UserPrincipal,
  nameOrId: string,
  options: { scope?: MemoryScope } = {},
): Promise<ToolRecord | null> {
  const key = nameOrId.trim();
  if (!key) return null;
  const byId = await getTool(db, principal, key);
  if (byId) return byId;
  const scopeFilter = buildScopeFilter({ principal, scope: "all", startParamIndex: 1 });
  const params: unknown[] = [...scopeFilter.params, slugify(key) || key, key];
  let idx = scopeFilter.nextParamIndex;
  const slugParam = `$${idx++}`;
  const nameParam = `$${idx++}`;
  let scopeClause = "";
  if (options.scope) {
    params.push(options.scope);
    scopeClause = ` AND scope = $${idx++}`;
  }
  const res = await db.query<ToolRow>(
    `SELECT * FROM tools
     WHERE ${scopeFilter.sql} AND (slug = ${slugParam} OR lower(name) = lower(${nameParam}))${scopeClause}
     ORDER BY updated_at DESC
     LIMIT 1`,
    params,
  );
  return res.rows[0] ? toToolRecord(res.rows[0]) : null;
}

export interface CreateToolInput {
  name: string;
  description?: string;
  scope?: MemoryScope;
  project?: string;
  team?: string;
  workspace?: string;
  kind?: ToolKind;
  transport?: ToolTransport;
  endpoint?: string | null;
  command?: string | null;
  args?: string[];
  scriptFilename?: string | null;
  scriptRuntime?: ToolScriptRuntime | null;
  scriptContent?: string | null;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  enabled?: boolean;
  tags?: string[];
}

function assertCanModifyTool(principal: UserPrincipal, tool: ToolRecord) {
  if (tool.scope === "workspace" && !isWorkspaceAdmin(principal, tool.workspaceId)) {
    throw new AccessError("Workspace tools are managed by workspace admins", 403);
  }
}

export async function createTool(
  db: DbClient,
  principal: UserPrincipal,
  input: CreateToolInput,
): Promise<{ tool: ToolRecord; redactionFindings: string[] }> {
  await requireNotViewer(db, principal, input.workspace);
  const scope: MemoryScope = input.scope ?? "project";
  const workspaceId =
    scope === "workspace"
      ? await requireWorkspaceAdminTarget(db, principal, input.workspace)
      : lockedWorkspaceTag(principal);
  await assertCanCreateTool(db, principal, workspaceId);
  const [resolvedProjectId, resolvedTeamId] = await Promise.all([
    resolveProjectId(db, principal.orgId, input.project),
    resolveTeamId(db, principal.orgId, input.team),
  ]);

  const projectId =
    scope === "project" ? (resolvedProjectId ?? principal.defaultProjectId) : null;
  const teamId =
    scope === "team" ? (resolvedTeamId ?? principal.defaultTeamId) : null;

  const isShared = scope !== "private";
  const findings = new Set<string>();

  let description = (input.description ?? "").trim();
  // MNX-062: free text is redacted in every scope; only header/env values of private
  // tools are kept (encrypted at rest), because they are the secrets the tool needs.
  if (description) {
    const descRedacted = redactSecrets(description);
    description = descRedacted.text;
    for (const f of descRedacted.findings) findings.add(f);
  }

  let endpoint = input.endpoint?.trim() || null;
  if (endpoint) {
    const epRedacted = redactSecrets(endpoint);
    endpoint = epRedacted.text;
    for (const f of epRedacted.findings) findings.add(f);
  }

  const headersResult = redactStringMap(input.headers ?? {}, isShared);
  for (const f of headersResult.findings) findings.add(f);

  const envResult = redactStringMap(input.env ?? {}, isShared);
  for (const f of envResult.findings) findings.add(f);

  const id = newId("tool");
  const slug = slugify(input.name) || id;
  const kind: ToolKind = input.kind ?? "mcp_server";
  const transport: ToolTransport = input.transport ?? "http";

  let scriptContent = input.scriptContent?.trim() ? input.scriptContent : null;
  if (scriptContent) {
    const scriptRedacted = redactSecrets(scriptContent);
    scriptContent = scriptRedacted.text;
    for (const f of scriptRedacted.findings) findings.add(f);
  }
  const scriptFilename = scriptContent
    ? sanitizeScriptFilename(input.scriptFilename) ?? `${slug}.py`
    : null;
  const scriptRuntime: ToolScriptRuntime | null = scriptContent
    ? input.scriptRuntime ?? inferScriptRuntime(scriptFilename)
    : null;

  let command = input.command?.trim() || null;
  let args = (input.args ?? []).map((a) => a.trim()).filter(Boolean);
  if (scriptContent && scriptFilename && scriptRuntime && transport === "stdio" && !command) {
    const defaults = defaultCommandForScript(scriptRuntime, slug, scriptFilename);
    command = defaults.command;
    if (args.length === 0) args = defaults.args;
  }

  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const enabled = input.enabled ?? true;
  const redactionFindings = Array.from(findings);

  const res = await db.query<ToolRow>(
    `INSERT INTO tools (
      id, org_id, team_id, project_id, owner_id, scope,
      name, slug, description, kind, transport,
      endpoint, command, args, script_filename, script_runtime, script_content,
      headers, env, config,
      enabled, tags, redacted, workspace_id
    )
    VALUES (
      $1, $2, $3, $4, $5, $6,
      $7, $8, $9, $10, $11,
      $12, $13, $14, $15, $16, $17,
      $18::jsonb, $19::jsonb, $20::jsonb,
      $21, $22, $23, $24
    )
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
      description,
      kind,
      transport,
      endpoint,
      command,
      args,
      scriptFilename,
      scriptRuntime,
      scriptContent,
      JSON.stringify(encryptStringMap(headersResult.value)),
      JSON.stringify(encryptStringMap(envResult.value)),
      JSON.stringify(input.config ?? {}),
      enabled,
      tags,
      redactionFindings.length > 0,
      workspaceId,
    ],
  );

  return { tool: toToolRecord(res.rows[0]), redactionFindings };
}

export interface UpdateToolInput {
  name?: string;
  description?: string;
  kind?: ToolKind;
  transport?: ToolTransport;
  endpoint?: string | null;
  command?: string | null;
  args?: string[];
  scriptFilename?: string | null;
  scriptRuntime?: ToolScriptRuntime | null;
  scriptContent?: string | null;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  enabled?: boolean;
  tags?: string[];
}

export async function updateTool(
  db: DbClient,
  principal: UserPrincipal,
  id: string,
  input: UpdateToolInput,
): Promise<{ tool: ToolRecord; redactionFindings: string[] } | null> {
  await requireNotViewer(db, principal);
  const existing = await getTool(db, principal, id);
  if (!existing) return null;
  requireNotViewerWorkspaceId(principal, existing.workspaceId);
  assertCanModifyTool(principal, existing);

  const isShared = existing.scope !== "private";
  const findings = new Set<string>();

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextSlug = input.name !== undefined ? slugify(nextName) || existing.slug : existing.slug;

  let nextDescription =
    input.description !== undefined ? input.description.trim() : existing.description;
  if (input.description !== undefined && nextDescription) {
    const r = redactSecrets(nextDescription);
    nextDescription = r.text;
    for (const f of r.findings) findings.add(f);
  }

  let nextEndpoint =
    input.endpoint !== undefined ? input.endpoint?.trim() || null : existing.endpoint;
  if (input.endpoint !== undefined && nextEndpoint) {
    const r = redactSecrets(nextEndpoint);
    nextEndpoint = r.text;
    for (const f of r.findings) findings.add(f);
  }

  let nextHeaders = existing.headers;
  if (input.headers !== undefined) {
    const r = redactStringMap(input.headers, isShared);
    nextHeaders = r.value;
    for (const f of r.findings) findings.add(f);
  }

  let nextEnv = existing.env;
  if (input.env !== undefined) {
    const r = redactStringMap(input.env, isShared);
    nextEnv = r.value;
    for (const f of r.findings) findings.add(f);
  }

  const nextKind = input.kind ?? existing.kind;
  const nextTransport = input.transport ?? existing.transport;

  let nextScriptContent =
    input.scriptContent !== undefined
      ? input.scriptContent?.trim()
        ? input.scriptContent
        : null
      : existing.scriptContent;
  if (input.scriptContent !== undefined && nextScriptContent) {
    const r = redactSecrets(nextScriptContent);
    nextScriptContent = r.text;
    for (const f of r.findings) findings.add(f);
  }
  const nextScriptFilename = nextScriptContent
    ? input.scriptFilename !== undefined
      ? sanitizeScriptFilename(input.scriptFilename) ?? `${nextSlug}.py`
      : existing.scriptFilename ?? `${nextSlug}.py`
    : null;
  const nextScriptRuntime: ToolScriptRuntime | null = nextScriptContent
    ? input.scriptRuntime !== undefined
      ? input.scriptRuntime ?? inferScriptRuntime(nextScriptFilename)
      : existing.scriptRuntime ?? inferScriptRuntime(nextScriptFilename)
    : null;

  let nextCommand =
    input.command !== undefined ? input.command?.trim() || null : existing.command;
  let nextArgs =
    input.args !== undefined ? input.args.map((a) => a.trim()).filter(Boolean) : existing.args;
  if (
    nextScriptContent &&
    nextScriptFilename &&
    nextScriptRuntime &&
    nextTransport === "stdio" &&
    !nextCommand
  ) {
    const defaults = defaultCommandForScript(nextScriptRuntime, nextSlug, nextScriptFilename);
    nextCommand = defaults.command;
    if (nextArgs.length === 0) nextArgs = defaults.args;
  }

  const nextConfig = input.config !== undefined ? input.config : existing.config;
  const nextEnabled = input.enabled !== undefined ? input.enabled : existing.enabled;
  const nextTags =
    input.tags !== undefined ? input.tags.map((t) => t.trim()).filter(Boolean) : existing.tags;

  const redactionFindings = Array.from(findings);
  const nextRedacted = existing.redacted || redactionFindings.length > 0;
  // Changing a tool's script, command, args or endpoint invalidates any prior admin approval (§5b).
  const codeOrHostChanged =
    nextScriptContent !== existing.scriptContent ||
    nextCommand !== existing.command ||
    JSON.stringify(nextArgs) !== JSON.stringify(existing.args) ||
    nextEndpoint !== existing.endpoint;

  const res = await db.query<ToolRow>(
    `UPDATE tools
     SET name = $1,
         slug = $2,
         description = $3,
         kind = $4,
         transport = $5,
         endpoint = $6,
         command = $7,
         args = $8,
         script_filename = $9,
         script_runtime = $10,
         script_content = $11,
         headers = $12::jsonb,
         env = $13::jsonb,
         config = $14::jsonb,
         enabled = $15,
         tags = $16,
         redacted = $17,
         approved_at = CASE WHEN $18::boolean THEN NULL ELSE approved_at END,
         approved_by = CASE WHEN $18::boolean THEN NULL ELSE approved_by END,
         updated_at = NOW()
     WHERE id = $19 AND org_id = $20
     RETURNING *`,
    [
      nextName,
      nextSlug,
      nextDescription,
      nextKind,
      nextTransport,
      nextEndpoint,
      nextCommand,
      nextArgs,
      nextScriptFilename,
      nextScriptRuntime,
      nextScriptContent,
      JSON.stringify(encryptStringMap(nextHeaders)),
      JSON.stringify(encryptStringMap(nextEnv)),
      JSON.stringify(nextConfig),
      nextEnabled,
      nextTags,
      nextRedacted,
      codeOrHostChanged,
      existing.id,
      principal.orgId,
    ],
  );

  return res.rows[0] ? { tool: toToolRecord(res.rows[0]), redactionFindings } : null;
}

export async function deleteTool(
  db: DbClient,
  principal: UserPrincipal,
  id: string,
  audit?: AuditContext,
): Promise<boolean> {
  await requireNotViewer(db, principal);
  const existing = await getTool(db, principal, id);
  if (!existing) return false;
  requireNotViewerWorkspaceId(principal, existing.workspaceId);
  assertCanModifyTool(principal, existing);
  if (
    existing.scope === "private" &&
    existing.ownerId !== principal.userId &&
    principal.role !== "admin"
  ) {
    return false;
  }
  const res = await db.query(`DELETE FROM tools WHERE id = $1 AND org_id = $2`, [
    existing.id,
    principal.orgId,
  ]);
  if (res.rowCount > 0) {
    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: existing.workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "tool.deleted",
      targetType: "tool",
      targetId: existing.id,
      ip: audit?.ip,
      metadata: existing.scope === "private" ? { scope: existing.scope } : { name: existing.name, scope: existing.scope },
    });
    return true;
  }
  return false;
}

/**
 * MNX-062 boot backfill: re-encrypt tool header/env values that were stored as
 * plaintext before encryption at rest. Idempotent; returns how many rows changed.
 */
export async function encryptLegacyToolSecrets(db: DbClient): Promise<number> {
  const res = await db.query<{ id: string; headers: Record<string, string>; env: Record<string, string> }>(
    `SELECT id, headers, env FROM tools WHERE headers <> '{}'::jsonb OR env <> '{}'::jsonb`,
  );
  let changed = 0;
  for (const row of res.rows) {
    const headers = encryptStringMap(row.headers);
    const env = encryptStringMap(row.env);
    if (JSON.stringify(headers) === JSON.stringify(row.headers ?? {}) && JSON.stringify(env) === JSON.stringify(row.env ?? {})) {
      continue;
    }
    await db.query(`UPDATE tools SET headers = $2::jsonb, env = $3::jsonb WHERE id = $1`, [
      row.id,
      JSON.stringify(headers),
      JSON.stringify(env),
    ]);
    changed++;
  }
  return changed;
}
