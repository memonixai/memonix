import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceSummary, WorkspaceTokenRecord } from "@memonix/shared";
import { KeyRound, RefreshCw, Search, ShieldAlert, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { RoleBadge } from "./WorkspaceSection";

interface WorkspaceAdminTokensTabProps {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}

function formatDate(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function WorkspaceAdminTokensTab({ workspace, onError }: WorkspaceAdminTokensTabProps) {
  const [tokens, setTokens] = useState<WorkspaceTokenRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWorkspaceTokens(workspace.id);
      setTokens(res.tokens);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load workspace tokens");
    } finally {
      setLoading(false);
    }
  }, [workspace.id, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tokens;
    return tokens.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.ownerName.toLowerCase().includes(q) ||
        t.ownerEmail.toLowerCase().includes(q) ||
        t.tokenPrefix.toLowerCase().includes(q),
    );
  }, [tokens, query]);

  async function handleRevoke(token: WorkspaceTokenRecord) {
    setRevokingId(token.id);
    setNotice(null);
    try {
      await api.revokeWorkspaceToken(workspace.id, token.id);
      setTokens((prev) => prev.filter((t) => t.id !== token.id));
      setConfirmId(null);
      setNotice(`Revoked token "${token.name}" (${token.tokenPrefix}...) owned by ${token.ownerEmail}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to revoke token");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="h-4 w-4 text-indigo-300" />
            Agents &amp; API Tokens
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Every MCP / API token scoped to {workspace.name}. Revoking a token immediately disconnects that agent and is recorded in the audit log.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by member or token..."
              className="w-56 rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pl-8 pr-3 text-xs text-white outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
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
        <div className="py-10 text-center text-sm text-zinc-500">Loading workspace tokens...</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
          {tokens.length === 0
            ? "No API tokens have been created for this workspace yet."
            : "No tokens match your filter."}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/40">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 bg-zinc-900/70 text-[11px] uppercase tracking-wide text-zinc-400">
              <tr>
                <th className="px-4 py-3">Token</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Last used</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {filtered.map((token) => (
                <tr key={token.id} className="hover:bg-zinc-900/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-zinc-100">{token.name}</div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-zinc-500">
                      <span>{token.tokenPrefix}••••</span>
                      {token.workspaceLocked && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-sans text-[10px] text-zinc-400">
                          workspace-locked
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5 text-zinc-200">
                      <span>{token.ownerName}</span>
                      {token.ownerRole ? (
                        <RoleBadge role={token.ownerRole} />
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          <ShieldAlert className="h-3 w-3" />
                          Former member
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500">{token.ownerEmail}</div>
                  </td>
                  <td className="px-4 py-3 text-zinc-300">{formatDate(token.lastUsedAt)}</td>
                  <td className="px-4 py-3 text-zinc-400">
                    <div>{formatDate(token.createdAt)}</div>
                    {token.expiresAt && (
                      <div className="text-[10px] text-zinc-500">
                        Expires {formatDate(token.expiresAt)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {confirmId === token.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={revokingId === token.id}
                          onClick={() => void handleRevoke(token)}
                          className="rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          {revokingId === token.id ? "Revoking..." : "Confirm revoke"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmId(null)}
                          className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmId(token.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
