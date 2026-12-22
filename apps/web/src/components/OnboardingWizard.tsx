import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Plug,
  Radio,
  RefreshCw,
  Sparkles,
  Terminal,
  User,
  X,
} from "lucide-react";
import type { OnboardingFirstCall, OnboardingStatus, WorkspaceSummary } from "@memonix/shared";
import { api, type WorkspaceMe } from "../lib/api";
import { BrandLogo } from "./BrandLogo";
import { isPersonalWorkspace } from "./WorkspacePicker";

type WizardStep = "workspace" | "connect" | "verify";
type HarnessTab = "claude-code" | "cursor" | "codex" | "other";

const HARNESS_TABS: Array<{ id: HarnessTab; label: string; hint: string }> = [
  { id: "claude-code", label: "Claude Code", hint: "Run one command in your terminal, or add .mcp.json" },
  { id: "cursor", label: "Cursor", hint: "Paste into .cursor/mcp.json (project) or ~/.cursor/mcp.json (global)" },
  { id: "codex", label: "Codex", hint: "Add to ~/.codex/config.toml and export your key" },
  { id: "other", label: "Other MCP", hint: "Gemini CLI, Windsurf, Antigravity, or any Streamable HTTP client" },
];

export function OnboardingWizard({
  me,
  initialStatus,
  onWorkspaceCreated,
  onComplete,
}: {
  me: WorkspaceMe;
  initialStatus?: OnboardingStatus;
  onWorkspaceCreated?: (ws: WorkspaceSummary) => Promise<void> | void;
  onComplete: (status: OnboardingStatus) => void;
}) {
  const personalWs = useMemo(
    () => me.workspaces.find((w) => isPersonalWorkspace(me, w)) ?? me.workspaces[0],
    [me],
  );
  const teamWorkspaces = useMemo(
    () => me.workspaces.filter((w) => !isPersonalWorkspace(me, w)),
    [me],
  );

  const [step, setStep] = useState<WizardStep>(
    initialStatus?.firstMcpCall.detected ? "verify" : "workspace",
  );
  const [workspaceMode, setWorkspaceMode] = useState<"personal" | "team">("personal");
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(personalWs?.id ?? "");
  const [selectedWorkspaceName, setSelectedWorkspaceName] = useState<string>(
    personalWs?.name ?? "Personal",
  );
  const [teamName, setTeamName] = useState("");
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [harness, setHarness] = useState<HarnessTab>("claude-code");
  const [token, setToken] = useState<string | null>(null);
  const [tokenPrefix, setTokenPrefix] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [firstCall, setFirstCall] = useState<OnboardingFirstCall>(
    initialStatus?.firstMcpCall ?? {
      detected: false,
      at: null,
      method: null,
      tool: null,
      userAgent: null,
    },
  );
  const [polling, setPolling] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const startedTrackedRef = useRef(false);
  const tokenRequestedRef = useRef(false);
  const detectedTrackedRef = useRef(Boolean(initialStatus?.firstMcpCall.detected));

  const emailVerified = initialStatus?.emailVerified ?? true;
  const mcpUrl = `${window.location.origin}/mcp`;

  // Track wizard opened once
  useEffect(() => {
    if (startedTrackedRef.current) return;
    startedTrackedRef.current = true;
    api.trackOnboardingEvent("onboarding_started", {
      emailVerified,
      workspaceCount: me.workspaces.length,
    });
  }, [emailVerified, me.workspaces.length]);

  // Auto-generate a pre-filled token the first time the user enters Step 2
  useEffect(() => {
    if (step !== "connect") return;
    if (token || tokenRequestedRef.current) return;
    tokenRequestedRef.current = true;
    void generateToken();
  }, [step, token]);

  // Poll request_logs via /api/onboarding/status while waiting on Step 3
  useEffect(() => {
    if (step !== "verify" || firstCall.detected) return;
    let cancelled = false;

    const checkOnce = async () => {
      try {
        setPolling(true);
        const { onboarding } = await api.getOnboardingStatus();
        if (cancelled) return;
        if (onboarding.firstMcpCall.detected) {
          setFirstCall(onboarding.firstMcpCall);
          if (!detectedTrackedRef.current) {
            detectedTrackedRef.current = true;
            api.trackOnboardingEvent("onboarding_first_call_detected", {
              harness,
              workspaceType: workspaceMode,
              method: onboarding.firstMcpCall.method,
              tool: onboarding.firstMcpCall.tool,
            });
          }
        }
      } catch {
        // retry on next tick
      } finally {
        if (!cancelled) setPolling(false);
      }
    };

    void checkOnce();
    const timer = window.setInterval(() => {
      void checkOnce();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, firstCall.detected, harness, workspaceMode]);

  async function generateToken() {
    setCreatingToken(true);
    setTokenError(null);
    try {
      const suffix = new Date().toISOString().slice(0, 10);
      const res = await api.createToken(
        `Onboarding (${suffix})`,
        selectedWorkspaceId || undefined,
      );
      setToken(res.token);
      setTokenPrefix(res.tokenPrefix);
      api.trackOnboardingEvent("onboarding_token_created", {
        workspaceType: workspaceMode,
        workspaceId: selectedWorkspaceId || null,
      });
    } catch (err) {
      setTokenError(
        err instanceof Error ? err.message : "Could not generate an API token right now.",
      );
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleWorkspaceContinue() {
    setWorkspaceError(null);
    if (workspaceMode === "personal") {
      const wsId = personalWs?.id ?? "";
      setSelectedWorkspaceId(wsId);
      setSelectedWorkspaceName(personalWs?.name ?? "Personal");
      api.trackOnboardingEvent("onboarding_workspace_chosen", {
        workspaceType: "personal",
        workspaceId: wsId || null,
      });
      setStep("connect");
      return;
    }

    // Team workspace: either use an existing team workspace if user left input blank, or create new
    const trimmed = teamName.trim();
    if (!trimmed && teamWorkspaces.length > 0) {
      const existing = teamWorkspaces[0];
      setSelectedWorkspaceId(existing.id);
      setSelectedWorkspaceName(existing.name);
      api.trackOnboardingEvent("onboarding_workspace_chosen", {
        workspaceType: "team",
        workspaceId: existing.id,
        created: false,
      });
      setStep("connect");
      return;
    }

    if (trimmed.length < 2) {
      setWorkspaceError("Enter a team or company name (at least 2 characters).");
      return;
    }

    setCreatingWorkspace(true);
    try {
      const { workspace } = await api.createTeamWorkspace(trimmed);
      setSelectedWorkspaceId(workspace.id);
      setSelectedWorkspaceName(workspace.name);
      await onWorkspaceCreated?.(workspace);
      api.trackOnboardingEvent("onboarding_workspace_chosen", {
        workspaceType: "team",
        workspaceId: workspace.id,
        created: true,
      });
      setStep("connect");
    } catch (err) {
      setWorkspaceError(
        err instanceof Error ? err.message : "Could not create the workspace.",
      );
    } finally {
      setCreatingWorkspace(false);
    }
  }

  async function copySnippet(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
      api.trackOnboardingEvent("onboarding_config_copied", {
        harness,
        snippet: id,
        workspaceType: workspaceMode,
      });
    } catch {
      // clipboard blocked
    }
  }

  async function handleManualCheck() {
    setPolling(true);
    try {
      const { onboarding } = await api.getOnboardingStatus();
      if (onboarding.firstMcpCall.detected) {
        setFirstCall(onboarding.firstMcpCall);
        if (!detectedTrackedRef.current) {
          detectedTrackedRef.current = true;
          api.trackOnboardingEvent("onboarding_first_call_detected", {
            harness,
            workspaceType: workspaceMode,
            method: onboarding.firstMcpCall.method,
            tool: onboarding.firstMcpCall.tool,
          });
        }
      }
    } finally {
      setPolling(false);
    }
  }

  async function finish(skipped: boolean) {
    setFinishing(true);
    try {
      const { onboarding } = await api.completeOnboarding({
        skipped,
        harness,
        workspaceType: workspaceMode,
      });
      onComplete(onboarding);
    } catch {
      onComplete({
        emailVerified,
        completed: true,
        completedAt: new Date().toISOString(),
        hasToken: Boolean(token) || Boolean(initialStatus?.hasToken),
        firstMcpCall: firstCall,
        shouldShow: false,
      });
    } finally {
      setFinishing(false);
    }
  }

  const tokenValue = token ?? "YOUR_MEMONIX_API_TOKEN";

  const claudeCliSnippet = `claude mcp add --transport http memonix ${mcpUrl} \\\n  --header "Authorization: Bearer ${tokenValue}"`;
  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        memonix: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${tokenValue}`,
          },
        },
      },
    },
    null,
    2,
  );
  const codexEnvSnippet = `export MEMONIX_API_KEY="${tokenValue}"`;
  const codexTomlSnippet = `[mcp_servers.memonix]\nurl = "${mcpUrl}"\nbearer_token_env_var = "MEMONIX_API_KEY"`;
  const curlTestSnippet = `curl -s ${mcpUrl} \\\n  -H "Authorization: Bearer ${tokenValue}" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

  const steps: Array<{ id: WizardStep; num: number; label: string }> = [
    { id: "workspace", num: 1, label: "Workspace" },
    { id: "connect", num: 2, label: "Connect agent" },
    { id: "verify", num: 3, label: firstCall.detected ? "Connected" : "First MCP call" },
  ];
  const currentIndex = steps.findIndex((s) => s.id === step);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-zinc-800/80 bg-zinc-950/90 px-4 py-3.5 sm:px-6">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <BrandLogo size="sm" />
            <span className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-xs font-medium text-indigo-300">
              Quick Setup
            </span>
          </div>
          <button
            type="button"
            disabled={finishing}
            onClick={() => void finish(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            Skip for now
          </button>
        </div>
      </header>

      <main className="flex-1 px-4 py-8 sm:px-6 sm:py-10">
        <div className="mx-auto max-w-3xl space-y-6">
          {/* Verified badge + Progress Stepper */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>
                {emailVerified ? "Email verified" : "Signed in"} ·{" "}
                <span className="font-medium text-emerald-200">{me.principal.email}</span>
              </span>
            </div>

            <ol className="flex items-center gap-2 text-xs">
              {steps.map((s, idx) => {
                const done = idx < currentIndex || (s.id === "verify" && firstCall.detected);
                const active = s.id === step;
                return (
                  <li key={s.id} className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${
                        done
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                          : active
                            ? "bg-indigo-500 text-white"
                            : "bg-zinc-900 text-zinc-500 border border-zinc-800"
                      }`}
                    >
                      {done ? <Check className="h-3 w-3" /> : s.num}
                    </span>
                    <span
                      className={
                        active
                          ? "font-medium text-white"
                          : done
                            ? "text-zinc-300"
                            : "text-zinc-500"
                      }
                    >
                      {s.label}
                    </span>
                    {idx < steps.length - 1 && (
                      <span className="mx-0.5 h-px w-4 bg-zinc-800" aria-hidden="true" />
                    )}
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Step 1: Workspace Choice */}
          {step === "workspace" && (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8 space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">
                  Where should your agent save memories &amp; skills?
                </h1>
                <p className="mt-1.5 text-sm text-zinc-400">
                  Start solo in your Personal workspace, or create a shared workspace on the Team
                  plan now. You can always add a shared workspace later from Settings.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceMode("personal");
                    setWorkspaceError(null);
                  }}
                  className={`rounded-xl border p-4 text-left transition ${
                    workspaceMode === "personal"
                      ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300">
                      <User className="h-4 w-4" />
                    </span>
                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                      Fastest
                    </span>
                  </div>
                  <div className="mt-3 text-sm font-semibold text-white">Personal workspace</div>
                  <p className="mt-1 text-xs text-zinc-400">
                    Private memory, skills, and sessions across all your coding harnesses. Free
                    plan included.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceMode("team");
                    setWorkspaceError(null);
                  }}
                  className={`rounded-xl border p-4 text-left transition ${
                    workspaceMode === "team"
                      ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300">
                      <Building2 className="h-4 w-4" />
                    </span>
                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                      Team
                    </span>
                  </div>
                  <div className="mt-3 text-sm font-semibold text-white">
                    Create a shared workspace
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">
                    Shared skills, project knowledge, and member invites with role-based access
                    and audit logs.
                  </p>
                </button>
              </div>

              {workspaceMode === "team" && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-4 space-y-3">
                  <label className="block text-xs font-medium text-zinc-300" htmlFor="onb-team-name">
                    Team or company name
                  </label>
                  <input
                    id="onb-team-name"
                    type="text"
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                    placeholder="e.g. Acme Engineering"
                    maxLength={100}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-white outline-none focus:border-indigo-500"
                  />
                  {teamWorkspaces.length > 0 && (
                    <p className="text-xs text-zinc-500">
                      Or leave blank to continue with your existing workspace:{" "}
                      <span className="text-zinc-300">{teamWorkspaces[0].name}</span>.
                    </p>
                  )}
                </div>
              )}

              {workspaceError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  {workspaceError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={creatingWorkspace}
                  onClick={() => void handleWorkspaceContinue()}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
                >
                  {creatingWorkspace ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Creating workspace…
                    </>
                  ) : (
                    <>
                      Continue to MCP setup
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </div>
            </section>
          )}

          {/* Step 2: Copy MCP Config with Pre-filled Token */}
          {step === "connect" && (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-semibold tracking-tight text-white">
                    Connect your coding agent
                  </h1>
                  <p className="mt-1.5 text-sm text-zinc-400">
                    We generated a fresh API token for{" "}
                    <span className="font-medium text-zinc-200">{selectedWorkspaceName}</span> and
                    pre-filled it in your config below.
                  </p>
                </div>
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300">
                  <KeyRound className="h-3.5 w-3.5 text-indigo-400" />
                  {creatingToken ? (
                    <span>Generating token…</span>
                  ) : tokenPrefix ? (
                    <span className="font-mono text-indigo-300">{tokenPrefix}••••</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void generateToken()}
                      className="text-indigo-400 hover:underline"
                    >
                      Generate token
                    </button>
                  )}
                </div>
              </div>

              {tokenError && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  <span>{tokenError}</span>
                  <button
                    type="button"
                    onClick={() => void generateToken()}
                    className="shrink-0 font-medium underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Harness Tabs */}
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2" role="tablist" aria-label="Coding harness">
                  {HARNESS_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={harness === tab.id}
                      onClick={() => setHarness(tab.id)}
                      className={`rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                        harness === tab.id
                          ? "bg-indigo-500 text-white shadow-sm"
                          : "border border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <p className="text-xs text-zinc-400">
                  {HARNESS_TABS.find((t) => t.id === harness)?.hint}
                </p>

                {harness === "claude-code" && (
                  <div className="space-y-3">
                    <SnippetCard
                      id="claude-cli"
                      label="Option A — One-line CLI (recommended)"
                      code={claudeCliSnippet}
                      copiedId={copiedId}
                      onCopy={copySnippet}
                    />
                    <SnippetCard
                      id="claude-json"
                      label="Option B — .mcp.json at repo root"
                      code={jsonSnippet}
                      copiedId={copiedId}
                      onCopy={copySnippet}
                    />
                  </div>
                )}

                {harness === "cursor" && (
                  <SnippetCard
                    id="cursor-json"
                    label=".cursor/mcp.json"
                    code={jsonSnippet}
                    copiedId={copiedId}
                    onCopy={copySnippet}
                  />
                )}

                {harness === "codex" && (
                  <div className="space-y-3">
                    <SnippetCard
                      id="codex-toml"
                      label="1. Add to ~/.codex/config.toml"
                      code={codexTomlSnippet}
                      copiedId={copiedId}
                      onCopy={copySnippet}
                    />
                    <SnippetCard
                      id="codex-env"
                      label="2. Export your API key in your shell"
                      code={codexEnvSnippet}
                      copiedId={copiedId}
                      onCopy={copySnippet}
                    />
                  </div>
                )}

                {harness === "other" && (
                  <SnippetCard
                    id="other-json"
                    label="Streamable HTTP MCP config"
                    code={jsonSnippet}
                    copiedId={copiedId}
                    onCopy={copySnippet}
                  />
                )}

                {/* Quick curl test */}
                <details className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-4 py-3 text-xs text-zinc-400">
                  <summary className="cursor-pointer select-none font-medium text-zinc-300 flex items-center gap-2">
                    <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                    Want to test immediately with curl?
                  </summary>
                  <div className="mt-3">
                    <SnippetCard
                      id="curl-test"
                      label="Terminal test"
                      code={curlTestSnippet}
                      copiedId={copiedId}
                      onCopy={copySnippet}
                    />
                  </div>
                </details>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setStep("workspace")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back
                </button>
                <button
                  type="button"
                  disabled={creatingToken}
                  onClick={() => setStep("verify")}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
                >
                  <Plug className="h-4 w-4" />
                  I&apos;ve pasted it — check connection
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </section>
          )}

          {/* Step 3: Live Waiting for First Call → Success */}
          {step === "verify" && (
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8 space-y-6">
              {!firstCall.detected ? (
                <>
                  <div className="flex flex-col items-center text-center py-4 space-y-4">
                    <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-indigo-500/30 bg-indigo-500/10 text-indigo-300">
                      <Radio className="h-7 w-7 animate-pulse" />
                      <span className="absolute -right-1 -top-1 flex h-3.5 w-3.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-75" />
                        <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-indigo-500" />
                      </span>
                    </div>

                    <div>
                      <h1 className="text-2xl font-semibold tracking-tight text-white">
                        Waiting for your first MCP call…
                      </h1>
                      <p className="mt-1.5 max-w-md text-sm text-zinc-400">
                        Open your agent and run{" "}
                        <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-indigo-300">
                          /mcp
                        </code>{" "}
                        or ask it to check Memonix. This page updates automatically the moment your
                        agent connects.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <Loader2
                        className={`h-3.5 w-3.5 ${polling ? "animate-spin text-indigo-400" : ""}`}
                      />
                      <span>Listening on {mcpUrl}</span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 text-xs text-zinc-400 space-y-2">
                    <div className="font-medium text-zinc-200">Quick tips if nothing appears yet:</div>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>Restart your coding harness after editing its MCP config file.</li>
                      <li>
                        In Cursor, open <em>Settings → MCP</em> and confirm{" "}
                        <code className="text-indigo-300">memonix</code> is enabled.
                      </li>
                      <li>
                        You can also run the <code className="text-indigo-300">curl</code> command
                        from the previous step to verify your token immediately.
                      </li>
                    </ul>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setStep("connect")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Back to config
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={polling}
                        onClick={() => void handleManualCheck()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${polling ? "animate-spin" : ""}`} />
                        Check now
                      </button>
                      <button
                        type="button"
                        disabled={finishing}
                        onClick={() => void finish(true)}
                        className="rounded-lg px-3.5 py-2 text-xs text-zinc-400 hover:text-zinc-200"
                      >
                        Continue to dashboard anyway
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center text-center py-6 space-y-5">
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                    <Sparkles className="h-8 w-8" />
                  </div>

                  <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-white">
                      You&apos;re connected!
                    </h1>
                    <p className="mt-1.5 max-w-md text-sm text-zinc-400">
                      We received your first MCP request. Your AI coding agent can now search and
                      save team memories, skills, docs, and sessions.
                    </p>
                  </div>

                  <div className="w-full max-w-md rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 text-left text-xs space-y-1.5">
                    <div className="flex items-center justify-between text-zinc-400">
                      <span>MCP method</span>
                      <span className="font-mono text-emerald-300">
                        {firstCall.tool
                          ? `tools/call (${firstCall.tool})`
                          : firstCall.method ?? "connected"}
                      </span>
                    </div>
                    {firstCall.at && (
                      <div className="flex items-center justify-between text-zinc-400">
                        <span>Received</span>
                        <span className="text-zinc-200">
                          {new Date(firstCall.at).toLocaleTimeString()}
                        </span>
                      </div>
                    )}
                    {firstCall.userAgent && (
                      <div className="flex items-center justify-between gap-4 text-zinc-400">
                        <span className="shrink-0">Client</span>
                        <span className="truncate font-mono text-zinc-300">
                          {firstCall.userAgent}
                        </span>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={finishing}
                    onClick={() => void finish(false)}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-6 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {finishing ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Opening dashboard…
                      </>
                    ) : (
                      <>
                        Open dashboard
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function SnippetCard({
  id,
  label,
  code,
  copiedId,
  onCopy,
}: {
  id: string;
  label: string;
  code: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
}) {
  const copied = copiedId === id;
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-3.5 py-2">
        <span className="text-[11px] font-medium text-zinc-400">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-800"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs text-indigo-200 leading-relaxed">
        {code}
      </pre>
    </div>
  );
}
