import { useCallback, useEffect, useState } from "react";
import type { ApiTokenRecord, WorkspaceSummary } from "@memonix/shared";
import { Building2, Check, Copy, Download, History, KeyRound, Lock, Plug, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import {
  api,
  setStoredToken,
  type AccountDeletionCheck,
  type PromptContextSettings,
  type WorkspaceMe,
} from "../lib/api";
import { cloud } from "../edition";

// Billing and plan meters exist on the hosted cloud only (MNX-083).
const BillingCard = cloud.BillingCard ?? (() => null);
const UsageMetersCard = cloud.UsageMetersCard ?? (() => null);
import { isPersonalWorkspace, needsWorkspacePicker, workspaceLabel } from "./WorkspacePicker";

interface SettingsSectionProps {
  workspace: WorkspaceMe;
  /** A team workspace was just created: switch to it and open its Billing tab. */
  onTeamWorkspaceCreated?: (ws: WorkspaceSummary) => void | Promise<void>;
  /** Re-open the guided onboarding wizard with live MCP first-call check. */
  onOpenOnboarding?: () => void;
}

export function SettingsSection({
  workspace,
  onTeamWorkspaceCreated,
  onOpenOnboarding,
}: SettingsSectionProps) {
  const [tokens, setTokens] = useState<ApiTokenRecord[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // The workspace this session works on (the /me principal is locked to it). Users in
  // several workspaces get keys bound to it; each workspace lists only its own keys.
  const multiWorkspace = needsWorkspacePicker(workspace);
  const activeWs =
    workspace.workspaces.find((w) => w.id === workspace.principal.defaultWorkspaceId) ??
    workspace.workspaces[0];
  const activeIsPersonal = !activeWs || isPersonalWorkspace(workspace, activeWs);
  const activeLabel = activeWs ? workspaceLabel(workspace, activeWs) : "Personal";

  const loadTokens = useCallback(async () => {
    const res = await api.listTokens();
    setTokens(res.tokens);
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenName.trim()) return;
    const res = await api.createToken(
      tokenName.trim(),
      multiWorkspace && activeWs ? activeWs.id : undefined,
    );
    setCreatedToken(res.token);
    setTokenName("");
    await loadTokens();
  }

  function copyText(id: string, value: string) {
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  // Keys bound to this workspace, plus (in Personal) older keys that work everywhere.
  const visibleTokens = multiWorkspace
    ? tokens.filter((t) => (t.workspaceId ? t.workspaceId === activeWs?.id : activeIsPersonal))
    : tokens;

  const mcpUrl = `${window.location.origin}/mcp`;
  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        memonix: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${createdToken ?? "<your-api-key>"}`,
          },
        },
      },
    },
    null,
    2,
  );

  const hookInstall = `mkdir -p ~/.memonix && curl -fsSL ${window.location.origin}/integrations/memonix-hook.mjs -o ~/.memonix/memonix-hook.mjs`;
  const hookCommand = (mode: string) => `node "$HOME/.memonix/memonix-hook.mjs" ${mode}`;
  const hookSettings = JSON.stringify(
    {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: hookCommand("start"), timeout: 10 }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: hookCommand("prompt"), timeout: 5 }] }],
        Stop: [{ hooks: [{ type: "command", command: hookCommand("sync"), timeout: 30 }] }],
        SessionEnd: [{ hooks: [{ type: "command", command: hookCommand("sync"), timeout: 30 }] }],
      },
    },
    null,
    2,
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight text-white">Settings</h2>
        <p className="mt-1 text-sm text-zinc-400">
          Manage your personal MCP Bearer tokens and connect any AI coding harness to{" "}
          <span className="text-zinc-200">{workspace.organization?.name ?? "Memonix AI"}</span>.
        </p>
      </div>

      {/* Plan & Usage Meters */}
      <UsageMetersCard
        title="Plan & Usage"
        subtitle="Live usage against your current plan limits. Reads and searches are never blocked."
      />

      {activeIsPersonal ? (
        <>
          <div id="billing" className="scroll-mt-6">
            <BillingCard />
          </div>
          <div id="workspace-billing" className="scroll-mt-6">
            <TeamWorkspaceCard me={workspace} onCreated={onTeamWorkspaceCreated} />
          </div>
        </>
      ) : activeWs?.role === "owner" ? (
        <div id="workspace-billing" className="scroll-mt-6">
          <BillingCard key={activeWs.id} workspaceId={activeWs.id} memberCount={activeWs.memberCount} />
        </div>
      ) : (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 text-sm text-zinc-400">
          The plan of <span className="text-zinc-200">{activeLabel}</span> is managed by its owner.
          Your own Free / Pro subscription is under Personal: switch workspace to see it.
        </div>
      )}

      {/* MCP Connection Notes */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Plug className="h-4 w-4 text-indigo-400" />
            MCP Connection Notes (Streamable HTTP)
          </div>
          <div className="flex items-center gap-2">
            {onOpenOnboarding && (
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Setup wizard
              </button>
            )}
            <button
              type="button"
              onClick={() => copyText("mcp-cfg", mcpSnippet)}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              {copiedId === "mcp-cfg" ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              Copy JSON
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">MCP Endpoint</div>
            <div className="mt-1 flex items-center justify-between gap-2 font-mono text-indigo-300">
              <span className="truncate">{mcpUrl}</span>
              <button
                type="button"
                onClick={() => copyText("mcp-url", mcpUrl)}
                className="shrink-0 text-zinc-400 hover:text-white"
                title="Copy endpoint URL"
              >
                {copiedId === "mcp-url" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Transport &amp; Auth</div>
            <div className="mt-1 text-zinc-300">
              Streamable HTTP (<code className="text-indigo-300">POST /mcp</code>) with{" "}
              <code className="text-indigo-300">Authorization: Bearer &lt;token&gt;</code>
            </div>
          </div>
        </div>

        <p className="text-xs text-zinc-400">
          Paste this configuration into Claude Code, Cursor, Codex, Gemini CLI, Windsurf, or
          Antigravity. Access to project skills and group skills is automatically scoped to your
          memberships. Step-by-step setup for each harness is in the{" "}
          <a href="/docs#quickstart" target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline">
            docs
          </a>
          .
        </p>

        <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3.5 font-mono text-xs text-indigo-200">
          {mcpSnippet}
        </pre>
      </div>

      {/* Automatic sessions & context */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <History className="h-4 w-4 text-indigo-400" />
          Automatic sessions &amp; context
        </div>
        <p className="text-xs text-zinc-400">
          Nothing to install: once a harness connects to the endpoint above, Memonix AI tells it to call{" "}
          <code className="text-indigo-300">start_session</code> before its first answer. That loads your
          skills, decisions and recent sessions, and opens a session that shows up under Sessions right
          away. The agent then keeps it updated with{" "}
          <code className="text-indigo-300">log_conversation</code>. This works in Claude Code, Cursor,
          Codex, Gemini CLI, Windsurf and Antigravity.
        </p>
        <p className="text-xs text-zinc-400">
          Optional for Claude Code: this hook loads context before the first prompt, adds the skills,
          memories, docs and tools that match each new prompt, and uploads the verbatim transcript after
          every reply, without relying on the model. Download it once:
        </p>
        <CopyBlock id="hook-dl" value={hookInstall} copiedId={copiedId} onCopy={copyText} />
        <p className="text-xs text-zinc-400">
          Then add this to <code className="text-indigo-300">~/.claude/settings.json</code>. It only
          runs in projects where a <code className="text-indigo-300">memonix</code> MCP server is
          configured:
        </p>
        <CopyBlock id="hook-cfg" value={hookSettings} copiedId={copiedId} onCopy={copyText} />
        <PromptContextControls />
      </div>

      {/* Personal MCP Bearer Tokens */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4 text-indigo-400" />
          {multiWorkspace ? `MCP API keys for ${activeLabel}` : "Personal MCP Bearer Tokens"}
        </div>
        {multiWorkspace && (
          <p className="text-xs text-zinc-400">
            Each workspace has its own keys. Keys made here work on{" "}
            <span className="text-zinc-200">{activeLabel}</span> only, and agents using them can't
            see your other workspaces. Switch workspace to manage its keys.
          </p>
        )}
        <form onSubmit={handleCreateToken} className="flex gap-2">
          <input
            type="text"
            required
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Token label (e.g. MacBook Claude Code)"
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-white outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            className="rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
          >
            Generate
          </button>
        </form>

        {createdToken && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
            <div className="mb-1 font-medium text-emerald-300">
              Copy your new token now (shown once):
            </div>
            <div className="flex items-center justify-between gap-2 font-mono text-emerald-200">
              <span className="truncate">{createdToken}</span>
              <button
                type="button"
                onClick={() => copyText("new-tok", createdToken)}
                className="shrink-0 rounded bg-emerald-500/20 px-2 py-1 text-emerald-200 hover:bg-emerald-500/30"
              >
                {copiedId === "new-tok" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          {visibleTokens.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 py-6 text-center text-xs text-zinc-500">
              {multiWorkspace ? `No keys for ${activeLabel} yet.` : "No personal tokens generated yet."}
            </div>
          ) : (
            visibleTokens.map((tok) => (
              <div
                key={tok.id}
                className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-medium text-zinc-200">
                    {tok.name}
                    {multiWorkspace && (
                      <span className="ml-2 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-normal text-zinc-400">
                        {tok.workspaceId
                          ? (() => {
                              const ws = workspace.workspaces.find((w) => w.id === tok.workspaceId);
                              return ws ? workspaceLabel(workspace, ws) : (tok.workspaceName ?? "Workspace");
                            })()
                          : "All workspaces"}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-zinc-500">
                    {tok.tokenPrefix}••••••••
                    {tok.lastUsedAt
                      ? ` • used ${new Date(tok.lastUsedAt).toLocaleDateString()}`
                      : " • never used"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteToken(tok.id);
                    await loadTokens();
                  }}
                  className="text-zinc-500 hover:text-rose-400"
                  title="Revoke token"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs text-zinc-400">
          <div className="mb-1.5 font-medium text-zinc-200">Push skills and docs from a terminal or CI</div>
          <pre className="overflow-x-auto font-mono text-[11px] leading-5 text-indigo-200">
            {`export MEMONIX_TOKEN=<your token>\nnpx memonix push skills ./.agents/skills --scope project --project <slug>\nnpx memonix push docs ./docs --project <slug>`}
          </pre>
          <div className="mt-1.5">
            Re-running changes only what changed.{" "}
            <a href="/docs#cli" target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline">
              CLI docs
            </a>
          </div>
        </div>
      </div>

      <ChangePasswordCard />
      <AccountDataCard email={workspace.principal.email} />
    </div>
  );
}

/** GDPR (MNX-042): download every personal record as JSON, or delete the account. */
function AccountDataCard({ email }: { email: string }) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [check, setCheck] = useState<AccountDeletionCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [password, setPassword] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function exportData() {
    setExporting(true);
    setExportError(null);
    try {
      await api.exportAccountData();
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(false);
    }
  }

  async function openDelete() {
    setChecking(true);
    setError(null);
    try {
      setCheck(await api.getAccountDeletionCheck());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check your account");
    } finally {
      setChecking(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setDeleting(true);
    setError(null);
    try {
      await api.deleteAccount(confirmEmail, password || undefined);
      setStoredToken(null);
      window.location.assign("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete your account");
      setDeleting(false);
      // A blocker may have appeared or cleared since the check.
      api.getAccountDeletionCheck().then(setCheck, () => undefined);
    }
  }

  const input =
    "w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-rose-500";
  const blocked = (check?.blockers.length ?? 0) > 0;
  const emailMatches = confirmEmail.trim().toLowerCase() === email.toLowerCase();

  return (
    <div id="account-data" className="scroll-mt-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-5">
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Download className="h-4 w-4 text-indigo-400" />
          Export your data
        </div>
        <p className="text-xs text-zinc-400">
          One JSON file with your profile, workspaces, memories, skills (with versions and files),
          documents, sessions, tools (secret values left out), API key names, billing and support
          history.
        </p>
        {exportError && <div className="text-xs text-rose-300">{exportError}</div>}
        <button
          type="button"
          onClick={exportData}
          disabled={exporting}
          className="rounded-lg border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:border-indigo-500 hover:text-white disabled:opacity-50"
        >
          {exporting ? "Preparing..." : "Download my data"}
        </button>
      </div>

      <div className="space-y-3 border-t border-zinc-800 pt-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-rose-300">
          <ShieldAlert className="h-4 w-4" />
          Delete account
        </div>
        <p className="text-xs text-zinc-400">
          Deletes your account, your personal workspace and every private memory, skill, document,
          session and API key. Content you shared in workspaces other people use stays there, owned by
          the workspace owner. This can&rsquo;t be undone, so download your data first.
        </p>

        {!check ? (
          <button
            type="button"
            onClick={openDelete}
            disabled={checking}
            className="rounded-lg border border-rose-500/40 px-4 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-500/10 disabled:opacity-50"
          >
            {checking ? "Checking..." : "Delete my account..."}
          </button>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            {blocked && (
              <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                <div className="font-semibold">Before you can delete your account:</div>
                <ul className="list-disc space-y-1 pl-4">
                  {check.blockers.map((b) =>
                    b.kind === "sole_owner" ? (
                      <li key={b.workspaceId}>
                        You are the only owner of <strong>{b.workspaceName}</strong> ({b.memberCount}{" "}
                        members). <a className="underline" href={`/${b.workspaceId}/admin?tab=settings`}>
                          Make another member owner
                        </a>{" "}
                        or delete the workspace.
                      </li>
                    ) : (
                      <li key={b.subscriptionId}>
                        Cancel the paid {b.plan === "pro" ? "Pro" : "Team"} subscription
                        {b.workspaceName ? <> of <strong>{b.workspaceName}</strong></> : null} in{" "}
                        <a className="underline" href="#billing">Billing</a>.
                      </li>
                    ),
                  )}
                </ul>
              </div>
            )}
            {!blocked && (
              <div className="space-y-1 text-xs text-zinc-400">
                {check.deletedWorkspaces.length > 0 && (
                  <div>
                    Deleted with your account:{" "}
                    {check.deletedWorkspaces
                      .map((w) => (w.slug === "personal" ? "Personal workspace" : w.name))
                      .join(", ")}
                    .
                  </div>
                )}
                {check.leftWorkspaces.length > 0 && (
                  <div>You will leave: {check.leftWorkspaces.map((w) => w.name).join(", ")}.</div>
                )}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="email"
                autoComplete="off"
                placeholder={`Type ${email} to confirm`}
                value={confirmEmail}
                onChange={(e) => setConfirmEmail(e.target.value)}
                disabled={blocked}
                className={input}
              />
              <input
                type="password"
                autoComplete="current-password"
                placeholder="Current password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={blocked}
                className={input}
              />
            </div>
            <p className="text-xs text-zinc-500">
              No password (you sign in with GitHub, Google or an email code)? Sign out, sign in again,
              then delete within 15 minutes and leave the password empty.
            </p>
            {error && <div className="text-xs text-rose-300">{error}</div>}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={blocked || !emailMatches || deleting}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-rose-500 disabled:opacity-40"
              >
                {deleting ? "Deleting..." : "Delete my account forever"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheck(null);
                  setConfirmEmail("");
                  setPassword("");
                  setError(null);
                }}
                className="rounded-lg border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-300 transition hover:text-white"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function ChangePasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const res = await api.changePassword(next, current || undefined);
      setStoredToken(res.token, { keepWorkspace: true });
      setCurrent("");
      setNext("");
      setStatus({ ok: true, text: "Password changed. Your other sessions were signed out." });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Could not change password" });
    } finally {
      setSaving(false);
    }
  }

  const input =
    "w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500";
  return (
    <form onSubmit={submit} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-white">
        <Lock className="h-4 w-4 text-indigo-400" />
        Change password
      </div>
      <p className="text-xs text-zinc-400">
        Forgot your password? Sign out, sign in with an email code, then set a new one here within 15
        minutes without the current one.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <input
          type="password"
          autoComplete="current-password"
          placeholder="Current password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          className={input}
        />
        <input
          type="password"
          autoComplete="new-password"
          placeholder="New password (10+ characters)"
          required
          minLength={10}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          className={input}
        />
      </div>
      {status && (
        <div className={`text-xs ${status.ok ? "text-emerald-400" : "text-rose-300"}`}>{status.text}</div>
      )}
      <button
        type="submit"
        disabled={saving}
        className="rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
      >
        {saving ? "Saving..." : "Update password"}
      </button>
    </form>
  );
}

function CopyBlock({
  id,
  value,
  copiedId,
  onCopy,
}: {
  id: string;
  value: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
}) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3.5 pr-10 font-mono text-xs text-indigo-200">
        {value}
      </pre>
      <button
        type="button"
        onClick={() => onCopy(id, value)}
        className="absolute right-2.5 top-2.5 text-zinc-400 hover:text-white"
        title="Copy"
      >
        {copiedId === id ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

/**
 * Personal stays Free / Pro. The Workspace plan goes on a separate team workspace: create
 * it here, then start its trial or subscribe from its admin Billing tab.
 */
function TeamWorkspaceCard({
  me,
  onCreated,
}: {
  me: WorkspaceMe;
  onCreated?: (ws: WorkspaceSummary) => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const teams = me.workspaces.filter((w) => !isPersonalWorkspace(me, w));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await api.createTeamWorkspace(name.trim());
      setName("");
      await onCreated?.(workspace);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the workspace");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-white">
        <Building2 className="h-4 w-4 text-indigo-400" />
        Shared workspace
      </div>
      <p className="text-xs text-zinc-400">
        The Team plan runs on its own shared workspace, with its own members, API keys and
        billing. Your Personal workspace and its Free / Pro plan stay as they are. At sign-in
        you pick which one to work in, and you can switch from the sidebar.
      </p>
      {teams.length > 0 && (
        <ul className="space-y-1 text-xs text-zinc-300">
          {teams.map((w) => (
            <li key={w.id} className="flex items-center gap-2">
              <Building2 className="h-3.5 w-3.5 text-zinc-500" />
              {w.name}
              <span className="text-zinc-500">· {w.role}</span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="flex gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Company or team name"
          minLength={2}
          maxLength={100}
          className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-white outline-none focus:border-indigo-500"
        />
        <button
          type="submit"
          disabled={busy || name.trim().length < 2}
          className="rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
        >
          {busy ? "Creating…" : "New workspace"}
        </button>
      </form>
      {error && <p className="text-xs text-rose-400">{error}</p>}
    </div>
  );
}

/** MNX-094: on/off and token budget for the hook's per-prompt context lookup. */
function PromptContextControls() {
  const [settings, setSettings] = useState<PromptContextSettings | null>(null);
  const [budget, setBudget] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getPromptContextSettings()
      .then((s) => {
        setSettings(s);
        setBudget(String(s.maxTokens));
      })
      .catch(() => setError("Couldn't load the prompt lookup settings."));
  }, []);

  async function save(input: Partial<PromptContextSettings>) {
    setSaving(true);
    setError(null);
    try {
      const next = await api.updatePromptContextSettings(input);
      setSettings(next);
      setBudget(String(next.maxTokens));
    } catch {
      setError("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return error ? <p className="text-xs text-rose-400">{error}</p> : null;
  const budgetNumber = Number(budget);
  const budgetValid = Number.isInteger(budgetNumber) && budgetNumber >= 50 && budgetNumber <= 2000;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 space-y-3">
      <label className="flex items-center justify-between gap-3 text-sm text-zinc-200">
        <span>
          Look up context on every prompt
          <span className="block text-xs text-zinc-500">
            Short prompts and slash commands are skipped; each match is named once per session.
          </span>
        </span>
        <input
          type="checkbox"
          className="h-4 w-4 accent-indigo-500"
          checked={settings.enabled}
          disabled={saving}
          onChange={(e) => void save({ enabled: e.target.checked })}
        />
      </label>
      <form
        className="flex flex-wrap items-center gap-2 text-xs text-zinc-400"
        onSubmit={(e) => {
          e.preventDefault();
          if (budgetValid) void save({ maxTokens: budgetNumber });
        }}
      >
        <span>Most tokens added per prompt</span>
        <input
          type="number"
          min={50}
          max={2000}
          step={50}
          value={budget}
          disabled={saving || !settings.enabled}
          onChange={(e) => setBudget(e.target.value)}
          className="w-24 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
        />
        <button
          type="submit"
          disabled={saving || !settings.enabled || !budgetValid || budgetNumber === settings.maxTokens}
          className="rounded-md bg-indigo-500 px-2.5 py-1 font-medium text-white disabled:opacity-40"
        >
          Save
        </button>
        <span className="text-zinc-500">50 to 2000</span>
      </form>
      {error && <p className="text-xs text-rose-400">{error}</p>}
    </div>
  );
}
