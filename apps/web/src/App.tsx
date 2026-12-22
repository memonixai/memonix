import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, Cpu, FolderGit2, Globe, LifeBuoy, LogOut, Settings, ShieldCheck, Sparkles, User, Users } from "lucide-react";
import { PLANS } from "@memonix/shared";
import { AuthView } from "./components/AuthView";
import { BrandLogo } from "./components/BrandLogo";
import { HelpModal } from "./components/HelpModal";
import { InviteAcceptPage } from "./components/InviteAcceptPage";
import { cloud } from "./edition";
import { DocsPage } from "./components/DocsPage";
import { MemorySection, type WorkspaceMode } from "./components/MemorySection";
import { SettingsSection } from "./components/SettingsSection";
import { OnboardingWizard } from "./components/OnboardingWizard";
import {
  WorkspaceAdminPage,
  findWorkspaceByRef,
  parseAdminTab,
} from "./components/WorkspaceAdminPage";
import { WorkspaceSection, isWorkspaceAdminRole, workspaceAdminPath } from "./components/WorkspaceSection";
import {
  api,
  getActiveWorkspace,
  getStoredToken,
  setActiveWorkspace,
  setStoredToken,
  type WorkspaceMe,
} from "./lib/api";
import {
  WorkspacePicker,
  WorkspaceSwitcher,
  isPersonalWorkspace,
  needsWorkspacePicker,
  workspaceLabel,
} from "./components/WorkspacePicker";

type SidebarTab = WorkspaceMode | "workspace" | "settings";

const NAV_ITEMS: Array<{
  id: SidebarTab;
  label: string;
  icon: typeof FolderGit2;
}> = [
  { id: "workspace", label: "Workspace", icon: Building2 },
  { id: "personal", label: "Personal", icon: User },
  { id: "project", label: "Projects", icon: FolderGit2 },
  { id: "team", label: "Groups", icon: Users },
  { id: "harness", label: "Harness", icon: Cpu },
  { id: "settings", label: "Settings", icon: Settings },
];

/**
 * The Workspace tab lists the company workspace's skills (read-only). Personal use
 * (Free / Pro, alone in their own workspace) has no Workspace entry at all; a free user can
 * still start a Workspace trial from Settings. Members of a shared workspace (more than one
 * seat) see it too. Owners and admins manage the workspace on `/<workspace-slug>/admin`.
 */
function hasWorkspaceAccess(me: WorkspaceMe): boolean {
  const layer = me.plan?.features.workspaceAdminLayer ?? "none";
  return (
    layer !== "none" ||
    me.workspaces.some(
      (w) => w.memberCount > 1 || (!isPersonalWorkspace(me, w) && isWorkspaceAdminRole(w.role)),
    )
  );
}

function getNormalizedPath(): string {
  if (typeof window === "undefined") return "/";
  const p = window.location.pathname.replace(/\/+$/, "");
  return p || "/";
}

/** Deep link: `/app?tab=workspace#workspace-billing`, `/app?tab=settings#billing`. */
function getInitialTab(): SidebarTab {
  if (typeof window === "undefined") return "project";
  const tab = new URLSearchParams(window.location.search).get("tab");
  return NAV_ITEMS.find((item) => item.id === tab)?.id ?? "project";
}

// The project and team picked in the dashboard survive a page reload.
const SELECTED_PROJECT_KEY = "mymem_selected_project";
const SELECTED_TEAM_KEY = "mymem_selected_team";

