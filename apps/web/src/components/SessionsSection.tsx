import { useCallback, useEffect, useState } from "react";
import type { ConversationRecord, HarnessType, MemoryScope, ProjectSummary } from "@memonix/shared";
import {
  FolderGit2,
  Lock,
  MessageSquareText,
  Search,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { api } from "../lib/api";

const HARNESS_TYPES: HarnessType[] = [
  "antigravity",
  "claude-code",
  "cursor",
  "codex",
  "gemini-cli",
  "windsurf",
  "other",
];

const HARNESS_FILTERS = ["all", ...HARNESS_TYPES];

export interface SessionsSectionProps {
  scopeFilter?: MemoryScope;
  projectId?: string;
  teamId?: string;
  harnessFilter?: string;
  embedded?: boolean;
  /** Used to label each session with its project name. */
  projects?: ProjectSummary[];
}

export function SessionsSection({
  scopeFilter,
  projectId,
  teamId,
  harnessFilter,
  embedded = false,
  projects = [],
}: SessionsSectionProps) {
  const [sessions, setSessions] = useState<ConversationRecord[]>([]);
  const [query, setQuery] = useState("");
  const [localHarness, setLocalHarness] = useState("all");
  const [showPrivate, setShowPrivate] = useState(true);
  const projectName = (id: string | null) =>
    id ? (projects.find((p) => p.id === id)?.name ?? null) : null;
  const [selected, setSelected] = useState<ConversationRecord | null>(null);

  const activeHarness = harnessFilter ?? localHarness;

  const loadSessions = useCallback(async () => {
    const res = await api.listSessions({
      q: query || undefined,
      harness: activeHarness === "all" ? undefined : activeHarness,
      scope: scopeFilter ?? "all",
      project: scopeFilter === "project" ? projectId || undefined : undefined,
      team: scopeFilter === "team" ? teamId || undefined : undefined,
      includePrivate: scopeFilter === "project" && showPrivate,
    });
    setSessions(res.sessions);
  }, [query, activeHarness, scopeFilter, projectId, teamId, showPrivate]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    setSelected(null);
  }, [scopeFilter, projectId, teamId, harnessFilter]);

  return (
    <div className="space-y-5">
      {!embedded && (
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-white">Sessions</h2>
          <p className="mt-1 text-sm text-zinc-400">
            Raw searchable transcripts captured from any AI harness via{" "}
            <code className="text-indigo-300">log_conversation</code>. Private by default with
            automatic secret redaction before group sharing.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Full-text search titles, summaries, and transcripts..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
          />
        </div>
        {!harnessFilter && (
          <select
            value={localHarness}
            onChange={(e) => setLocalHarness(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
          >
            {HARNESS_FILTERS.map((h) => (
              <option key={h} value={h}>
                {h === "all" ? "All harnesses" : h}
              </option>
            ))}
          </select>
        )}
        {scopeFilter === "project" && (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={showPrivate}
              onChange={(e) => setShowPrivate(e.target.checked)}
              className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-indigo-500"
            />
            Show my private sessions
          </label>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-2.5 lg:col-span-2">
          {sessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 py-10 px-4 text-center text-sm text-zinc-500">
              No sessions recorded here yet. Sessions are captured automatically from connected AI
              harnesses via <code className="text-zinc-300">log_conversation</code>.
            </div>
          ) : (
            sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelected(s)}
                className={`w-full rounded-xl border p-4 text-left transition ${
                  selected?.id === s.id
                    ? "border-indigo-500/50 bg-indigo-500/10"
                    : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                      {s.harness}
                    </span>
                    {projectName(s.projectId) && (
                      <span className="inline-flex max-w-[160px] items-center gap-1 truncate rounded bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                        <FolderGit2 className="h-3 w-3 shrink-0" />
                        <span className="truncate">{projectName(s.projectId)}</span>
                      </span>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
                    {s.scope === "private" ? (
                      <Lock className="h-3 w-3 text-zinc-400" />
                    ) : (
                      <Unlock className="h-3 w-3 text-emerald-400" />
                    )}
                    {s.scope}
                  </span>
                </div>
                <div className="mt-2 font-medium text-sm text-white">{s.title}</div>
                <p className="mt-1 text-xs text-zinc-400 line-clamp-2">{s.summary}</p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
                  <span className="font-mono">{s.sessionId}</span>
                  <span>{new Date(s.updatedAt).toLocaleDateString()}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-3">
          {selected ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-white">{selected.title}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                    <span className="font-mono">{selected.sessionId}</span>
                    <span>•</span>
                    <span>{selected.harness}</span>
                    {projectName(selected.projectId) && (
                      <>
                        <span>•</span>
                        <span className="inline-flex items-center gap-1 text-sky-300">
                          <FolderGit2 className="h-3 w-3" />
                          {projectName(selected.projectId)}
                        </span>
                      </>
                    )}
                    {selected.redacted && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                        <ShieldCheck className="h-3 w-3" />
                        secrets redacted
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {selected.summary && (
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                    Session Summary
                  </div>
                  <p className="text-sm text-zinc-200">{selected.summary}</p>
                </div>
              )}

              <div>
                <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  Raw Transcript
                </div>
                <pre className="max-h-[400px] overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap">
                  {selected.transcript || "(No transcript body recorded)"}
                </pre>
              </div>
            </div>
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-500">
              <MessageSquareText className="mb-2 h-8 w-8 text-zinc-700" />
              Select a captured session to view its transcript.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
