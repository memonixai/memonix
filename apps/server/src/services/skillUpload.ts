/**
 * Skill upload (MNX-092 part 2): POST /api/skills/upload.
 *
 * Accepts one of
 *   - a single SKILL.md (Agent Skills format: YAML frontmatter with name/description),
 *   - a folder upload: several files whose names carry their relative paths
 *     (SKILL.md at the root, or inside one top-level folder).
 *
 * Zip archives are refused: upload the folder itself instead.
 *
 * SKILL.md is stored verbatim as the skill's content; every other UTF-8 text file
 * becomes a skill file at its path relative to SKILL.md. Binary files are skipped and
 * reported.
 */
import type { MemoryScope, ProjectSummary, SkillRecord, UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { FileExtractError, isZip } from "../lib/fileExtract.js";
import { INPUT_LIMITS } from "../lib/inputLimits.js";
import { normalizeSkillFilePath, upsertSkill } from "./skills.js";

export const SKILL_UPLOAD_LIMITS = {
  /** Max bytes of one file we read (UTF-8 can take up to 4 bytes a character). */
  maxEntryBytes: Math.max(INPUT_LIMITS.skillContent, INPUT_LIMITS.skillFileContent) * 4,
  nameMax: 120,
  descriptionMax: 500,
} as const;

export interface SkillUploadEntry {
  /** Path relative to the upload (folder-relative file name). */
  path: string;
  bytes: Uint8Array;
}

export interface ParsedSkillUpload {
  source: "markdown" | "folder";
  name: string | null;
  description: string | null;
  tags: string[];
  /** SKILL.md, verbatim. */
  content: string;
  files: Array<{ path: string; content: string; mimeType: string }>;
  skipped: Array<{ path: string; reason: string }>;
}

// ── Frontmatter ──────────────────────────────────────────────────────────────

export interface SkillFrontmatter {
  name?: string;
  description?: string;
  tags?: string[];
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const inner = t.slice(1, -1);
    return t.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\") : inner.replace(/''/g, "'");
  }
  return t;
}

function inlineList(v: string): string[] | null {
  const t = v.trim();
  if (!t.startsWith("[") || !t.endsWith("]")) return null;
  return t
    .slice(1, -1)
    .split(",")
    .map((x) => unquote(x))
    .filter(Boolean);
}

/**
 * Reads the YAML frontmatter keys a skill needs (name, description, tags). A small,
 * safe subset of YAML: `key: value`, quoted strings, `>`/`|` block scalars, inline
 * `[a, b]` lists and `- item` lists. Anything else is ignored.
 */
export function parseSkillFrontmatter(markdown: string): { frontmatter: SkillFrontmatter; body: string } {
  const text = markdown.replace(/^﻿/, "");
  const m = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { frontmatter: {}, body: text };
  const lines = m[1].split(/\r?\n/);
  const raw: Record<string, string | string[]> = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].replace(/\s+#.*$/, "");
    if (/^[>|][+-]?\s*$/.test(value)) {
      const folded = value.startsWith(">");
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        block.push(lines[++i].trim());
      }
      raw[key] = folded ? block.join(" ").replace(/\s+/g, " ").trim() : block.join("\n").trim();
    } else if (value.trim() === "") {
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        items.push(unquote(lines[++i].replace(/^\s*-\s+/, "")));
      }
      raw[key] = items;
    } else {
      raw[key] = inlineList(value) ?? unquote(value);
    }
  }
  const str = (v: string | string[] | undefined) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const list = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v : typeof v === "string" && v.trim() ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined;
  return {
    frontmatter: {
      name: str(raw.name),
      description: str(raw.description),
      tags: list(raw.tags),
    },
    body: text.slice(m[0].length),
  };
}

/** First prose paragraph of the body, for skills without a description. */
function firstParagraph(body: string): string | null {
  for (const block of body.split(/\n\s*\n/)) {
    const t = block.trim();
    if (!t || t.startsWith("#") || t.startsWith("```") || t.startsWith("|") || t.startsWith("<")) continue;
    return t.replace(/\s+/g, " ");
  }
  return null;
}

