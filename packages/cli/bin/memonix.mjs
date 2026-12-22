#!/usr/bin/env node
// memonix: push folders of skills and docs to Memonix, and pull skills back (MNX-093).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  decodeText,
  docPathFor,
  findSkills,
  listFiles,
  readFrontmatter,
  sha256,
  slugify,
} from "../lib/files.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const DEFAULT_URL = "https://memonix.dev";
const DOC_EXTENSIONS = ["md", "markdown", "pdf"];
const SUPPORTED_DOC_EXTENSIONS = new Set(["md", "markdown", "mdx", "txt", "pdf", "html", "htm", "epub", "docx"]);

const HELP = `memonix ${VERSION}: sync skills and docs with Memonix

Usage
  memonix push skills <dir> [options]   Upload every folder holding a SKILL.md
  memonix push docs <dir> [options]     Upload .md/.pdf files (see --ext) as RAG docs
  memonix pull skills <dir> [options]   Write skills to <dir>/<slug>/SKILL.md (+ files)
  memonix whoami                        Check the token and show your projects

Options
  --token <mnx_…>        API token (or MEMONIX_TOKEN). Create one in Settings → API tokens.
  --url <url>            Server (or MEMONIX_URL). Default ${DEFAULT_URL}
  --project <slug>       Project to file into / pull from
  --scope <scope>        private | project | team | workspace (push default: server's)
  --team <slug>          Team, for team scope
  --workspace <slug>     Workspace, for workspace scope
  --tier <tier>          Docs tier (e.g. reference, runbook, spec)
  --ext <list>           Docs extensions, comma-separated. Default ${DOC_EXTENSIONS.join(",")}
  --prefix <uri>         Docs source URI prefix. Default memonix-push://<project>/
  --prune                push docs: delete pushed docs whose file is gone
  --query <text>         pull skills: only skills matching this text
  --dry-run              Show what would change; change nothing
  --no-git               Don't ask git which files are ignored (use the .gitignore matcher)
  -h, --help             This help
  -v, --version          Version

Re-running push changes nothing when nothing changed: skills are compared on the
server (no new version), docs by path and file hash.`;

// ── Args ─────────────────────────────────────────────────────────────────────

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      token: { type: "string" },
      url: { type: "string" },
      project: { type: "string" },
      scope: { type: "string" },
      team: { type: "string" },
      workspace: { type: "string" },
      tier: { type: "string" },
      ext: { type: "string" },
      prefix: { type: "string" },
      prune: { type: "boolean" },
      query: { type: "string" },
      "dry-run": { type: "boolean" },
      "no-git": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  return { opts: values, args: positionals };
}

class UsageError extends Error {}

// ── API ──────────────────────────────────────────────────────────────────────

function client(opts) {
  const token = opts.token ?? process.env.MEMONIX_TOKEN;
  if (!token) throw new UsageError("No API token: pass --token or set MEMONIX_TOKEN (Settings → API tokens).");
  const base = (opts.url ?? process.env.MEMONIX_URL ?? DEFAULT_URL).replace(/\/+$/, "");
  return async function api(method, path, body) {
    const headers = { Authorization: `Bearer ${token}`, "User-Agent": `memonix-cli/${VERSION}` };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(`${base}/api${path}`, { method, headers, body: payload });
    } catch (err) {
      throw new Error(`Can't reach ${base}: ${err.cause?.message ?? err.message}`);
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      if (res.status === 404 && method === "GET" && path.startsWith("/skills/")) return null;
      const detail = json?.error ?? text.slice(0, 200) ?? res.statusText;
      const msg = typeof detail === "string" ? detail : JSON.stringify(detail);
      const hint = res.status === 401 ? " (check the token)" : "";
      const err = new Error(`${method} ${path}: ${res.status} ${msg}${hint}`);
      err.status = res.status;
      throw err;
    }
    return json;
  };
}

const qs = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

function targetFields(opts, form) {
  for (const key of ["project", "scope", "team", "workspace"]) {
    if (opts[key]) form.append(key, opts[key]);
  }
}

// ── Output ───────────────────────────────────────────────────────────────────

function makeReport(dryRun) {
  const counts = {};
  let errors = 0;
  return {
    line(action, what, extra = "") {
      counts[action] = (counts[action] ?? 0) + 1;
      const label = dryRun && action !== "unchanged" ? `would ${action}` : action;
      console.log(`${label.padEnd(16)} ${what}${extra ? `  ${extra}` : ""}`);
    },
    error(what, err) {
      errors++;
      console.error(`${"error".padEnd(16)} ${what}  ${err.message}`);
    },
    done() {
      const parts = Object.entries(counts).map(([k, n]) => `${n} ${k}`);
      if (errors) parts.push(`${errors} failed`);
      console.log(`\n${dryRun ? "Dry run: " : ""}${parts.join(", ") || "nothing to do"}`);
      return errors ? 1 : 0;
    },
  };
}

