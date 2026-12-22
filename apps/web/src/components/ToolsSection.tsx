import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MemoryScope,
  ToolKind,
  ToolRecord,
  ToolScriptRuntime,
  ToolTransport,
} from "@memonix/shared";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  Pencil,
  Plug,
  Plus,
  Power,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../lib/api";

type UiToolTransport = ToolTransport | "script";

export interface ToolsSectionProps {
  scopeFilter?: MemoryScope;
  projectId?: string;
  teamId?: string;
  scopeLabel?: string;
  embedded?: boolean;
}

const MCP_TRANSPORTS: Array<{ value: UiToolTransport; label: string }> = [
  { value: "http", label: "Streamable HTTP" },
  { value: "sse", label: "SSE" },
  { value: "stdio", label: "Local Command (stdio)" },
  { value: "script", label: "Uploaded Script (Python / Node MCP)" },
];

const INTEGRATION_TRANSPORTS: Array<{ value: UiToolTransport; label: string }> = [
  { value: "http", label: "HTTP API" },
  { value: "webhook", label: "Webhook" },
  { value: "custom", label: "Custom" },
];

const SCRIPT_RUNTIMES: Array<{ value: ToolScriptRuntime; label: string }> = [
  { value: "uv", label: "uv run (Python + inline deps)" },
  { value: "python", label: "python3" },
  { value: "node", label: "node (JS / ESM)" },
  { value: "tsx", label: "npx tsx (TypeScript)" },
  { value: "bash", label: "bash" },
];

const JENKINS_PYTHON_MCP_TEMPLATE = `# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp>=1.2.0", "httpx>=0.27.0"]
# ///
"""Minimal Jenkins MCP server (stdio). Run via: uv run jenkins_mcp.py"""
import os
import httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("jenkins")

def _client() -> httpx.Client:
    base_url = os.environ["JENKINS_URL"].rstrip("/")
    auth = (os.environ["JENKINS_USER"], os.environ["JENKINS_API_TOKEN"])
    return httpx.Client(base_url=base_url, auth=auth, timeout=20.0)

@mcp.tool()
def list_jobs() -> list[dict]:
    """List Jenkins jobs and their current status."""
    with _client() as client:
        res = client.get("/api/json", params={"tree": "jobs[name,url,color]"})
        res.raise_for_status()
        return res.json().get("jobs", [])

@mcp.tool()
def get_last_build(job_name: str) -> dict:
    """Get the latest build result and URL for a Jenkins job."""
    with _client() as client:
        res = client.get(f"/job/{job_name}/lastBuild/api/json")
        res.raise_for_status()
        data = res.json()
        return {
            "number": data.get("number"),
            "result": data.get("result"),
            "building": data.get("building"),
            "url": data.get("url"),
        }

@mcp.tool()
def trigger_build(job_name: str) -> str:
    """Trigger a new build for a Jenkins job."""
    with _client() as client:
        res = client.post(f"/job/{job_name}/build")
        res.raise_for_status()
        return f"Triggered build for {job_name} (HTTP {res.status_code})"

if __name__ == "__main__":
    mcp.run()
`;

function slugifyName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function inferRuntimeFromFilename(filename: string): ToolScriptRuntime {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".py")) return "uv";
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return "tsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "node";
  if (lower.endsWith(".sh") || lower.endsWith(".bash")) return "bash";
  return "uv";
}

function defaultScriptLaunch(
  runtime: ToolScriptRuntime,
  slug: string,
  filename: string,
): { command: string; args: string } {
  const safeSlug = slug || "tool";
  const safeFile = filename || "server.py";
  const localPath = `~/.memonix/tools/${safeSlug}/${safeFile}`;
  switch (runtime) {
    case "uv":
      return { command: "uv", args: `run ${localPath}` };
    case "python":
      return { command: "python3", args: localPath };
    case "node":
      return { command: "node", args: localPath };
    case "tsx":
      return { command: "npx", args: `-y tsx ${localPath}` };
    case "bash":
      return { command: "bash", args: localPath };
  }
}

function buildScriptInstallCommand(tool: ToolRecord): string {
  const filename = tool.scriptFilename || `${tool.slug}.py`;
  const origin = typeof window !== "undefined" ? window.location.origin : "https://app.memonix.ai";
  const dir = `~/.memonix/tools/${tool.slug}`;
  return `mkdir -p ${dir} && curl -fsSL -H "Authorization: Bearer $MEMONIX_API_KEY" "${origin}/api/tools/${tool.id}/script" -o ${dir}/${filename}`;
}

