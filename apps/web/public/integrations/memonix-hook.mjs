#!/usr/bin/env node
// Optional Memonix transcript hook for Claude Code. Zero dependencies (Node 18+).
// Every harness already gets session start-up and logging through the MCP server itself
// (start_session + log_conversation, driven by the server's instructions). This hook adds
// guaranteed verbatim transcripts for Claude Code, without relying on the model.
// Served by Memonix at /integrations/memonix-hook.mjs (the old /integrations/mymem-hook.mjs
// URL redirects here).
//
//   node memonix-hook.mjs start   SessionStart: inject skills, memories and recent sessions as context
//   node memonix-hook.mjs prompt  UserPromptSubmit: inject the skills, memories, docs and tools that
//                                 match the prompt (POST /api/context/lookup; capped, skipped for
//                                 trivial prompts, each item named once per session)
//   node memonix-hook.mjs sync    Stop / SessionEnd: upsert this session's transcript via log_conversation
//
// It does nothing unless a "memonix" MCP server (or a legacy "mymem" one) is configured for the
// current project (.mcp.json up the tree, or ~/.claude.json), or MEMONIX_URL / MEMONIX_API_KEY
// are set. Override the server name with MEMONIX_SERVER_NAME. The older MYMEM_URL, MYMEM_TOKEN
// and MYMEM_SERVER_NAME variables still work. Errors never block the session.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const MODE = process.argv[2];
const env = (name) => process.env[`MEMONIX_${name}`] || process.env[`MYMEM_${name}`] || "";
const NAME_OVERRIDE = env("SERVER_NAME");
// "mymem" is the server name used before the Memonix rename; old installs still use it.
const SERVER_NAMES = NAME_OVERRIDE ? [NAME_OVERRIDE] : ["memonix", "mymem"];
let SERVER_NAME = SERVER_NAMES[0];
const MAX_TRANSCRIPT_CHARS = 400_000;
// The prompt lookup must never hold up the prompt: give up after this long and send nothing.
const PROMPT_TIMEOUT_MS = Number(env("PROMPT_TIMEOUT_MS")) || 1500;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function expandEnv(value) {
  return String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, def) =>
    process.env[name] ?? def ?? "",
  );
}

function findServerConfig(cwd) {
  const envUrl = env("URL");
  if (envUrl) {
    const token = process.env.MEMONIX_API_KEY || process.env.MEMONIX_TOKEN || process.env.MYMEM_TOKEN;
    return { url: envUrl, headers: token ? { Authorization: `Bearer ${token}` } : {} };
  }
  for (const name of SERVER_NAMES) {
    const cfg = findNamedServerConfig(cwd, name);
    if (cfg) {
      SERVER_NAME = name;
      return cfg;
    }
  }
  return null;
}

function findNamedServerConfig(cwd, name) {
  // Project-level .mcp.json, nearest first.
  for (let dir = cwd; ; dir = dirname(dir)) {
    const cfg = readJson(join(dir, ".mcp.json"))?.mcpServers?.[name];
    if (cfg?.url) return cfg;
    if (dirname(dir) === dir) break;
  }
  // User / local scope in ~/.claude.json.
  const claude = readJson(join(homedir(), ".claude.json"));
  const local = claude?.projects?.[cwd]?.mcpServers?.[name];
  if (local?.url) return local;
  const user = claude?.mcpServers?.[name];
  if (user?.url) return user;
  return null;
}

async function callTool(server, name, args, timeoutMs) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-06-18",
  };
  for (const [k, v] of Object.entries(server.headers || {})) headers[k] = expandEnv(v);
  const res = await fetch(expandEnv(server.url), {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  let body = await res.text();
  if (body.startsWith("event:") || body.startsWith("data:")) {
    body = body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5))
      .join("");
  }
  const msg = JSON.parse(body);
  if (msg.error) throw new Error(`${name}: ${msg.error.message}`);
  const text = msg.result?.content?.find((c) => c.type === "text")?.text ?? "";
  if (msg.result?.isError) throw new Error(`${name}: ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function git(cwd, ...args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function repoUrl(cwd) {
  const remote = git(cwd, "remote", "get-url", "origin");
  const m = remote.match(/github\.com[:/](.+?)(?:\.git)?$/);
  return m ? `https://github.com/${m[1]}` : undefined;
}

