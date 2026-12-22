import { useCallback, useEffect, useState } from "react";
import type {
  WorkspaceGovernanceDocItem,
  WorkspaceGovernanceMemoryItem,
  WorkspaceSummary,
} from "@memonix/shared";
import {
  BookMarked,
  Brain,
  FileText,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Undo2,
} from "lucide-react";
import { api } from "../lib/api";
import { WorkspaceSkills } from "./WorkspaceSection";

interface WorkspaceAdminContentTabProps {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}

type ContentSubTab = "skills" | "memories" | "docs";

export function WorkspaceAdminContentTab({ workspace, onError }: WorkspaceAdminContentTabProps) {
  const [subTab, setSubTab] = useState<ContentSubTab>("skills");
  const [memories, setMemories] = useState<WorkspaceGovernanceMemoryItem[]>([]);
  const [docs, setDocs] = useState<WorkspaceGovernanceDocItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadContent = useCallback(
    async (q?: string) => {
      setLoading(true);
      try {
        const res = await api.listWorkspaceGovernanceContent(workspace.id, q);
        setMemories(res.memories);
        setDocs(res.docs);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to load workspace content");
      } finally {
        setLoading(false);
      }
    },
    [workspace.id, onError],
  );

  useEffect(() => {
    void loadContent();
  }, [loadContent]);

  async function handleRetract(type: "memory" | "doc", id: string, label: string) {
    setBusyId(id);
    setNotice(null);
    try {
      await api.retractWorkspaceContent(workspace.id, type, id);
      if (type === "memory") setMemories((prev) => prev.filter((m) => m.id !== id));
      else setDocs((prev) => prev.filter((d) => d.id !== id));
      setNotice(`Retracted "${label}" back to its author's private scope.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to retract content");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(type: "memory" | "doc", id: string, label: string) {
    if (!window.confirm(`Permanently delete "${label}" from ${workspace.name}?`)) return;
    setBusyId(id);
    setNotice(null);
    try {
      await api.deleteWorkspaceContent(workspace.id, type, id);
      if (type === "memory") setMemories((prev) => prev.filter((m) => m.id !== id));
      else setDocs((prev) => prev.filter((d) => d.id !== id));
      setNotice(`Deleted "${label}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to delete content");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Shield className="h-4 w-4 text-indigo-300" />
            Content Governance
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Manage workspace-scoped skills, memories, and documents. Private items are never visible here.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
          {(
            [
              { id: "skills", label: "Skills", icon: BookMarked },
              { id: "memories", label: `Memories (${memories.length})`, icon: Brain },
              { id: "docs", label: `Docs (${docs.length})`, icon: FileText },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  active ? "bg-indigo-500/20 text-indigo-200" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {subTab === "skills" && (
        <WorkspaceSkills key={workspace.id} workspace={workspace} isAdmin onError={onError} />
      )}

      {subTab !== "skills" && (
        <div className="space-y-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadContent(query);
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search workspace ${subTab} by text or author...`}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pl-8 pr-3 text-xs text-white outline-none focus:border-indigo-500"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
            >
              Search
            </button>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                void loadContent("");
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Reset
            </button>
          </form>

          {loading ? (
            <div className="py-10 text-center text-sm text-zinc-500">Loading {subTab}...</div>
          ) : subTab === "memories" ? (
            memories.length === 0 ? (
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
                No workspace-scoped memories found.
              </div>
            ) : (
              <div className="space-y-2.5">
                {memories.map((m) => (
                  <div
                    key={m.id}
                    className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-indigo-300">
                          {m.kind}
                        </span>
                        {m.harness && (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {m.harness}
                          </span>
                        )}
                        {m.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-400"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                      <p className="whitespace-pre-wrap text-xs text-zinc-200">{m.content}</p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
                        <span>
                          Author: {m.ownerName ?? "Unknown"}
                          {m.ownerEmail ? ` (${m.ownerEmail})` : ""}
                        </span>
                        <span>Updated {new Date(m.updatedAt).toLocaleString()}</span>
                        {m.sourceConversationId && (
                          <span className="font-mono">Session: {m.sourceConversationId}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => void handleRetract("memory", m.id, m.content.slice(0, 40))}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                        title="Move back to author's private scope"
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                        Retract
                      </button>
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => void handleDelete("memory", m.id, m.content.slice(0, 40))}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                        title="Delete permanently"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : docs.length === 0 ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
              No workspace-scoped documents found.
            </div>
          ) : (
            <div className="space-y-2.5">
              {docs.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-white">{d.title}</span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                        {d.tier}
                      </span>
                      <span className="text-[11px] text-zinc-500">
                        {d.chunkCount} chunk{d.chunkCount === 1 ? "" : "s"}
                      </span>
                    </div>
                    {d.sourceUri && (
                      <div className="truncate font-mono text-[11px] text-zinc-400">
                        {d.sourceUri}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
                      <span>
                        Author: {d.ownerName ?? "Unknown"}
                        {d.ownerEmail ? ` (${d.ownerEmail})` : ""}
                      </span>
                      <span>Updated {new Date(d.updatedAt).toLocaleString()}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void handleRetract("doc", d.id, d.title)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                      title="Move back to author's private scope"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      Retract
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void handleDelete("doc", d.id, d.title)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      title="Delete permanently"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