// ── push skills ──────────────────────────────────────────────────────────────

async function pushSkills(dir, opts) {
  const api = client(opts);
  const root = resolve(dir);
  const skills = findSkills(root, listFiles(root, { useGit: !opts["no-git"] }));
  if (skills.length === 0) {
    console.log(`No SKILL.md found under ${dir}.`);
    return 0;
  }
  const dry = Boolean(opts["dry-run"]);
  const report = makeReport(dry);
  for (const skill of skills) {
    const abs = (f) => join(root, skill.dir, f);
    const label = skill.dir === "." ? skill.name : skill.dir;
    try {
      if (dry) {
        const skillMdPath = skill.files.find((f) => f.toLowerCase() === "skill.md");
        const content = readFileSync(abs(skillMdPath), "utf8");
        const slug = slugify(readFrontmatter(content).name ?? skill.name);
        const remote = await api("GET", `/skills/${encodeURIComponent(slug)}`);
        if (!remote) {
          report.line("create", label, `→ ${slug}`);
          continue;
        }
        const localFiles = new Map();
        for (const f of skill.files) {
          if (f === skillMdPath) continue;
          const text = decodeText(readFileSync(abs(f)));
          if (text !== null) localFiles.set(f, text);
        }
        const same =
          remote.skill.content === content &&
          (!opts.scope || remote.skill.scope === opts.scope) &&
          remote.files.length === localFiles.size &&
          remote.files.every((rf) => localFiles.get(rf.path) === rf.content);
        report.line(same ? "unchanged" : "update", label, `→ ${slug} v${remote.skill.version}`);
        continue;
      }
      const form = new FormData();
      for (const f of skill.files) {
        form.append("file", new Blob([readFileSync(abs(f))]), basename(f));
        form.append("paths", `${skill.name}/${f}`);
      }
      targetFields(opts, form);
      form.append("sync", "true");
      const res = await api("POST", "/skills/upload", form);
      const action = res.unchanged ? "unchanged" : res.created ? "create" : "update";
      const skipped = res.skipped?.length ? `, skipped ${res.skipped.map((s) => `${s.path} (${s.reason})`).join(", ")}` : "";
      report.line(action, label, `→ ${res.skill.slug} v${res.skill.version}${skipped}`);
    } catch (err) {
      report.error(label, err);
    }
  }
  return report.done();
}

// ── push docs ────────────────────────────────────────────────────────────────

async function pushDocs(dir, opts) {
  const api = client(opts);
  const root = resolve(dir);
  const exts = (opts.ext ? opts.ext.split(",") : DOC_EXTENSIONS).map((e) => e.trim().replace(/^\./, "").toLowerCase()).filter(Boolean);
  const bad = exts.filter((e) => !SUPPORTED_DOC_EXTENSIONS.has(e));
  if (bad.length) throw new UsageError(`Unsupported --ext ${bad.join(", ")}. Supported: ${[...SUPPORTED_DOC_EXTENSIONS].join(", ")}`);

  const files = listFiles(root, { useGit: !opts["no-git"] }).filter((f) => exts.includes(f.split(".").pop().toLowerCase()));
  const target = opts.project ?? opts.workspace ?? opts.team ?? opts.scope ?? "default";
  const prefix = opts.prefix ?? `memonix-push://${target}/`;
  const dirPath = docPathFor(root);
  const dirPrefix = `${prefix}${dirPath && dirPath !== "." ? `${dirPath}/` : ""}`;

  // What is already there, by path: source URI (parts folded together) → hash and ids.
  const listed = await api("GET", `/docs${qs({ source: dirPrefix })}`);
  const remote = new Map();
  for (const doc of listed?.documents ?? []) {
    if (!doc.sourceUri) continue;
    const uri = doc.sourceUri.replace(/#part-\d+$/, "");
    const entry = remote.get(uri) ?? { sha: doc.metadata?.fileSha256 ?? null, ids: [], tier: doc.tier };
    entry.ids.push(doc.id);
    if (entry.sha !== (doc.metadata?.fileSha256 ?? null)) entry.sha = null;
    remote.set(uri, entry);
  }

  const dry = Boolean(opts["dry-run"]);
  const report = makeReport(dry);
  const seen = new Set();
  const jobs = files.map((f) => async () => {
    const abs = join(root, f);
    const uri = `${dirPrefix}${f}`;
    seen.add(uri);
    try {
      const bytes = readFileSync(abs);
      const have = remote.get(uri);
      const tierSame = !opts.tier || !have || have.tier === opts.tier;
      if (have && have.sha === sha256(bytes) && tierSame) {
        report.line("unchanged", f);
        return;
      }
      if (dry) {
        report.line(have ? "update" : "create", f);
        return;
      }
      const form = new FormData();
      form.append("file", new Blob([bytes]), basename(f));
      form.append("sourceUri", uri);
      if (opts.tier) form.append("tier", opts.tier);
      targetFields(opts, form);
      const res = await api("POST", "/docs/upload", form);
      const parts = res.documents?.length > 1 ? ` (${res.documents.length} parts)` : "";
      report.line(res.deduplicated ? "unchanged" : have ? "update" : "create", f, parts);
    } catch (err) {
      report.error(f, err);
    }
  });
  await runPool(jobs, 3);

  if (opts.prune) {
    for (const [uri, entry] of remote) {
      if (seen.has(uri)) continue;
      const rel = uri.slice(dirPrefix.length);
      if (dry) {
        report.line("delete", rel);
        continue;
      }
      try {
        for (const id of entry.ids) await api("DELETE", `/docs/${encodeURIComponent(id)}`);
        report.line("delete", rel);
      } catch (err) {
        report.error(rel, err);
      }
    }
  }
  return report.done();
}

async function runPool(jobs, size) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) await jobs[next++]();
  };
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, worker));
}

