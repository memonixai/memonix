import { useCallback, useEffect, useState } from "react";
import type { AuditLogRecord, WorkspaceSummary } from "@memonix/shared";
import { ChevronDown, ChevronRight, RefreshCw, ScrollText, Search } from "lucide-react";
import { api } from "../lib/api";

interface WorkspaceAdminAuditTabProps {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}

const PAGE_SIZE = 30;

export function WorkspaceAdminAuditTab({ workspace, onError }: WorkspaceAdminAuditTabProps) {
  const [events, setEvents] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [targetTypeFilter, setTargetTypeFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(
    async (nextOffset: number) => {
      setLoading(true);
      try {
        const res = await api.listWorkspaceAuditLog(workspace.id, {
          action: actionFilter.trim() || undefined,
          actor: actorFilter.trim() || undefined,
          targetType: targetTypeFilter.trim() || undefined,
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        setEvents(res.events);
        setTotal(res.total);
        setOffset(res.offset);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to load audit log");
      } finally {
        setLoading(false);
      }
    },
    [workspace.id, actionFilter, actorFilter, targetTypeFilter, onError],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  const hasPrev = offset > 0;
  const hasNext = offset + events.length < total;

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <ScrollText className="h-4 w-4 text-indigo-300" />
              Audit Log
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Immutable record of member, invite, policy, token, tool, content, and billing changes in {workspace.name}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load(offset)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void load(0);
          }}
          className="grid gap-2 sm:grid-cols-4"
        >
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Action (e.g. token.revoked)"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pl-8 pr-2.5 text-xs text-white outline-none focus:border-indigo-500"
            />
          </div>
          <input
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            placeholder="Actor email or user ID"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
          />
          <select
            value={targetTypeFilter}
            onChange={(e) => setTargetTypeFilter(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500"
          >
            <option value="">All target types</option>
            <option value="workspace">workspace</option>
            <option value="member">member</option>
            <option value="invite">invite</option>
            <option value="api_token">api_token</option>
            <option value="tool">tool</option>
            <option value="skill">skill</option>
            <option value="memory">memory</option>
            <option value="document">document</option>
            <option value="billing">billing</option>
          </select>
          <button
            type="submit"
            className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
          >
            Apply filters
          </button>
        </form>
      </div>

      {loading ? (
        <div className="py-10 text-center text-sm text-zinc-500">Loading audit events...</div>
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
          No audit events found for the selected filters.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/40">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 bg-zinc-900/70 text-[11px] uppercase tracking-wide text-zinc-400">
              <tr>
                <th className="w-8 px-3 py-3" />
                <th className="px-3 py-3">Time</th>
                <th className="px-3 py-3">Actor</th>
                <th className="px-3 py-3">Action</th>
                <th className="px-3 py-3">Target</th>
                <th className="px-3 py-3">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {events.map((ev) => {
                const expanded = expandedId === ev.id;
                const hasMeta = Object.keys(ev.metadata ?? {}).length > 0;
                return (
                  <tr key={ev.id} className="align-top hover:bg-zinc-900/60">
                    <td className="px-3 py-2.5">
                      {hasMeta && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : ev.id)}
                          className="text-zinc-500 hover:text-zinc-200"
                          aria-label="Toggle metadata"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-zinc-400">
                      {new Date(ev.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-zinc-200">
                      {ev.actorEmail ?? ev.actorUserId ?? "system"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[11px] text-indigo-200">
                        {ev.action}
                      </span>
                      {expanded && hasMeta && (
                        <pre className="mt-2 max-w-md overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-300">
                          {JSON.stringify(ev.metadata, null, 2)}
                        </pre>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-400">
                      {ev.targetType ? `${ev.targetType}${ev.targetId ? `:${ev.targetId}` : ""}` : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-zinc-500">
                      {ev.ip ?? "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-zinc-800 px-4 py-2.5 text-xs text-zinc-400">
            <span>
              Showing {offset + 1}–{offset + events.length} of {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!hasPrev || loading}
                onClick={() => void load(Math.max(0, offset - PAGE_SIZE))}
                className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!hasNext || loading}
                onClick={() => void load(offset + PAGE_SIZE)}
                className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