function triggerScriptDownload(tool: ToolRecord) {
  if (!tool.scriptContent) return;
  const filename = tool.scriptFilename || `${tool.slug}.py`;
  const blob = new Blob([tool.scriptContent], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function parseKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

function formatKeyValueLines(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function splitArgs(raw: string): string[] {
  const matches = raw.match(/(?:[^\s"]+|"[^"]*")+/g);
  if (!matches) return [];
  return matches.map((token) => token.replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

function buildMcpServerEntry(tool: ToolRecord): Record<string, unknown> {
  if (tool.transport === "stdio") {
    const entry: Record<string, unknown> = {
      command: tool.command ?? "",
      args: tool.args,
    };
    if (Object.keys(tool.env).length > 0) {
      entry.env = tool.env;
    }
    return entry;
  }

  const entry: Record<string, unknown> = {
    type: tool.transport,
    url: tool.endpoint ?? "",
  };
  if (Object.keys(tool.headers).length > 0) {
    entry.headers = tool.headers;
  }
  return entry;
}

function buildMcpServersBundle(tools: ToolRecord[]): string {
  const mcpServers: Record<string, unknown> = {};
  for (const tool of tools) {
    if (tool.kind === "mcp_server" && tool.enabled) {
      mcpServers[tool.slug] = buildMcpServerEntry(tool);
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

export function ToolsSection({
  scopeFilter,
  projectId,
  teamId,
  scopeLabel = "workspace",
}: ToolsSectionProps) {
  const [tools, setTools] = useState<ToolRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"" | ToolKind>("");
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedJsonId, setExpandedJsonId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedBundle, setCopiedBundle] = useState(false);
  const [redactionNotice, setRedactionNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<ToolKind>("mcp_server");
  const [transport, setTransport] = useState<UiToolTransport>("http");
  const [endpoint, setEndpoint] = useState("");
  const [command, setCommand] = useState("");
  const [argsInput, setArgsInput] = useState("");
  const [scriptFilename, setScriptFilename] = useState("");
  const [scriptRuntime, setScriptRuntime] = useState<ToolScriptRuntime>("uv");
  const [scriptContent, setScriptContent] = useState("");
  const [headersInput, setHeadersInput] = useState("");
  const [envInput, setEnvInput] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadTools = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTools({
        q: query || undefined,
        scope: scopeFilter ?? "all",
        project: scopeFilter === "project" ? projectId || undefined : undefined,
        team: scopeFilter === "team" ? teamId || undefined : undefined,
        kind: kindFilter || undefined,
      });
      setTools(res.tools);
    } finally {
      setLoading(false);
    }
  }, [query, scopeFilter, projectId, teamId, kindFilter]);

  useEffect(() => {
    void loadTools();
  }, [loadTools]);

  useEffect(() => {
    setShowForm(false);
    setEditingId(null);
    setExpandedJsonId(null);
    setRedactionNotice(null);
    setFormError(null);
  }, [scopeFilter, projectId, teamId]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setDescription("");
    setKind("mcp_server");
    setTransport("http");
    setEndpoint("");
    setCommand("");
    setArgsInput("");
    setScriptFilename("");
    setScriptRuntime("uv");
    setScriptContent("");
    setHeadersInput("");
    setEnvInput("");
    setTagsInput("");
    setFormError(null);
  }

  function startCreate() {
    resetForm();
    setShowForm(true);
  }

  function startEdit(tool: ToolRecord) {
    setEditingId(tool.id);
    setName(tool.name);
    setDescription(tool.description);
    setKind(tool.kind);
    const hasScript = Boolean(tool.scriptContent);
    setTransport(hasScript && tool.kind === "mcp_server" ? "script" : tool.transport);
    setEndpoint(tool.endpoint ?? "");
    setCommand(tool.command ?? "");
    setArgsInput(tool.args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" "));
    setScriptFilename(tool.scriptFilename ?? "");
    setScriptRuntime(tool.scriptRuntime ?? "uv");
    setScriptContent(tool.scriptContent ?? "");
    setHeadersInput(formatKeyValueLines(tool.headers));
    setEnvInput(formatKeyValueLines(tool.env));
    setTagsInput(tool.tags.join(", "));
    setFormError(null);
    setShowForm(true);
  }

  function handleKindChange(nextKind: ToolKind) {
    setKind(nextKind);
    if (nextKind === "mcp_server" && !["http", "sse", "stdio", "script"].includes(transport)) {
      setTransport("http");
    } else if (nextKind === "integration" && !["http", "webhook", "custom"].includes(transport)) {
      setTransport("http");
    }
  }

  function applyScriptLaunchDefaults(
    nextRuntime: ToolScriptRuntime,
    nextName: string,
    nextFilename: string,
  ) {
    const launch = defaultScriptLaunch(nextRuntime, slugifyName(nextName), nextFilename);
    setCommand(launch.command);
    setArgsInput(launch.args);
  }

  async function handleScriptFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 200 * 1024) {
      setFormError("Script file exceeds the 200 KB limit.");
      e.target.value = "";
      return;
    }
    const text = await file.text();
    const inferredRuntime = inferRuntimeFromFilename(file.name);
    const baseName = file.name.replace(/\.[^.]+$/, "");
    const nextName = name.trim() ? name : baseName;
    if (!name.trim()) setName(baseName);
    setScriptFilename(file.name);
    setScriptRuntime(inferredRuntime);
    setScriptContent(text);
    applyScriptLaunchDefaults(inferredRuntime, nextName, file.name);
    setFormError(null);
    e.target.value = "";
  }

  function handleLoadJenkinsTemplate() {
    const nextName = name.trim() || "Jenkins MCP";
    const nextFile = "jenkins_mcp.py";
    if (!name.trim()) setName(nextName);
    if (!description.trim()) {
      setDescription("Python FastMCP server for listing Jenkins jobs, checking builds, and triggering pipelines.");
    }
    setScriptFilename(nextFile);
    setScriptRuntime("uv");
    setScriptContent(JENKINS_PYTHON_MCP_TEMPLATE);
    applyScriptLaunchDefaults("uv", nextName, nextFile);
    if (!envInput.trim()) {
      setEnvInput(
        "JENKINS_URL=${JENKINS_URL}\nJENKINS_USER=${JENKINS_USER}\nJENKINS_API_TOKEN=${JENKINS_API_TOKEN}",
      );
    }
    if (!tagsInput.trim()) {
      setTagsInput("jenkins, ci, python, mcp");
    }
    setFormError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setFormError(null);
    setRedactionNotice(null);

    const isScriptMode = kind === "mcp_server" && transport === "script";
    if (isScriptMode && !scriptContent.trim()) {
      setFormError("Upload or paste an MCP server script before saving.");
      return;
    }

    const effectiveTransport: ToolTransport = isScriptMode ? "stdio" : (transport as ToolTransport);
    const isStdio = effectiveTransport === "stdio";

    const payload = {
      name: name.trim(),
      description: description.trim(),
      kind,
      transport: effectiveTransport,
      endpoint: isStdio ? null : endpoint.trim() || null,
      command: isStdio ? command.trim() || null : null,
      args: isStdio ? splitArgs(argsInput) : [],
      scriptFilename: isScriptMode ? scriptFilename.trim() || `${slugifyName(name) || "server"}.py` : null,
      scriptRuntime: isScriptMode ? scriptRuntime : null,
      scriptContent: isScriptMode ? scriptContent : null,
      headers: isStdio ? {} : parseKeyValueLines(headersInput),
      env: parseKeyValueLines(envInput),
      tags: tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    };

    try {
      const res = editingId
        ? await api.updateTool(editingId, payload)
        : await api.createTool({
            ...payload,
            scope: scopeFilter ?? "project",
            project: scopeFilter === "project" ? projectId : undefined,
            team: scopeFilter === "team" ? teamId : undefined,
          });

      if (res.redactionFindings.length > 0) {
        setRedactionNotice(
          `Secrets automatically redacted: ${res.redactionFindings.join(", ")}. Use \${ENV_VAR} placeholders for shared credentials.`,
        );
      }

      setShowForm(false);
      resetForm();
      await loadTools();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save tool");
    }
  }

  async function handleToggleEnabled(tool: ToolRecord) {
    await api.updateTool(tool.id, { enabled: !tool.enabled });
    await loadTools();
  }

  async function handleDelete(tool: ToolRecord) {
    await api.deleteTool(tool.id);
    if (editingId === tool.id) {
      setShowForm(false);
      resetForm();
    }
    await loadTools();
  }

  async function copyText(text: string, id?: string) {
    await navigator.clipboard.writeText(text);
    if (id) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } else {
      setCopiedBundle(true);
      setTimeout(() => setCopiedBundle(false), 1800);
    }
  }

  const enabledMcpCount = tools.filter((t) => t.kind === "mcp_server" && t.enabled).length;
  const transportOptions = kind === "mcp_server" ? MCP_TRANSPORTS : INTEGRATION_TRANSPORTS;

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[240px]">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${scopeLabel} MCP servers & integrations...`}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as "" | ToolKind)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
          >
            <option value="">All tools</option>
            <option value="mcp_server">MCP Servers</option>
            <option value="integration">Integrations</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          {enabledMcpCount > 0 && (
            <button
              type="button"
              onClick={() => void copyText(buildMcpServersBundle(tools))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
              title="Copy all enabled MCP servers in this scope as mcpServers JSON"
            >
              {copiedBundle ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-indigo-400" />
              )}
              {copiedBundle ? "Copied mcpServers JSON" : `Copy mcpServers (${enabledMcpCount})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => (showForm ? (setShowForm(false), resetForm()) : startCreate())}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-400"
          >
            {showForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {showForm ? "Cancel" : "Add Tool"}
          </button>
        </div>
      </div>

      {/* Secret redaction warning */}
      {redactionNotice && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          {redactionNotice}
        </div>
      )}

      {/* Create / Edit Tool Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-white">
              <Wrench className="h-4 w-4 text-indigo-400" />
              {editingId ? "Edit Tool" : `Add ${scopeLabel} Tool`}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleKindChange("mcp_server")}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                  kind === "mcp_server"
                    ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                    : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Server className="h-3.5 w-3.5" />
                MCP Server
              </button>
              <button
                type="button"
                onClick={() => handleKindChange("integration")}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                  kind === "integration"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Plug className="h-3.5 w-3.5" />
                Integration
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                kind === "mcp_server"
                  ? "Name (e.g. GitHub MCP, Postgres MCP)"
                  : "Name (e.g. Linear Sync, Slack Alerts)"
              }
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500 sm:col-span-2"
            />
            <select
              value={transport}
              onChange={(e) => {
                const next = e.target.value as UiToolTransport;
                setTransport(next);
                if (next === "script" && !command.trim()) {
                  const defaultFile = scriptFilename.trim() || `${slugifyName(name) || "server"}.py`;
                  if (!scriptFilename.trim()) setScriptFilename(defaultFile);
                  applyScriptLaunchDefaults(scriptRuntime, name, defaultFile);
                }
              }}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-indigo-500"
            >
              {transportOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short description of what this MCP server or integration provides..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
          />

          {transport === "script" ? (
            <div className="space-y-3 rounded-lg border border-indigo-500/25 bg-zinc-950/80 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-indigo-300">
                  <FileCode2 className="h-3.5 w-3.5" />
                  MCP Server Script (runs locally over stdio)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".py,.js,.mjs,.cjs,.ts,.mts,.cts,.sh,.bash,.txt"
                    onChange={(e) => void handleScriptFileSelect(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-indigo-500/50 hover:text-white"
                  >
                    <Upload className="h-3 w-3 text-indigo-400" />
                    Upload Script File
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadJenkinsTemplate}
                    className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
                  >
                    <Sparkles className="h-3 w-3" />
                    Jenkins Python Starter
                  </button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={scriptFilename}
                  onChange={(e) => {
                    const nextFile = e.target.value;
                    setScriptFilename(nextFile);
                    if (nextFile.trim()) {
                      applyScriptLaunchDefaults(scriptRuntime, name, nextFile.trim());
                    }
                  }}
                  placeholder="Filename (e.g. jenkins_mcp.py)"
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
                />
                <select
                  value={scriptRuntime}
                  onChange={(e) => {
                    const nextRuntime = e.target.value as ToolScriptRuntime;
                    setScriptRuntime(nextRuntime);
                    applyScriptLaunchDefaults(
                      nextRuntime,
                      name,
                      scriptFilename.trim() || `${slugifyName(name) || "server"}.py`,
                    );
                  }}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-indigo-500"
                >
                  {SCRIPT_RUNTIMES.map((rt) => (
                    <option key={rt.value} value={rt.value}>
                      {rt.label}
                    </option>
                  ))}
                </select>
              </div>

              <textarea
                rows={10}
                value={scriptContent}
                onChange={(e) => setScriptContent(e.target.value)}
                placeholder="Upload a .py / .js / .ts / .sh MCP server script or paste it here. Never hardcode API tokens — read them from os.environ / process.env."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs leading-relaxed text-zinc-100 outline-none focus:border-indigo-500"
              />

              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="Launch command (e.g. uv, python3, node)"
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
                />
                <input
                  type="text"
                  value={argsInput}
                  onChange={(e) => setArgsInput(e.target.value)}
                  placeholder="Launch args (auto-filled from filename)"
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500 sm:col-span-2"
                />
              </div>
            </div>
          ) : transport === "stdio" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                type="text"
                required
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="Command (e.g. npx, uvx, node)"
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
              />
              <input
                type="text"
                value={argsInput}
                onChange={(e) => setArgsInput(e.target.value)}
                placeholder="Arguments (e.g. -y @modelcontextprotocol/server-postgres ${DATABASE_URL})"
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500 sm:col-span-2"
              />
            </div>
          ) : (
            <input
              type="text"
              required
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder={
                kind === "mcp_server"
                  ? "MCP Endpoint URL (e.g. https://api.githubcopilot.com/mcp/)"
                  : "Endpoint / Webhook URL (e.g. https://api.linear.app/graphql)"
              }
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
            />
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            {transport !== "stdio" && transport !== "script" && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Headers (one KEY=VALUE per line — use {"${VAR}"} for secrets)
                </label>
                <textarea
                  rows={2}
                  value={headersInput}
                  onChange={(e) => setHeadersInput(e.target.value)}
                  placeholder={"Authorization=Bearer ${GITHUB_TOKEN}"}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
                />
              </div>
            )}
            <div className={transport === "stdio" || transport === "script" ? "sm:col-span-2" : ""}>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Environment Variables (one KEY=VALUE per line)
              </label>
              <textarea
                rows={2}
                value={envInput}
                onChange={(e) => setEnvInput(e.target.value)}
                placeholder={"DATABASE_URL=${DATABASE_URL}"}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="Tags (comma separated, e.g. github, database, observability)"
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
            >
              <Plus className="h-3.5 w-3.5" />
              {editingId ? "Update Tool" : "Save Tool"}
            </button>
          </div>

          {formError && <div className="text-xs text-rose-400">{formError}</div>}
        </form>
      )}

      {/* Tools List */}
      <div className="space-y-3">
        {loading ? (
          <div className="py-10 text-center text-sm text-zinc-500">Loading tools...</div>
        ) : tools.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 py-10 text-center text-sm text-zinc-500">
            No {scopeLabel} tools configured yet. Add an MCP server or integration above to share
            or export <code className="text-zinc-300">mcpServers</code> config.
          </div>
        ) : (
          tools.map((tool) => {
            const singleSnippet = JSON.stringify(
              { mcpServers: { [tool.slug]: buildMcpServerEntry(tool) } },
              null,
              2,
            );
            const isExpanded = expandedJsonId === tool.id;
            return (
              <div
                key={tool.id}
                className={`rounded-xl border p-4 transition ${
                  tool.enabled
                    ? "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
                    : "border-zinc-800/40 bg-zinc-900/20 opacity-65"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                          tool.kind === "mcp_server"
                            ? "border-indigo-500/30 bg-indigo-500/15 text-indigo-300"
                            : "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        {tool.kind === "mcp_server" ? (
                          <Server className="h-3 w-3" />
                        ) : (
                          <Plug className="h-3 w-3" />
                        )}
                        {tool.kind === "mcp_server" ? "MCP Server" : "Integration"}
                      </span>
                      <span className="rounded-md bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                        {tool.transport}
                      </span>
                      {tool.scriptContent && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                          <FileCode2 className="h-3 w-3" />
                          {tool.scriptRuntime ?? "script"} · {tool.scriptFilename ?? `${tool.slug}.py`}
                        </span>
                      )}
                      <span className="text-sm font-semibold text-white">{tool.name}</span>
                      <span className="font-mono text-[11px] text-zinc-500">{tool.slug}</span>
                      {!tool.enabled && (
                        <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
                          disabled
                        </span>
                      )}
                      {tool.redacted && (
                        <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                          redacted
                        </span>
                      )}
                    </div>

                    {tool.description && (
                      <p className="text-xs leading-relaxed text-zinc-400">{tool.description}</p>
                    )}

                    {/* Connection summary */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {tool.transport === "stdio" && tool.command ? (
                        <code className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-200">
                          <Terminal className="h-3 w-3 text-indigo-400" />
                          {tool.command} {tool.args.join(" ")}
                        </code>
                      ) : tool.endpoint ? (
                        <code className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-200">
                          {tool.endpoint}
                        </code>
                      ) : null}

                      {Object.keys(tool.headers).length > 0 && (
                        <span className="text-[11px] text-zinc-500">
                          {Object.keys(tool.headers).length} header
                          {Object.keys(tool.headers).length === 1 ? "" : "s"}
                        </span>
                      )}
                      {Object.keys(tool.env).length > 0 && (
                        <span className="text-[11px] text-zinc-500">
                          {Object.keys(tool.env).length} env var
                          {Object.keys(tool.env).length === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>

                    {tool.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {tool.tags.map((t) => (
                          <span
                            key={t}
                            className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1">
                    {tool.scriptContent && (
                      <button
                        type="button"
                        onClick={() => triggerScriptDownload(tool)}
                        className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-cyan-300"
                        title={`Download ${tool.scriptFilename ?? `${tool.slug}.py`}`}
                      >
                        <Download className="h-4 w-4" />
                      </button>
                    )}
                    {tool.kind === "mcp_server" && (
                      <button
                        type="button"
                        onClick={() => setExpandedJsonId(isExpanded ? null : tool.id)}
                        className={`rounded-md p-1.5 transition ${
                          isExpanded
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                        }`}
                        title="View mcpServers JSON"
                      >
                        <Code2 className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleEnabled(tool)}
                      className={`rounded-md p-1.5 transition ${
                        tool.enabled
                          ? "text-emerald-400 hover:bg-zinc-800"
                          : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                      }`}
                      title={tool.enabled ? "Disable tool" : "Enable tool"}
                    >
                      <Power className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(tool)}
                      className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                      title="Edit tool"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(tool)}
                      className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-rose-400"
                      title="Delete tool"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Expandable MCP JSON snippet & script setup */}
                {isExpanded && tool.kind === "mcp_server" && (
                  <div className="mt-3 space-y-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    {tool.scriptContent && (
                      <div className="space-y-2 border-b border-zinc-800/80 pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-cyan-300">
                            1. Install Script Locally ({tool.scriptFilename ?? `${tool.slug}.py`})
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => triggerScriptDownload(tool)}
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-cyan-500/40"
                            >
                              <Download className="h-3 w-3 text-cyan-400" />
                              Download
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void copyText(buildScriptInstallCommand(tool), `${tool.id}-install`)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-indigo-500/40"
                            >
                              {copiedId === `${tool.id}-install` ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              {copiedId === `${tool.id}-install` ? "Copied" : "Copy curl"}
                            </button>
                          </div>
                        </div>
                        <pre className="overflow-x-auto rounded-md bg-zinc-900/90 p-2 font-mono text-[11px] text-zinc-300">
                          {buildScriptInstallCommand(tool)}
                        </pre>
                      </div>
                    )}

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                          {tool.scriptContent
                            ? "2. mcpServers Config Snippet"
                            : "mcpServers Config Snippet"}
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyText(singleSnippet, tool.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-indigo-500/40"
                        >
                          {copiedId === tool.id ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copiedId === tool.id ? "Copied" : "Copy JSON"}
                        </button>
                      </div>
                      <pre className="overflow-x-auto font-mono text-xs text-zinc-300">
                        {singleSnippet}
                      </pre>
                    </div>

                    {tool.scriptContent && (
                      <details className="border-t border-zinc-800/80 pt-2">
                        <summary className="cursor-pointer text-[11px] font-medium text-zinc-400 hover:text-zinc-200">
                          Preview attached script ({tool.scriptFilename ?? `${tool.slug}.py`})
                        </summary>
                        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-zinc-900/90 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
                          {tool.scriptContent}
                        </pre>
                      </details>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
