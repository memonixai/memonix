import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceGovernanceToolRecord, WorkspaceSummary } from "@memonix/shared";
import {
  CheckCircle2,
  Clock,
  Code2,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../lib/api";

interface WorkspaceAdminToolsTabProps {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}

type ToolFilter = "all" | "pending" | "scripts" | "approved";

export function WorkspaceAdminToolsTab({ workspace, onError }: WorkspaceAdminToolsTabProps) {
  const [tools, setTools] = useState<WorkspaceGovernanceToolRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ToolFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWorkspaceGovernanceTools(workspace.id);
      setTools(res.tools);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load workspace tools");
    } finally {
      setLoading(false);
    }
  }, [workspace.id, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const pendingCount = useMemo(
    () => tools.filter((t) => t.hasScript && !t.approvedAt).length,
    [tools],
  );

  const filtered = useMemo(() => {
    if (filter === "pending") return tools.filter((t) => t.hasScript && !t.approvedAt);
    if (filter === "scripts") return tools.filter((t) => t.hasScript);
    if (filter === "approved") return tools.filter((t) => Boolean(t.approvedAt));
    return tools;
  }, [tools, filter]);

  async function handleApproval(tool: WorkspaceGovernanceToolRecord, approve: boolean) {
    setBusyId(tool.id);
    setNotice(null);
    try {
      const res = approve
        ? await api.approveWorkspaceTool(workspace.id, tool.id)
        : await api.revokeWorkspaceToolApproval(workspace.id, tool.id);
      setTools((prev) => prev.map((t) => (t.id === tool.id ? res.tool : t)));
      setNotice(
        approve
          ? `Approved "${tool.name}" for workspace members.`
          : `Revoked approval for "${tool.name}".`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update tool approval");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEnabled(tool: WorkspaceGovernanceToolRecord) {
    setBusyId(tool.id);
    setNotice(null);
    try {
      await api.updateTool(tool.id, { enabled: !tool.enabled });
      setTools((prev) =>
        prev.map((t) => (t.id === tool.id ? { ...t, enabled: !tool.enabled } : t)),
      );
      setNotice(`${tool.enabled ? "Disabled" : "Enabled"} "${tool.name}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to toggle tool");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(tool: WorkspaceGovernanceToolRecord) {
    if (!window.confirm(`Delete tool "${tool.name}" from ${workspace.name}?`)) return;
    setBusyId(tool.id);
    setNotice(null);
    try {
      await api.deleteTool(tool.id);
      setTools((prev) => prev.filter((t) => t.id !== tool.id));
      setNotice(`Deleted "${tool.name}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to delete tool");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Wrench className="h-4 w-4 text-indigo-300" />
            Tools Governance
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Review and approve shared MCP servers and script tools. Editing a script's code or endpoint automatically resets its approval.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: "all", label: `All (${tools.length})` },
              { id: "pending", label: `Pending approval (${pendingCount})` },
              { id: "scripts", label: "Script tools" },
              { id: "approved", label: "Approved" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                filter === f.id
                  ? "border-indigo-400/60 bg-indigo-500/15 text-indigo-200"
                  : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
              }`}
            >
              {f.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="py-10 text-center text-sm text-zinc-500">Loading workspace tools...</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
          {tools.length === 0
            ? "No shared tools registered in this workspace yet."
            : "No tools match this filter."}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((tool) => {
            const busy = busyId === tool.id;
            const approved = Boolean(tool.approvedAt);
            return (
              <div
                key={tool.id}
                className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-white">{tool.name}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-300">
                      {tool.transport}
                    </span>
                    <span className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {tool.scope}
                    </span>
                    {tool.hasScript && (
                      <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                        <Code2 className="h-3 w-3" />
                        {tool.scriptFilename ?? "script"} ({tool.scriptRuntime ?? "script"})
                      </span>
                    )}
                    {approved ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Approved
                      </span>
                    ) : tool.hasScript ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <Clock className="h-3 w-3" />
                        Pending approval
                      </span>
                    ) : null}
                    {!tool.enabled && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500">
                        Disabled
                      </span>
                    )}
                  </div>
                  {tool.description && (
                    <p className="text-xs text-zinc-400">{tool.description}</p>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
                    <span>
                      Owner: {tool.ownerName ?? "Unknown"}
                      {tool.ownerEmail ? ` (${tool.ownerEmail})` : ""}
                    </span>
                    {tool.endpoint && <span className="font-mono">{tool.endpoint}</span>}
                    {approved && tool.approvedAt && (
                      <span>
                        Approved by {tool.approvedByName ?? tool.approvedByEmail ?? "admin"} on{" "}
                        {new Date(tool.approvedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {approved ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproval(tool, false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      <ShieldOff className="h-3.5 w-3.5" />
                      Revoke approval
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproval(tool, true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Approve
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleEnabled(tool)}
                    className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {tool.enabled ? "Disable" : "Enable"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(tool)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    title="Delete tool"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
