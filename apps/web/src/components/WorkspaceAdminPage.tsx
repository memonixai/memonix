import { useEffect, useState } from "react";
import type { WorkspaceSummary } from "@memonix/shared";
import {
  ArrowLeft,
  BarChart3,
  CreditCard,
  KeyRound,
  LogOut,
  MessageSquareText,
  Plus,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { api, type WorkspaceMe } from "../lib/api";
import { BrandLogo } from "./BrandLogo";
import { WorkspaceAdminAuditTab } from "./WorkspaceAdminAuditTab";
import { WorkspaceAdminContentTab } from "./WorkspaceAdminContentTab";
import { JoinPolicyCard, WorkspaceAdminSettingsTab } from "./WorkspaceAdminSettingsTab";
import { WorkspaceAdminTokensTab } from "./WorkspaceAdminTokensTab";
import { WorkspaceAdminToolsTab } from "./WorkspaceAdminToolsTab";
import {
  ErrorBanner,
  RoleBadge,
  WorkspaceInsights,
  WorkspaceMembers,
  WorkspaceSessions,
  isWorkspaceAdminRole,
} from "./WorkspaceSection";
import { cloud } from "../edition";

// Billing and plan meters exist on the hosted cloud only (MNX-083).
const UsageMetersCard = cloud.UsageMetersCard ?? (() => null);
const BillingCard =
  cloud.BillingCard ??
  (() => (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 text-sm text-zinc-400">
      Billing is not used on self-hosted instances.
    </div>
  ));

export type WorkspaceAdminTab =
  | "overview"
  | "members"
  | "tokens"
  | "tools"
  | "content"
  | "sessions"
  | "audit"
  | "billing"
  | "settings";

const TABS: Array<{ id: WorkspaceAdminTab; label: string; icon: typeof BarChart3 }> = [
  { id: "overview", label: "Overview", icon: BarChart3 },
  { id: "members", label: "Members & invites", icon: Users },
  { id: "tokens", label: "Agents & tokens", icon: KeyRound },
  { id: "tools", label: "Tools governance", icon: Wrench },
  { id: "content", label: "Content governance", icon: Shield },
  { id: "sessions", label: "Sessions", icon: MessageSquareText },
  { id: "audit", label: "Audit log", icon: ScrollText },
  { id: "billing", label: "Billing", icon: CreditCard },
  { id: "settings", label: "Settings", icon: Settings },
];

const TAB_ALIASES: Record<string, WorkspaceAdminTab> = {
  insights: "overview",
  access: "members",
  skills: "content",
};

export function parseAdminTab(raw: string | null): WorkspaceAdminTab {
  if (!raw) return "overview";
  const aliased = TAB_ALIASES[raw] ?? raw;
  return TABS.find((t) => t.id === aliased)?.id ?? "overview";
}

/** Finds the workspace named in `/<ref>/admin`: by slug first, then by id. */
export function findWorkspaceByRef(me: WorkspaceMe, ref: string): WorkspaceSummary | undefined {
  return me.workspaces.find((w) => w.slug === ref) ?? me.workspaces.find((w) => w.id === ref);
}

interface WorkspaceAdminPageProps {
  me: WorkspaceMe;
  workspace: WorkspaceSummary;
  initialTab: WorkspaceAdminTab;
  onOpenApp: () => void;
  onSwitchWorkspace: (ws: WorkspaceSummary) => void;
  onRefresh: () => Promise<void>;
  onSignOut: () => void;
}

/**
 * Workspace admin dashboard (`/<workspace-slug>/admin`), for workspace owners and admins only.
 * Hidden from members and viewers and enforced server-side on every endpoint.
 */
export function WorkspaceAdminPage({
  me,
  workspace,
  initialTab,
  onOpenApp,
  onSwitchWorkspace,
  onRefresh,
  onSignOut,
}: WorkspaceAdminPageProps) {
  const [tab, setTab] = useState<WorkspaceAdminTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [showNewWorkspace, setShowNewWorkspace] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const isOrgAdmin = me.principal.role === "admin";
  const administered = me.workspaces.filter((w) => isWorkspaceAdminRole(w.role));

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Keep ?tab= in the URL so a reload or a shared link opens the same tab.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("tab") === tab) return;
    params.set("tab", tab);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
  }, [tab]);

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!newWsName.trim()) return;
    try {
      const created = await api.createWorkspace({ name: newWsName.trim() });
      setNewWsName("");
      setShowNewWorkspace(false);
      await onRefresh();
      onSwitchWorkspace(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create workspace");
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="sticky top-0 z-10 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-4">
            <BrandLogo size="sm" subtitle="Workspace admin" />
          </div>
          <div className="flex items-center gap-2">
            {isOrgAdmin && (
              <button
                type="button"
                onClick={() => setShowNewWorkspace((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
              >
                <Plus className="h-3.5 w-3.5" />
                New workspace
              </button>
            )}
            <button
              type="button"
              onClick={onOpenApp}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to app
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
        {administered.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500">
              You administer {administered.length} workspaces:
            </span>
            {administered.map((w) => {
              const active = w.id === workspace.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => !active && onSwitchWorkspace(w)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                    active
                      ? "border-indigo-400/60 bg-indigo-500/15 text-indigo-200"
                      : "border-zinc-800 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                  }`}
                >
                  {w.name}
                  <span className="text-[10px] opacity-70">
                    {w.memberCount} member{w.memberCount === 1 ? "" : "s"}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-indigo-300" />
            <h1 className="text-2xl font-semibold tracking-tight text-white">{workspace.name}</h1>
            <RoleBadge role={workspace.role} />
          </div>
          <p className="mt-1 text-sm text-zinc-400">
            {workspace.memberCount} member{workspace.memberCount === 1 ? "" : "s"} · Slug{" "}
            <span className="font-mono text-zinc-300">{workspace.slug}</span> · Admin controls are
            hidden from members and viewers and enforced on the server.
          </p>
        </div>

        <ErrorBanner message={error} onDismiss={() => setError(null)} />

        {showNewWorkspace && (
          <form
            onSubmit={handleCreateWorkspace}
            className="grid gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:grid-cols-[1fr_auto]"
          >
            <input
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              placeholder="Workspace name (e.g. Acme Mobile)"
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400"
            >
              Create
            </button>
          </form>
        )}

        <div className="flex flex-wrap gap-1 border-b border-zinc-800">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition sm:text-sm ${
                  active
                    ? "border-indigo-400 text-indigo-300"
                    : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === "overview" && (
          <div className="space-y-6">
            <UsageMetersCard workspaceId={workspace.id} title="Seats & Usage Against Limits" compact />
            <WorkspaceInsights key={workspace.id} workspace={workspace} onError={setError} />
          </div>
        )}

        {tab === "members" && (
          <div className="space-y-6">
            <JoinPolicyCard key={workspace.id} workspace={workspace} onError={setError} />
            <WorkspaceMembers
              key={`members-${workspace.id}`}
              workspace={workspace}
              isAdmin
              currentUserId={me.principal.userId}
              onChanged={onRefresh}
              onError={setError}
              onAddSeats={() => setTab("billing")}
            />
          </div>
        )}

        {tab === "tokens" && (
          <WorkspaceAdminTokensTab key={workspace.id} workspace={workspace} onError={setError} />
        )}

        {tab === "tools" && (
          <WorkspaceAdminToolsTab key={workspace.id} workspace={workspace} onError={setError} />
        )}

        {tab === "content" && (
          <WorkspaceAdminContentTab key={workspace.id} workspace={workspace} onError={setError} />
        )}

        {tab === "sessions" && (
          <WorkspaceSessions key={workspace.id} workspace={workspace} onError={setError} />
        )}

        {tab === "audit" && (
          <WorkspaceAdminAuditTab key={workspace.id} workspace={workspace} onError={setError} />
        )}

        {tab === "billing" && (
          <div id="workspace-billing" className="scroll-mt-20">
            <BillingCard
              key={workspace.id}
              workspaceId={workspace.id}
              memberCount={workspace.memberCount}
            />
          </div>
        )}

        {tab === "settings" && (
          <WorkspaceAdminSettingsTab
            key={workspace.id}
            workspace={workspace}
            currentUserId={me.principal.userId}
            onRefresh={onRefresh}
            onSlugChanged={(newSlug) => onSwitchWorkspace({ ...workspace, slug: newSlug })}
            onDeleted={onOpenApp}
            onError={setError}
          />
        )}
      </main>
    </div>
  );
}
