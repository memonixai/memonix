// File discovery for `memonix push`: walks a folder, honouring .gitignore.
// Inside a git work tree, git itself decides (git ls-files --exclude-standard);
// elsewhere a small .gitignore matcher covers the common patterns.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";

/** Never pushed, whatever .gitignore says. */
const ALWAYS_SKIP = new Set([".git", "node_modules", ".DS_Store", "Thumbs.db", "desktop.ini", "__MACOSX"]);

const toPosix = (p) => p.split(sep).join("/");

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The git work tree holding `dir`, or null. */
export function gitRoot(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Every pushable file under `dir`, as posix paths relative to `dir`, sorted.
 * @param {string} dir
 * @param {{ useGit?: boolean }} [options]
 */
export function listFiles(dir, options = {}) {
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Not a folder: ${dir}`);
  }
  let files = null;
  if (options.useGit !== false && gitRoot(root)) {
    try {
      const out = execFileSync("git", ["-C", root, "ls-files", "-co", "--exclude-standard", "-z", "--", "."], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      });
      files = out.split("\0").filter(Boolean);
    } catch {
      files = null;
    }
  }
  if (files === null) files = walk(root);
  return [...new Set(files)]
    .filter((rel) => !rel.split("/").some((seg) => ALWAYS_SKIP.has(seg)))
    .filter((rel) => {
      // git ls-files lists tracked files that were deleted, and submodules: keep regular files.
      try {
        return statSync(join(root, rel)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

// ── Fallback walker with a .gitignore matcher ────────────────────────────────

function walk(root) {
  const out = [];
  /** @type {Array<{ base: string, rules: ReturnType<typeof parseGitignore> }>} */
  const visit = (absDir, relDir, inherited) => {
    let rules = inherited;
    const gi = join(absDir, ".gitignore");
    if (existsSync(gi)) rules = [...inherited, { base: relDir, rules: parseGitignore(readFileSync(gi, "utf8")) }];
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (ALWAYS_SKIP.has(entry.name)) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      if (isIgnored(rel, isDir, rules)) continue;
      if (isDir) visit(join(absDir, entry.name), rel, rules);
      else if (entry.isFile()) out.push(rel);
    }
  };
  visit(root, "", []);
  return out;
}

/** Parses .gitignore text into ordered rules. */
export function parseGitignore(text) {
  const rules = [];
  for (let line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    line = line.replace(/(?<!\\)\s+$/, "");
    if (!line) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    rules.push({ negate, dirOnly, anchored, re: globToRegExp(line) });
  }
  return rules;
}

function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // "**/" matches any number of folders; a trailing "**" matches everything inside.
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (ch === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end === -1) re += "\\[";
      else {
        re += `[${glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else if (ch === "\\" && i + 1 < glob.length) {
      re += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/** Whether `rel` (posix, relative to the push root) is ignored by the stacked rules. */
export function isIgnored(rel, isDir, stack) {
  let ignored = false;
  for (const { base, rules } of stack) {
    if (base && !rel.startsWith(`${base}/`)) continue;
    const local = base ? rel.slice(base.length + 1) : rel;
    const name = posix.basename(local);
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      const hit = rule.anchored ? rule.re.test(local) : rule.re.test(name);
      if (hit) ignored = !rule.negate;
    }
  }
  return ignored;
}

// ── Skills ───────────────────────────────────────────────────────────────────

/**
 * Groups files into skills: every folder holding a SKILL.md is one skill, with every
 * file under it. A SKILL.md inside another skill's folder belongs to the outer skill.
 * @returns {Array<{ dir: string, name: string, files: string[] }>} dir and files relative to root
 */
export function findSkills(root, files) {
  const skillDirs = files
    .filter((f) => posix.basename(f).toLowerCase() === "skill.md")
    .map((f) => posix.dirname(f))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const chosen = [];
  for (const d of skillDirs) {
    if (chosen.some((c) => c === "." || d === c || d.startsWith(`${c}/`))) continue;
    chosen.push(d);
  }
  return chosen
    .map((d) => {
      const prefix = d === "." ? "" : `${d}/`;
      return {
        dir: d,
        name: d === "." ? basename(resolve(root)) : posix.basename(d),
        files: files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)),
      };
    })
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

const depth = (d) => (d === "." ? 0 : d.split("/").length);

/** name/description from SKILL.md YAML frontmatter (the simple cases the server reads too). */
export function readFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (!kv || !kv[2] || /^[>|]/.test(kv[2])) continue;
    let v = kv[2].replace(/\s+#.*$/, "").trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

/** Same rule as the server's skill slug. */
export function slugify(input) {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** UTF-8 text, or null for binary content. */
export function decodeText(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Path of `abs` for a document's source URI: relative to the git root, else the cwd. */
export function docPathFor(abs) {
  const base = gitRoot(dirname(abs)) ?? process.cwd();
  let rel = toPosix(relative(base, abs));
  if (rel.startsWith("..")) rel = toPosix(relative(dirname(dirname(abs)), abs));
  return rel;
}