// ── pull skills ──────────────────────────────────────────────────────────────

async function pullSkills(dir, opts) {
  const api = client(opts);
  const root = resolve(dir);
  const { skills } = await api(
    "GET",
    `/skills${qs({ project: opts.project, scope: opts.scope, team: opts.team, workspace: opts.workspace, q: opts.query, limit: 500 })}`,
  );
  const dry = Boolean(opts["dry-run"]);
  const report = makeReport(dry);
  if (!skills?.length) {
    console.log("No skills matched.");
    return 0;
  }
  for (const summary of skills) {
    try {
      const full = await api("GET", `/skills/${encodeURIComponent(summary.slug)}`);
      if (!full) throw new Error("not found");
      const skillDir = join(root, summary.slug);
      const outputs = [["SKILL.md", full.skill.content], ...full.files.map((f) => [f.path, f.content])];
      let changed = 0;
      const isNew = !existsSync(skillDir);
      for (const [rel, content] of outputs) {
        const target = resolve(skillDir, rel);
        if (!target.startsWith(skillDir + sep)) throw new Error(`unsafe file path ${rel}`);
        if (existsSync(target) && readFileSync(target, "utf8") === content) continue;
        changed++;
        if (!dry) {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, content);
        }
      }
      report.line(changed === 0 ? "unchanged" : isNew ? "create" : "update", `${summary.slug}/`, `v${full.skill.version}, ${outputs.length} file(s)`);
    } catch (err) {
      report.error(summary.slug, err);
    }
  }
  return report.done();
}

// ── whoami ───────────────────────────────────────────────────────────────────

async function whoami(opts) {
  const api = client(opts);
  const me = await api("GET", "/me");
  const org = me.organization?.name ?? me.principal?.orgId;
  console.log(`Signed in to ${opts.url ?? process.env.MEMONIX_URL ?? DEFAULT_URL}`);
  if (org) console.log(`Organization: ${org}`);
  const projects = (me.projects ?? []).map((p) => p.slug).filter(Boolean);
  if (projects.length) console.log(`Projects: ${projects.join(", ")}`);
  return 0;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main(argv) {
  const { opts, args } = parse(argv);
  if (opts.version) {
    console.log(VERSION);
    return 0;
  }
  if (opts.help || args.length === 0) {
    console.log(HELP);
    return 0;
  }
  const [cmd, what, dir] = args;
  if (cmd === "whoami") return whoami(opts);
  if ((cmd === "push" || cmd === "pull") && !dir) throw new UsageError(`Usage: memonix ${cmd} ${what ?? "skills|docs"} <dir>`);
  if (cmd === "push" && what === "skills") return pushSkills(dir, opts);
  if (cmd === "push" && what === "docs") return pushDocs(dir, opts);
  if (cmd === "pull" && what === "skills") return pullSkills(dir, opts);
  throw new UsageError(`Unknown command: ${args.join(" ")}. Run memonix --help.`);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`memonix: ${err.message}`);
    process.exit(err instanceof UsageError || err.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? 2 : 1);
  },
);