function firstHeading(body: string): string | null {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

// ── Entries ──────────────────────────────────────────────────────────────────

const IGNORED_SEGMENTS = new Set(["__MACOSX", ".git", "node_modules", ".DS_Store", "Thumbs.db", "desktop.ini"]);

function isIgnored(path: string): boolean {
  return path.split("/").some((seg) => IGNORED_SEGMENTS.has(seg) || seg.startsWith("._"));
}

const MIME_BY_EXT: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  py: "text/x-python",
  sh: "text/x-shellscript",
  bash: "text/x-shellscript",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/typescript",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  html: "text/html",
  css: "text/css",
  xml: "application/xml",
  csv: "text/csv",
  sql: "application/sql",
};

function mimeFor(path: string): string {
  const ext = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return MIME_BY_EXT[ext] ?? "text/plain";
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text.replace(/^﻿/, "");
  } catch {
    return null;
  }
}

function cleanPath(raw: string): string {
  return normalizeSkillFilePath(raw).replace(/^\.\//, "");
}

interface ReadEntry extends SkillUploadEntry {
  /** Too large to load; reported as skipped. */
  tooLarge?: boolean;
}

/**
 * Turns uploaded bytes into a skill: SKILL.md content, frontmatter fields and files.
 * `entries` is one SKILL.md or several files of a folder upload. Zip archives are refused.
 */
export async function parseSkillUpload(entries: SkillUploadEntry[]): Promise<ParsedSkillUpload> {
  if (entries.length === 0) throw new FileExtractError('Missing file: send it in a multipart field named "file".', 400);

  let source: ParsedSkillUpload["source"];
  let all: ReadEntry[];
  // A zip file inside a folder upload is skipped like any other binary file.
  if (entries.length === 1 && (isZip(entries[0].bytes) || /\.zip$/i.test(entries[0].path))) {
    throw new FileExtractError("Zip archives aren't accepted. Upload the SKILL.md file or the skill folder itself.", 415);
  }
  if (entries.length === 1) {
    const only = entries[0];
    if (!/\.(md|markdown)$/i.test(only.path)) {
      throw new FileExtractError("Upload a SKILL.md file or the skill folder itself.", 415);
    }
    source = "markdown";
    all = [{ path: "SKILL.md", bytes: only.bytes }];
  } else {
    source = "folder";
    all = entries;
  }

  const files = all
    .map((e) => ({ path: cleanPath(e.path), bytes: e.bytes, tooLarge: e.tooLarge === true || e.bytes.length > SKILL_UPLOAD_LIMITS.maxEntryBytes }))
    .filter((e) => e.path && !e.path.endsWith("/") && !isIgnored(e.path));

  // Strip one shared top-level folder ("my-skill/SKILL.md" → "SKILL.md").
  let folderName: string | null = null;
  const tops = new Set(files.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
  if (tops.size === 1 && !tops.has("")) {
    folderName = [...tops][0];
    for (const f of files) f.path = f.path.slice(folderName.length + 1);
  }

  const skillMd = files.find((f) => f.path.toLowerCase() === "skill.md");
  if (!skillMd) {
    throw new FileExtractError("No SKILL.md found at the root of the skill folder.", 422);
  }
  if (skillMd.tooLarge) throw new FileExtractError("SKILL.md is too large.", 413);
  const content = decodeText(skillMd.bytes);
  if (content === null) throw new FileExtractError("SKILL.md is not valid UTF-8 text.", 415);
  if (content.length > INPUT_LIMITS.skillContent) {
    throw new FileExtractError(`SKILL.md is ${content.length} characters; the limit is ${INPUT_LIMITS.skillContent}.`, 413);
  }
  if (content.trim().length < 10) throw new FileExtractError("SKILL.md is empty or too short.", 422);

  const out: ParsedSkillUpload["files"] = [];
  const skipped: ParsedSkillUpload["skipped"] = [];
  for (const f of files) {
    if (f === skillMd) continue;
    if (f.tooLarge) {
      skipped.push({ path: f.path, reason: "too large" });
      continue;
    }
    const text = decodeText(f.bytes);
    if (text === null) {
      skipped.push({ path: f.path, reason: "binary" });
      continue;
    }
    if (text.length > INPUT_LIMITS.skillFileContent) {
      skipped.push({ path: f.path, reason: "too large" });
      continue;
    }
    if (f.path.length > 200) {
      skipped.push({ path: f.path.slice(0, 200), reason: "path too long" });
      continue;
    }
    out.push({ path: f.path, content: text, mimeType: mimeFor(f.path) });
  }
  if (out.length > INPUT_LIMITS.skillFilesMaxCount) {
    throw new FileExtractError(
      `Skill has ${out.length} text files besides SKILL.md; the limit is ${INPUT_LIMITS.skillFilesMaxCount}.`,
      413,
    );
  }
  out.sort((a, b) => a.path.localeCompare(b.path));

  const { frontmatter, body } = parseSkillFrontmatter(content);
  const fallbackName =
    folderName ??
    (source === "markdown" && !/^skill\.md$/i.test(entries[0].path.split("/").pop() ?? "")
      ? (entries[0].path.split("/").pop() ?? "").replace(/\.(md|markdown)$/i, "")
      : null) ??
    firstHeading(body);
  return {
    source,
    name: frontmatter.name ?? fallbackName ?? null,
    description: frontmatter.description ?? firstParagraph(body),
    tags: frontmatter.tags ?? [],
    content,
    files: out,
    skipped,
  };
}

// ── Upload ───────────────────────────────────────────────────────────────────

export interface UploadSkillInput {
  entries: SkillUploadEntry[];
  /** Overrides the frontmatter name. */
  name?: string;
  /** Overrides the frontmatter description. */
  description?: string;
  scope?: MemoryScope;
  project?: string;
  team?: string;
  workspace?: string;
  repoUrl?: string;
  tags?: string[];
  harnessTags?: string[];
  changelog?: string;
  /** MNX-093: skip unchanged skills (no new version) and drop files missing from the upload. */
  sync?: boolean;
}

export interface UploadSkillResult {
  skill: SkillRecord;
  autoCreatedProjects: ProjectSummary[];
  created: boolean;
  /** True when `sync` found nothing to change. */
  unchanged: boolean;
  files: Array<{ path: string; mimeType: string }>;
  skipped: Array<{ path: string; reason: string }>;
  source: ParsedSkillUpload["source"];
}

export async function uploadSkill(
  db: DbClient,
  principal: UserPrincipal,
  input: UploadSkillInput,
): Promise<UploadSkillResult> {
  const parsed = await parseSkillUpload(input.entries);
  const name = (input.name ?? parsed.name ?? "").trim();
  if (name.length < 2) {
    throw new FileExtractError("The skill has no name: add `name:` to the SKILL.md frontmatter or send a name field.", 422);
  }
  if (name.length > SKILL_UPLOAD_LIMITS.nameMax) {
    throw new FileExtractError(`Skill name is longer than ${SKILL_UPLOAD_LIMITS.nameMax} characters.`, 422);
  }
  let description = (input.description ?? parsed.description ?? "").trim();
  if (description.length < 4) {
    throw new FileExtractError(
      "The skill has no description: add `description:` to the SKILL.md frontmatter or send a description field.",
      422,
    );
  }
  if (description.length > SKILL_UPLOAD_LIMITS.descriptionMax) {
    description = `${description.slice(0, SKILL_UPLOAD_LIMITS.descriptionMax - 1).trimEnd()}…`;
  }
  const tags = [...new Set([...(input.tags ?? []), ...parsed.tags].map((t) => t.trim()).filter(Boolean))]
    .map((t) => t.slice(0, INPUT_LIMITS.tag))
    .slice(0, INPUT_LIMITS.maxTags);

  const { skill, autoCreatedProjects, unchanged } = await upsertSkill(db, principal, {
    name,
    description,
    content: parsed.content,
    scope: input.scope,
    project: input.project,
    team: input.team,
    workspace: input.workspace,
    repoUrl: input.repoUrl,
    harnessTags: input.harnessTags,
    tags,
    changelog: input.changelog ?? `Uploaded ${parsed.source === "markdown" ? "SKILL.md" : parsed.source}`,
    files: parsed.files,
  }, { sync: input.sync });
  return {
    skill,
    autoCreatedProjects,
    created: skill.version === 1 && !unchanged,
    unchanged: unchanged === true,
    files: parsed.files.map((f) => ({ path: f.path, mimeType: f.mimeType })),
    skipped: parsed.skipped,
    source: parsed.source,
  };
}