// ── SessionStart ────────────────────────────────────────────────────────────
async function start(input, server) {
  const cwd = input.cwd || process.cwd();
  const lines = [
    `Memonix (MCP server "${SERVER_NAME}") is connected for ${basename(cwd)}.`,
    `start_session has already been called for you: this session's id is "${input.session_id}". Don't call start_session again.`,
    `The transcript is uploaded automatically; when you call log_conversation, use that session_id and send just the title and summary.`,
    `Before non-trivial work: search_skills/get_skill for runbooks, search_memory for decisions and gotchas, search_conversations for past sessions, search_docs for specs.`,
  ];

  let ctx;
  try {
    ctx = await callTool(
      server,
      "start_session",
      { harness: "claude-code", session_id: input.session_id, repo_url: repoUrl(cwd) },
      6000,
    );
  } catch (err) {
    lines.push("", `(Memonix could not be reached at session start: ${err?.message ?? err})`);
  }

  if (ctx?.skills?.length) {
    lines.push("", "Available skills (load with get_skill before following one):");
    for (const s of ctx.skills) lines.push(`- ${s.slug} [${s.scope}]: ${s.description}`);
  }
  if (ctx?.memories?.length) {
    lines.push("", "Recent memories:");
    for (const m of ctx.memories) {
      lines.push(`- (${m.kind}, ${m.scope}) ${String(m.content).replace(/\s+/g, " ").slice(0, 240)}`);
    }
  }
  if (ctx?.recent_sessions?.length) {
    lines.push("", "Recent sessions (get_conversation for the transcript):");
    for (const s of ctx.recent_sessions) {
      lines.push(`- ${s.session_id} (${s.harness}, ${String(s.updatedAt).slice(0, 10)}): ${s.title}`);
    }
  }

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") },
    }),
  );
}

// ── UserPromptSubmit ────────────────────────────────────────────────────────
// REST base of the server: the MCP URL without its trailing /mcp (https://host/mcp → https://host).
function apiBase(server) {
  const url = new URL(expandEnv(server.url));
  url.pathname = url.pathname.replace(/\/mcp\/?$/, "") || "/";
  url.search = "";
  return url.toString().replace(/\/$/, "");
}

function isTrivialPrompt(prompt) {
  const text = String(prompt || "").trim();
  if (!text || text.startsWith("/")) return true;
  return (text.match(/[\p{L}\p{N}]{3,}/gu) || []).length < 2;
}

function promptCachePath(sessionId) {
  const id = createHash("sha256").update(String(sessionId || "none")).digest("hex").slice(0, 16);
  return join(tmpdir(), `memonix-prompt-${id}.json`);
}

async function prompt(input, server) {
  if (isTrivialPrompt(input.prompt)) return;
  const cachePath = promptCachePath(input.session_id);
  const cache = readJson(cachePath) || { seen: [], last: "" };
  const hash = createHash("sha256").update(String(input.prompt)).digest("hex");
  if (cache.last === hash) return; // the same prompt again: its context is already in the session
  cache.last = hash;

  const headers = { "Content-Type": "application/json" };
  for (const [k, v] of Object.entries(server.headers || {})) headers[k] = expandEnv(v);
  const res = await fetch(`${apiBase(server)}/api/context/lookup`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: String(input.prompt).slice(0, 20_000), exclude: cache.seen.slice(-500) }),
    signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`context lookup: HTTP ${res.status}`);
  const out = await res.json();
  for (const item of out.items || []) if (!cache.seen.includes(item.key)) cache.seen.push(item.key);
  try {
    writeFileSync(cachePath, JSON.stringify(cache));
  } catch {}
  if (!out.context) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: out.context },
    }),
  );
}

// ── Stop / SessionEnd ───────────────────────────────────────────────────────
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block.type === "text" && block.text) parts.push(block.text);
    else if (block.type === "tool_use") {
      const arg = block.input?.command ?? block.input?.file_path ?? block.input?.query ?? block.input?.description;
      parts.push(`[tool: ${block.name}${arg ? ` ${String(arg).slice(0, 200)}` : ""}]`);
    }
  }
  return parts.join("\n");
}

function isSystemNoise(text) {
  return /^\s*<(command-|local-command|system-reminder)/.test(text);
}

async function sync(input, server) {
  const path = input.transcript_path;
  if (!path || !existsSync(path)) return;

  const turns = [];
  let summary = "";
  let firstPrompt = "";
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === "summary" && entry.summary) summary = entry.summary;
    if (entry.isSidechain || entry.isMeta) continue;
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const role = entry.message?.role;
    const text = textOf(entry.message?.content).trim();
    if (!text || isSystemNoise(text)) continue;
    if (role === "user" && !firstPrompt) firstPrompt = text;
    turns.push(`## ${role === "user" ? "User" : "Assistant"}\n${text}`);
  }
  if (!firstPrompt) return; // nothing worth logging

  let transcript = turns.join("\n\n");
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = `[…earlier turns truncated…]\n\n${transcript.slice(-MAX_TRANSCRIPT_CHARS)}`;
  }
  const cwd = input.cwd || process.cwd();
  const title = `${basename(cwd)}: ${firstPrompt.replace(/\s+/g, " ").slice(0, 100)}`;

  await callTool(
    server,
    "log_conversation",
    {
      session_id: input.session_id,
      harness: "claude-code",
      title,
      summary: summary || firstPrompt.slice(0, 500),
      transcript,
      repo_url: repoUrl(cwd),
    },
    15000,
  );
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const input = raw.trim() ? JSON.parse(raw) : {};
  const server = findServerConfig(input.cwd || process.cwd());
  if (!server) return;
  if (MODE === "start") await start(input, server);
  else if (MODE === "prompt") await prompt(input, server);
  else if (MODE === "sync") await sync(input, server);
}

main().catch((err) => {
  process.stderr.write(`memonix-hook: ${err?.message ?? err}\n`);
  process.exit(0); // never block the session
});