function readStored(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStored(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

export function App() {
  const [pathname, setPathname] = useState<string>(getNormalizedPath);
  const [workspace, setWorkspace] = useState<WorkspaceMe | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [postAuthPath, setPostAuthPath] = useState<string>("/app");
  const [activeTab, setActiveTab] = useState<SidebarTab>(getInitialTab);
  // The #anchor of the first URL, scrolled to once the dashboard has rendered.
  const pendingAnchor = useRef(typeof window === "undefined" ? "" : window.location.hash.slice(1));
  const [selectedProjectId, setSelectedProjectId] = useState(() => readStored(SELECTED_PROJECT_KEY));
  const [selectedTeamId, setSelectedTeamId] = useState(() => readStored(SELECTED_TEAM_KEY));
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  // Workspace picked at sign-in (users in several workspaces); the session is locked to it.
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string | null>(getActiveWorkspace);
  const [pickingWorkspace, setPickingWorkspace] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [proCheckoutOpen, setProCheckoutOpen] = useState(false);
  const [proFounding, setProFounding] = useState(true);
  const [onboardingForced, setOnboardingForced] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("onboarding") === "1",
  );
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  // `replace` swaps the current history entry instead of adding one: used for redirects
  // (e.g. /auth → /app once signed in), so the browser Back button never bounces forward.
  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    const url = new URL(to, window.location.origin);
    const normalized = url.pathname.replace(/\/+$/, "") || "/";
    const full = `${normalized}${url.search}${url.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== full) {
      if (opts?.replace) window.history.replaceState({}, "", full);
      else window.history.pushState({}, "", full);
    }
    setPathname(normalized);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onPop = () => {
      const path = getNormalizedPath();
      setPathname(path);
      if (path === "/app") setActiveTab(getInitialTab());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Keep the open dashboard tab in the URL (/app?tab=memory) so a reload lands on it.
  useEffect(() => {
    if (pathname !== "/app") return;
    const params = new URLSearchParams(window.location.search);
    if ((params.get("tab") ?? "project") === activeTab) return;
    if (activeTab === "project") params.delete("tab");
    else params.set("tab", activeTab);
    const qs = params.toString();
    const hash = pendingAnchor.current ? window.location.hash : "";
    window.history.replaceState({}, "", `/app${qs ? `?${qs}` : ""}${hash}`);
  }, [pathname, activeTab]);

  useEffect(() => writeStored(SELECTED_PROJECT_KEY, selectedProjectId), [selectedProjectId]);
  useEffect(() => writeStored(SELECTED_TEAM_KEY, selectedTeamId), [selectedTeamId]);

  const loadWorkspace = useCallback(async () => {
    if (!getStoredToken()) {
      setWorkspace(null);
      setCheckingAuth(false);
      return;
    }
    try {
      const me = await api.me();
      setWorkspace(me);
      setSelectedProjectId((prev) =>
        prev && me.projects.some((p) => p.id === prev) ? prev : me.projects[0]?.id || "",
      );
      setSelectedTeamId((prev) =>
        prev && me.teams.some((t) => t.id === prev) ? prev : me.teams[0]?.id || "",
      );
      setSelectedWorkspaceId((prev) =>
        prev && me.workspaces.some((w) => w.id === prev)
          ? prev
          : me.principal.defaultWorkspaceId &&
              me.workspaces.some((w) => w.id === me.principal.defaultWorkspaceId)
            ? me.principal.defaultWorkspaceId
            : me.workspaces[0]?.id || "",
      );
    } catch {
      setStoredToken(null);
      setWorkspace(null);
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Paddle payment links land on /app?_ptxn=txn_… (MNX-023): open that transaction once signed in.
  useEffect(() => {
    const openTransactionCheckout = cloud.openTransactionCheckout;
    if (!workspace || !openTransactionCheckout) return;
    const params = new URLSearchParams(window.location.search);
    const txn = params.get("_ptxn");
    if (!txn || !/^txn_[a-z\d]{26}$/.test(txn)) return;
    params.delete("_ptxn");
    const qs = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
    void api
      .getBillingConfig()
      .then((config) => openTransactionCheckout(config, txn, () => setActiveTab("settings")))
      .catch(() => undefined);
  }, [workspace]);

  useEffect(() => {
    const anchor = pendingAnchor.current;
    if (!workspace || !anchor) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      const el = document.getElementById(anchor);
      if (el) {
        pendingAnchor.current = "";
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (++tries < 20) {
        timer = setTimeout(attempt, 100);
      }
    };
    attempt();
    return () => clearTimeout(timer);
  }, [workspace, activeTab]);

  const pickWorkspace = useCallback(
    async (workspaceId: string) => {
      setActiveWorkspace(workspaceId);
      setActiveWorkspaceIdState(workspaceId);
      setSelectedWorkspaceId(workspaceId);
      setPickingWorkspace(false);
      // Reload groups and projects for the locked workspace.
      await loadWorkspace();
    },
    [loadWorkspace],
  );

  const handleSignOut = useCallback(() => {
    setStoredToken(null);
    setActiveWorkspaceIdState(null);
    setWorkspace(null);
    navigate("/");
  }, [navigate]);

  // ── 0. Public Legal Pages (/terms, /privacy, /refund, /dpa, /aup, /subprocessors, /security)
  // Hosted cloud only; the open-source build has no legal pages of its own.
  const { LegalPage, LandingPage, PricingPage, RedeemPage, AdminDashboardSection, CheckoutDialog } = cloud;
  const legalKind = cloud.legalRoutes?.[pathname];
  if (legalKind && LegalPage) {
    return <LegalPage kind={legalKind} onNavigate={navigate} />;
  }

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Loading Memonix AI...
      </div>
    );
  }

  // ── 1. Public Landing Page (always reachable at /, even when signed in) ──
  // Self-hosted (open-source) builds have no marketing site: / goes to the app or sign-in.
  if (pathname === "/" && !LandingPage) {
    navigate(workspace ? "/app" : "/auth", { replace: true });
    return null;
  }
  if (pathname === "/" && LandingPage) {
    return (
      <LandingPage
        workspace={workspace}
        onOpenAuth={(mode: "login" | "register", nextPath?: string) => {
          setAuthMode(mode);
          setPostAuthPath(nextPath || "/app");
          navigate("/auth");
        }}
        onGoToWorkspace={() => navigate("/app")}
        onSignOut={handleSignOut}
        onNavigate={navigate}
      />
    );
  }

  // ── 1b. Public Pricing Page (/pricing) ───────────────────────────────────
  if (pathname === "/pricing" && PricingPage) {
    return (
      <PricingPage
        workspace={workspace}
        onOpenAuth={(mode: "login" | "register", nextPath?: string) => {
          setAuthMode(mode);
          setPostAuthPath(nextPath || "/app");
          navigate("/auth");
        }}
        onGoToWorkspace={() => navigate("/app")}
        onSignOut={handleSignOut}
        onNavigate={navigate}
      />
    );
  }

  // ── 1c. Public Docs (/docs, deep links via #section) ─────────────────────
  if (pathname === "/docs" || pathname === "/docs/") {
    return <DocsPage onNavigate={navigate} signedIn={Boolean(workspace)} />;
  }

  // ── 2. Invitation Accept Page (/invite/:token) ───────────────────────────
  if (pathname.startsWith("/invite/")) {
    const inviteToken = decodeURIComponent(pathname.slice("/invite/".length));
    return (
      <InviteAcceptPage
        token={inviteToken}
        workspace={workspace}
        onAuthenticated={async () => {
          await loadWorkspace();
        }}
        onSignedOut={() => {
          setWorkspace(null);
        }}
        onAccepted={async (res) => {
          await loadWorkspace();
          if (res.targetType === "workspace" && res.workspaceId) {
            setSelectedWorkspaceId(res.workspaceId);
            setActiveTab("workspace");
          } else if (res.targetType === "team" && res.teamId) {
            setSelectedTeamId(res.teamId);
            setActiveTab("team");
          }
          navigate("/app");
        }}
        onGoHome={() => navigate(workspace ? "/app" : "/")}
      />
    );
  }

  // ── 2b. Redeem a free-membership code (/redeem?code=…, MNX-068) ──────────
  if (pathname === "/redeem" && RedeemPage) {
    return (
      <RedeemPage
        initialCode={new URLSearchParams(window.location.search).get("code") ?? ""}
        workspace={workspace}
        onAuthenticated={async () => {
          await loadWorkspace();
        }}
        onRedeemed={async (res: { subjectType: string; subjectId: string }) => {
          await loadWorkspace();
          if (res.subjectType === "workspace") setSelectedWorkspaceId(res.subjectId);
          navigate("/app");
        }}
        onGoHome={() => navigate(workspace ? "/app" : "/")}
      />
    );
  }

  // ── 3. Auth Page (/auth, /login, /signup) ────────────────────────────────
  if (pathname === "/auth" || pathname === "/login" || pathname === "/signup") {
    if (workspace) {
      navigate(postAuthPath || "/app", { replace: true });
      return null;
    }
    return (
      <AuthView
        initialMode={pathname === "/signup" ? "register" : authMode}
        onBackToLanding={() => navigate("/")}
        onAuthenticated={async () => {
          await loadWorkspace();
          navigate(postAuthPath || "/app", { replace: true });
        }}
      />
    );
  }

  // ── 3. Private Instance Admin Console (/admin) ──────────────────────────
  // Unlisted: not linked anywhere. Non-admins (and disabled self-hosted instances)
  // are silently redirected to the workspace. The server enforces access regardless.
  if (pathname === "/admin") {
    if (!workspace) {
      return (
        <AuthView
          initialMode="login"
          onBackToLanding={() => navigate("/")}
          onAuthenticated={async () => {
            await loadWorkspace();
            navigate("/admin");
          }}
        />
      );
    }

    if (!AdminDashboardSection || !workspace.adminConsoleEnabled || !workspace.principal.isInstanceAdmin) {
      navigate("/app", { replace: true });
      return null;
    }

    return (
      <AdminDashboardSection
        adminName={workspace.principal.name}
        adminEmail={workspace.principal.email}
        onSignOut={handleSignOut}
        onOpenLanding={() => navigate("/")}
      />
    );
  }

  // ── 3b. Workspace admin page (/<workspace-slug>/admin) ──────────────────
  // Owners and admins of a workspace only; anyone else lands back in the app.
  const wsAdminMatch = /^\/([^/]+)\/admin$/.exec(pathname);
  if (wsAdminMatch) {
    if (!workspace) {
      return (
        <AuthView
          initialMode="login"
          onBackToLanding={() => navigate("/")}
          onAuthenticated={async () => {
            await loadWorkspace();
            navigate(pathname);
          }}
        />
      );
    }
    const target = findWorkspaceByRef(workspace, decodeURIComponent(wsAdminMatch[1]));
    // Personal (Free / Pro, solo) accounts have no workspace admin page at all.
    if (!target || !isWorkspaceAdminRole(target.role) || !hasWorkspaceAccess(workspace)) {
      navigate("/app", { replace: true });
      return null;
    }
    return (
      <WorkspaceAdminPage
        me={workspace}
        workspace={target}
        initialTab={parseAdminTab(new URLSearchParams(window.location.search).get("tab"))}
        onOpenApp={() => {
          setSelectedWorkspaceId(target.id);
          if (needsWorkspacePicker(workspace)) {
            setActiveWorkspace(target.id);
            setActiveWorkspaceIdState(target.id);
            void loadWorkspace();
          }
          setActiveTab("workspace");
          navigate("/app");
        }}
        onSwitchWorkspace={(ws) => {
          setSelectedWorkspaceId(ws.id);
          navigate(workspaceAdminPath(ws));
        }}
        onRefresh={loadWorkspace}
        onSignOut={handleSignOut}
      />
    );
  }

  // ── 4. Skills & Memory Workspace (/app and fallback) ─────────────────────
  if (!workspace) {
    return (
      <AuthView
        initialMode="login"
        onBackToLanding={() => navigate("/")}
        onAuthenticated={async () => {
          await loadWorkspace();
          navigate("/app");
        }}
      />
    );
  }

  const shouldShowOnboarding =
    !onboardingDismissed && (onboardingForced || Boolean(workspace.onboarding?.shouldShow));
  if (shouldShowOnboarding) {
    return (
      <OnboardingWizard
        me={workspace}
        initialStatus={workspace.onboarding}
        onWorkspaceCreated={async (ws) => {
          setActiveWorkspace(ws.id);
          setActiveWorkspaceIdState(ws.id);
          setSelectedWorkspaceId(ws.id);
          await loadWorkspace();
        }}
        onComplete={(status) => {
          setOnboardingForced(false);
          setOnboardingDismissed(true);
          setWorkspace((cur) => (cur ? { ...cur, onboarding: status } : cur));
          if (window.location.search.includes("onboarding=")) {
            const params = new URLSearchParams(window.location.search);
            params.delete("onboarding");
            const qs = params.toString();
            window.history.replaceState({}, "", `/app${qs ? `?${qs}` : ""}`);
          }
        }}
      />
    );
  }

  // Users who belong to several workspaces choose one at sign-in (and can switch later).
  const multiWorkspace = needsWorkspacePicker(workspace);
  const activeWs = multiWorkspace
    ? workspace.workspaces.find((w) => w.id === activeWorkspaceId)
    : undefined;
  if (multiWorkspace && (pickingWorkspace || !activeWs)) {
    return (
      <WorkspacePicker
        me={workspace}
        currentId={activeWs?.id}
        onPick={(id) => void pickWorkspace(id)}
        onSignOut={handleSignOut}
      />
    );
  }

  const showWorkspaceTab = hasWorkspaceAccess(workspace);
  const navItems = NAV_ITEMS.filter((item) => item.id !== "workspace" || showWorkspaceTab);
  // A hidden Workspace tab (e.g. an old ?tab=workspace link) falls back to Settings, where billing lives.
  const currentTab: SidebarTab = activeTab === "workspace" && !showWorkspaceTab ? "settings" : activeTab;
  const selectedWs = workspace.workspaces.find((w) => w.id === selectedWorkspaceId);
  const adminWs =
    showWorkspaceTab && selectedWs && isWorkspaceAdminRole(selectedWs.role)
      ? selectedWs
      : showWorkspaceTab
        ? workspace.workspaces.find((w) => isWorkspaceAdminRole(w.role))
        : undefined;
  // Every workspace this user owns or administers; each gets its own admin link.
  const administeredWs = showWorkspaceTab
    ? workspace.workspaces.filter((w) => isWorkspaceAdminRole(w.role))
    : [];

  // Old billing links (`/app?tab=workspace#workspace-billing`, e.g. in seat-limit errors)
  // now point at the admin page's Billing tab.
  if (currentTab === "workspace" && pendingAnchor.current === "workspace-billing" && adminWs) {
    pendingAnchor.current = "";
    navigate(`${workspaceAdminPath(adminWs)}?tab=billing`, { replace: true });
    return null;
  }

  // The workspace the dashboard is on: the locked one, or the only one a single-workspace user has.
  const currentWs = activeWs ?? (multiWorkspace ? undefined : workspace.workspaces[0]);
  const personalWs = workspace.workspaces.find((w) => isPersonalWorkspace(workspace, w));
  // "Create team workspace" lives in Settings while the Personal workspace is active.
  const openCreateTeamWorkspace = async () => {
    if (personalWs && currentWs?.id !== personalWs.id) await pickWorkspace(personalWs.id);
    setActiveTab("settings");
    let tries = 0;
    const scroll = () => {
      const el = document.getElementById("workspace-billing");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      else if (++tries < 20) setTimeout(scroll, 100);
    };
    setTimeout(scroll, 50);
  };

  const effectivePlan = workspace.plan;
  const planId = effectivePlan?.planId ?? "free";
  // Paid (or trialing) plans get a visible badge and an amber accent so users can tell they're on Pro.
  const isPaidPlan = planId !== "free" && planId !== "selfhost_community";
  const planName = effectivePlan?.plan?.name ?? PLANS[planId]?.name ?? "Pro";
  const planStatusLine = !effectivePlan
    ? ""
    : effectivePlan.isTrial && effectivePlan.trialEnd
      ? `Trial ends ${new Date(effectivePlan.trialEnd).toLocaleDateString()}`
      : effectivePlan.isPastDue
        ? "Payment past due"
        : effectivePlan.cancelAtPeriodEnd && effectivePlan.periodEnd
          ? `Ends ${new Date(effectivePlan.periodEnd).toLocaleDateString()}`
          : effectivePlan.periodEnd
            ? `Renews ${new Date(effectivePlan.periodEnd).toLocaleDateString()}`
            : "Active";

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Left Sidebar (Skills, Memory, RAG, Settings — separate from Admin Console) */}
      <aside
        className={`relative flex h-screen w-64 shrink-0 flex-col border-r bg-zinc-900/40 ${
          isPaidPlan ? "border-amber-500/20" : "border-zinc-800/80"
        }`}
      >
        {isPaidPlan && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-amber-400 via-orange-400 to-indigo-500" />
        )}
        <div className="shrink-0 border-b border-zinc-800/80 px-5 py-4">
          <BrandLogo size="sm" />
          {isPaidPlan && (
            <span
              className="mt-2 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-amber-400/20 to-orange-500/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300 uppercase ring-1 ring-amber-400/30"
              title={`${planName} plan${planStatusLine ? ` · ${planStatusLine}` : ""}`}
            >
              <Sparkles className="h-3 w-3" />
              {planName}
              {effectivePlan?.isTrial ? " trial" : ""}
            </span>
          )}
          <WorkspaceSwitcher
            me={workspace}
            current={currentWs}
            onPick={(id) => void pickWorkspace(id)}
            onCreateTeam={() => void openCreateTeamWorkspace()}
          />
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = currentTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? "bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/25"
                    : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
          {administeredWs.length === 1 && (
            <button
              type="button"
              onClick={() => navigate(workspaceAdminPath(administeredWs[0]))}
              className="mt-3 flex w-full items-center gap-2.5 rounded-lg border border-indigo-500/25 px-3 py-2 text-sm font-medium text-indigo-300 transition hover:bg-indigo-500/10"
              title={`Open ${workspaceAdminPath(administeredWs[0])}`}
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              Workspace admin
            </button>
          )}
          {administeredWs.length > 1 && (
            <div className="mt-3 space-y-1 rounded-lg border border-indigo-500/25 p-2">
              <div className="flex items-center gap-2 px-1 pb-1 text-[11px] font-medium tracking-wide text-indigo-300/80 uppercase">
                <ShieldCheck className="h-3.5 w-3.5" />
                Admin of {administeredWs.length} workspaces
              </div>
              {administeredWs.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    setSelectedWorkspaceId(w.id);
                    navigate(workspaceAdminPath(w));
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm text-zinc-300 transition hover:bg-indigo-500/10 hover:text-indigo-200"
                  title={`Open ${workspaceAdminPath(w)}`}
                >
                  <span className="truncate">{w.name}</span>
                  <span className="shrink-0 text-[10px] text-zinc-500">{w.role}</span>
                </button>
              ))}
            </div>
          )}
        </nav>

        <div className="shrink-0 space-y-2 border-t border-zinc-800/80 p-3">
          {isPaidPlan && (
            <button
              type="button"
              onClick={() => setActiveTab("settings")}
              className="flex w-full items-center gap-2.5 rounded-lg border border-amber-400/25 bg-gradient-to-r from-amber-400/10 to-orange-500/5 px-3 py-2 text-left transition hover:border-amber-400/40"
              title="Plan & billing"
            >
              <Sparkles className="h-4 w-4 shrink-0 text-amber-300" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-amber-200">{planName} plan</span>
                {planStatusLine && (
                  <span
                    className={`block truncate text-[11px] ${effectivePlan?.isPastDue ? "text-red-300" : "text-zinc-400"}`}
                  >
                    {planStatusLine}
                  </span>
                )}
              </span>
            </button>
          )}
          {planId === "free" && !PLANS.pro.listed && (
            <button
              type="button"
              onClick={() => {
                api.trackEvent("cta_pricing", { plan: "workspace", interval: "monthly", location: "sidebar" });
                setActiveTab("settings");
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-500 px-3 py-2 text-sm font-medium text-white transition hover:bg-indigo-400"
            >
              <Sparkles className="h-4 w-4 shrink-0" />
              Try {PLANS.workspace.name} free
            </button>
          )}
          {planId === "free" && PLANS.pro.listed && (
            <button
              type="button"
              onClick={() => {
                api.trackEvent("cta_pricing", { plan: "pro", interval: "annual" });
                setProCheckoutOpen(true);
                api
                  .getBillingConfig()
                  .then((cfg) => setProFounding(Boolean(cfg.prices.proFounding) && cfg.foundingRemaining > 0))
                  .catch(() => undefined);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-500 px-3 py-2 text-sm font-medium text-white transition hover:bg-indigo-400"
            >
              <Sparkles className="h-4 w-4 shrink-0" />
              Get Pro
            </button>
          )}
          <a
            href="/"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              navigate("/");
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800/60 hover:text-zinc-100"
          >
            <Globe className="h-4 w-4 shrink-0 text-indigo-400" />
            Landing page
          </a>
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800/60 hover:text-zinc-100"
          >
            <LifeBuoy className="h-4 w-4 shrink-0 text-indigo-400" />
            Help &amp; Support
          </button>
          <div className="flex items-center justify-between px-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-zinc-200">
                {workspace.principal.name}
              </div>
              <div className="truncate text-[11px] text-zinc-500">{workspace.principal.email}</div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-6 py-8 lg:px-10">
        <div className="mx-auto max-w-5xl">
          {currentTab === "workspace" && (
            <WorkspaceSection
              workspace={workspace}
              selectedWorkspaceId={selectedWorkspaceId}
              onSelectWorkspace={setSelectedWorkspaceId}
              onOpenAdmin={(ws) => navigate(workspaceAdminPath(ws))}
            />
          )}
          {currentTab !== "settings" && currentTab !== "workspace" && (
            <MemorySection
              mode={currentTab}
              workspace={workspace}
              selectedProjectId={selectedProjectId}
              selectedTeamId={selectedTeamId}
              onSelectProject={setSelectedProjectId}
              onSelectTeam={setSelectedTeamId}
              onJumpToProject={(projectId) => {
                setSelectedProjectId(projectId);
                setActiveTab("project");
              }}
              onWorkspaceRefresh={loadWorkspace}
            />
          )}
          {currentTab === "settings" && (
            <SettingsSection
              workspace={workspace}
              onOpenOnboarding={() => {
                setOnboardingDismissed(false);
                setOnboardingForced(true);
              }}
              onTeamWorkspaceCreated={async (ws) => {
                // Work in the new team workspace and open its Billing tab (trial / subscribe).
                setActiveWorkspace(ws.id);
                setActiveWorkspaceIdState(ws.id);
                setSelectedWorkspaceId(ws.id);
                await loadWorkspace();
                navigate(`${workspaceAdminPath(ws)}?tab=billing`);
              }}
            />
          )}
        </div>
      </main>

      {CheckoutDialog && (
      <CheckoutDialog
        open={proCheckoutOpen}
        onClose={() => setProCheckoutOpen(false)}
        title={`Upgrade to ${PLANS.pro.name}`}
        priceLabel={`$${(((proFounding ? PLANS.pro.pricing?.foundingAnnualCents : null) ?? PLANS.pro.pricing?.annualCents ?? 0) / 100).toLocaleString("en-US")} / year`}
        priceNote={
          proFounding && PLANS.pro.pricing?.foundingAnnualCents
            ? `Founding price, locked while you stay subscribed. Then $${((PLANS.pro.pricing?.annualCents ?? 0) / 100).toLocaleString("en-US")}/yr.`
            : "Billed annually"
        }
        checkout={{ plan: "pro" }}
        onCompleted={() => {
          setActiveTab("settings");
          for (const ms of [3000, 8000]) setTimeout(() => void loadWorkspace(), ms);
        }}
      />
      )}

      <HelpModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        userEmail={workspace.principal.email}
        workspaceId={selectedWorkspaceId || undefined}
      />
    </div>
  );
}
