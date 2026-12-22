import { useCallback, useEffect, useState } from "react";
import type {
  MemoryKind,
  MemoryRecord,
  MemoryScope,
  ProjectSummary,
  TeamSummary,
  WorkspaceInviteRecord,
} from "@memonix/shared";
import {
  BookMarked,
  Database,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Lightbulb,
  Mail,
  MessageSquareText,
  Plus,
  RotateCw,
  Search,
  ShieldAlert,
  Sparkles,
  RotateCcw,
  Trash2,
  UserPlus,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { api, type WorkspaceMe } from "../lib/api";
import { RagSection } from "./RagSection";
import { SessionsSection } from "./SessionsSection";
import { SkillsSection } from "./SkillsSection";
import { ToolsSection } from "./ToolsSection";

export type WorkspaceMode = "personal" | "project" | "team" | "harness";
type SubTab = "decisions" | "skills" | "sessions" | "rag" | "tools";
const SUB_TABS: SubTab[] = ["decisions", "skills", "sessions", "rag", "tools"];

/** The open sub-tab lives in the URL (`?view=skills`) so a reload comes back to it. */
function getInitialSubTab(): SubTab {
  if (typeof window === "undefined") return "decisions";
  const view = new URLSearchParams(window.location.search).get("view");
  return SUB_TABS.find((t) => t === view) ?? "decisions";
}

interface MemorySectionProps {
  mode: WorkspaceMode;
  workspace: WorkspaceMe;
  selectedProjectId: string;
  selectedTeamId: string;
  onSelectProject: (projectId: string) => void;
  onSelectTeam: (teamId: string) => void;
  onJumpToProject: (projectId: string) => void;
  onWorkspaceRefresh: () => Promise<void>;
}

const HARNESS_OPTIONS = [
  "all",
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "gemini-cli",
  "windsurf",
  "other",
] as const;

const KIND_STYLES: Record<MemoryKind, string> = {
  decision: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  gotcha: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  fact: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  preference: "bg-sky-500/15 text-sky-300 border-sky-500/30",
};

function inferRepoNameFromUrl(url: string): string | null {
  const m =
    url.match(/github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i) ?? null;
  if (!m) return null;
  const repo = m[2].replace(/\.git$/i, "");
  return `${m[1]}/${repo}`;
}

export function MemorySection({
  mode,
  workspace,
  selectedProjectId,
  selectedTeamId,
  onSelectProject,
  onSelectTeam,
  onJumpToProject,
  onWorkspaceRefresh,
}: MemorySectionProps) {
  const scopeFilter: MemoryScope | undefined =
    mode === "personal"
      ? "private"
      : mode === "project"
        ? "project"
        : mode === "team"
          ? "team"
          : undefined;

  const [subTab, setSubTab] = useState<SubTab>(getInitialSubTab);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if ((params.get("view") ?? "decisions") === subTab) return;
    if (subTab === "decisions") params.delete("view");
    else params.set("view", subTab);
    const qs = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, [subTab]);

  // Leaving the section (Settings, Workspace) drops its sub-tab from the URL.
  useEffect(
    () => () => {
      const params = new URLSearchParams(window.location.search);
      if (!params.has("view")) return;
      params.delete("view");
      const qs = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
    },
    [],
  );
  const [selectedHarness, setSelectedHarness] = useState<string>("all");

  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("");
  const [showDeleted, setShowDeleted] = useState(false);
  const [loading, setLoading] = useState(true);

  // Add decision / memory form
  const [newContent, setNewContent] = useState("");
  const [newKind, setNewKind] = useState<MemoryKind>("decision");
  const [newTags, setNewTags] = useState("");
  const [redactionNotice, setRedactionNotice] = useState<string | null>(null);
  const [autoCreatedNotice, setAutoCreatedNotice] = useState<ProjectSummary[]>([]);

  // Project creation (Project mode)
  const [showNewProject, setShowNewProject] = useState(false);
  const [projName, setProjName] = useState("");
  const [projRepoUrl, setProjRepoUrl] = useState("");
  const [projDesc, setProjDesc] = useState("");

  // Team creation (Team mode)
  const [showNewTeam, setShowNewTeam] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");

  // Add member / invite form (shared for Team and Project modes)
  const [showAddMember, setShowAddMember] = useState(false);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState<"member" | "admin">("member");
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberNotice, setMemberNotice] = useState<string | null>(null);
  const [teamInvites, setTeamInvites] = useState<WorkspaceInviteRecord[]>([]);

  const loadTeamInvites = useCallback(async () => {
    if (mode !== "team" || !selectedTeamId) {
      setTeamInvites([]);
      return;
    }
    try {
      const res = await api.listTeamInvites(selectedTeamId);
      setTeamInvites(res.invites);
    } catch {
      setTeamInvites([]);
    }
  }, [mode, selectedTeamId]);

  useEffect(() => {
    void loadTeamInvites();
  }, [loadTeamInvites]);

  const handleAutoCreatedProjects = useCallback(
    async (projects: ProjectSummary[]) => {
      if (projects.length === 0) return;
      setAutoCreatedNotice(projects);
      await onWorkspaceRefresh();
    },
    [onWorkspaceRefresh],
  );

  const loadData = useCallback(async () => {
    if (mode === "harness") {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.listMemories({
        q: query || undefined,
        scope: scopeFilter ?? "all",
        project: mode === "project" ? selectedProjectId || undefined : undefined,
        team: mode === "team" ? selectedTeamId || undefined : undefined,
        kind: kindFilter || undefined,
        deleted: showDeleted || undefined,
      });
      setMemories(res.memories);
    } finally {
      setLoading(false);
    }
  }, [mode, scopeFilter, query, kindFilter, showDeleted, selectedProjectId, selectedTeamId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    setNewKind("decision");
    setRedactionNotice(null);
    setShowAddMember(false);
    setMemberError(null);
  }, [mode, selectedProjectId, selectedTeamId]);

  async function handleSaveMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!newContent.trim()) return;
    setRedactionNotice(null);
    const saveScope: MemoryScope = scopeFilter ?? "team";

    const res = await api.saveMemory({
      content: newContent.trim(),
      scope: saveScope,
      kind: newKind,
      project: mode === "project" ? selectedProjectId : undefined,
      team: mode === "team" ? selectedTeamId : undefined,
      tags: newTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    });
    if (res.redactionFindings.length > 0) {
      setRedactionNotice(
        `Secrets automatically redacted before sharing: ${res.redactionFindings.join(", ")}`,
      );
    }
    if (res.autoCreatedProjects && res.autoCreatedProjects.length > 0) {
      await handleAutoCreatedProjects(res.autoCreatedProjects);
    }
    setNewContent("");
    setNewTags("");
    await loadData();
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    const inferred = projRepoUrl.trim() ? inferRepoNameFromUrl(projRepoUrl.trim()) : null;
    const finalName = projName.trim() || inferred || "";
    if (!finalName) return;
    const created: ProjectSummary = await api.createProject({
      name: finalName,
      repoUrl: projRepoUrl.trim() || undefined,
      description: projDesc.trim() || undefined,
    });
    setProjName("");
    setProjRepoUrl("");
    setProjDesc("");
    setShowNewProject(false);
    await onWorkspaceRefresh();
    onSelectProject(created.id);
  }

  async function handleCreateTeam(e: React.FormEvent) {
    e.preventDefault();
    if (!newTeamName.trim()) return;
    const created: TeamSummary = await api.createTeam({ name: newTeamName.trim() });
    setNewTeamName("");
    setShowNewTeam(false);
    await onWorkspaceRefresh();
    onSelectTeam(created.id);
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    if (!memberEmail.trim()) return;
    setMemberError(null);
    setMemberNotice(null);
    const targetEmail = memberEmail.trim();
    try {
      if (mode === "team" && selectedTeamId) {
        await api.createTeamInvite(selectedTeamId, {
          email: targetEmail,
          role: memberRole,
        });
        setMemberNotice(`Invitation emailed to ${targetEmail}`);
        await loadTeamInvites();
      } else if (mode === "project" && selectedProjectId) {
        await api.addProjectMember(selectedProjectId, {
          email: targetEmail,
          name: memberName.trim() || undefined,
          role: memberRole,
        });
      }
      setMemberEmail("");
      setMemberName("");
      setMemberRole("member");
      setShowAddMember(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : "Failed to invite person");
    }
  }

  async function handleRemoveMember(userId: string) {
    if (mode === "team" && selectedTeamId) {
      await api.removeTeamMember(selectedTeamId, userId);
      await onWorkspaceRefresh();
    } else if (mode === "project" && selectedProjectId) {
      await api.removeProjectMember(selectedProjectId, userId);
      await onWorkspaceRefresh();
    }
  }

  const activeProject = workspace.projects.find((p) => p.id === selectedProjectId);
  const activeTeam = workspace.teams.find((t) => t.id === selectedTeamId);

  const currentMembers =
    mode === "team"
      ? (activeTeam?.members ?? [])
      : mode === "project"
        ? (activeProject?.members ?? [])
        : [];

  const availableOrgMembers = workspace.members.filter(
    (u) => !currentMembers.some((m) => m.userId === u.id),
  );

  const scopeLabel =
    mode === "personal"
      ? "personal"
      : mode === "project"
        ? activeProject?.name ?? "project"
        : mode === "team"
          ? activeTeam?.name ?? "group"
          : selectedHarness === "all"
            ? "harness"
            : selectedHarness;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-white">
            {mode === "project"
              ? `Projects${activeProject ? ` — ${activeProject.name}` : ""}`
              : mode === "team"
                ? `Group${activeTeam ? ` — ${activeTeam.name}` : ""}`
                : mode === "harness"
                  ? `Harness${selectedHarness !== "all" ? ` — ${selectedHarness}` : ""}`
                  : "Personal"}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            {mode === "project"
              ? "Record project decisions, skills, sessions, RAG docs, and MCP tools. Members added here only get access to this project's resources."
              : mode === "team"
                ? "Shared group decisions, skills, sessions, RAG docs, and MCP tools. Members added here get access to this group's resources."
                : mode === "harness"
                  ? "Captured coding sessions organized by AI coding harness."
                  : "Your private decisions, skills, sessions, personal RAG documents, and MCP tools."}
          </p>
          {mode === "project" && activeProject?.repoUrl && (
            <a
              href={activeProject.repoUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-indigo-300 hover:border-indigo-500/40"
            >
              <GitBranch className="h-3.5 w-3.5" />
              {activeProject.repoUrl}
              <ExternalLink className="h-3 w-3 opacity-70" />
            </a>
          )}
        </div>

        {mode === "project" && (
          <div className="flex items-center gap-2">
            <select
              value={selectedProjectId}
              onChange={(e) => onSelectProject(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500"
            >
              {workspace.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.slug})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowNewProject((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <Plus className="h-4 w-4" />
              New Project
            </button>
          </div>
        )}

        {mode === "team" && (
          <div className="flex items-center gap-2">
            {workspace.teams.length > 0 && (
              <select
                value={selectedTeamId}
                onChange={(e) => onSelectTeam(e.target.value)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500"
              >
                {workspace.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.slug})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => setShowNewTeam((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <Plus className="h-4 w-4" />
              New Group
            </button>
          </div>
        )}
      </div>

      {/* Harness Selector Pills */}
      {mode === "harness" && (
        <div className="flex flex-wrap gap-1.5">
          {HARNESS_OPTIONS.map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => setSelectedHarness(h)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                selectedHarness === h
                  ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {h === "all" ? "All Harnesses" : h}
            </button>
          ))}
        </div>
      )}

      {/* Auto-Created GitHub Project Notice */}
      {autoCreatedNotice.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              Auto-created project from GitHub repo:{" "}
              <strong>{autoCreatedNotice.map((p) => p.name).join(", ")}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const target = autoCreatedNotice[0];
                setAutoCreatedNotice([]);
                if (target) onJumpToProject(target.id);
              }}
              className="rounded-md bg-emerald-500/20 px-2.5 py-1 font-medium text-emerald-200 hover:bg-emerald-500/30"
            >
              Open Project
            </button>
            <button
              type="button"
              onClick={() => setAutoCreatedNotice([])}
              className="text-emerald-400 hover:text-emerald-200"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Create Project Panel */}
      {mode === "project" && showNewProject && (
        <form
          onSubmit={handleCreateProject}
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <FolderGit2 className="h-4 w-4 text-indigo-400" />
            Create Project
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              placeholder="GitHub Repo URL (optional, auto-fills name)"
              value={projRepoUrl}
              onChange={(e) => {
                const val = e.target.value;
                setProjRepoUrl(val);
                if (!projName.trim()) {
                  const inferred = inferRepoNameFromUrl(val);
                  if (inferred) setProjName(inferred);
                }
              }}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
            <input
              type="text"
              required={!projRepoUrl.trim()}
              placeholder="Project name (e.g. Payments Service)"
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
            <input
              type="text"
              placeholder="Short description"
              value={projDesc}
              onChange={(e) => setProjDesc(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewProject(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
            >
              Create Project
            </button>
          </div>
        </form>
      )}

      {/* Create Team Panel */}
      {mode === "team" && showNewTeam && (
        <form
          onSubmit={handleCreateTeam}
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Users className="h-4 w-4 text-indigo-400" />
            Create Group
          </div>
          <div className="flex flex-wrap gap-3">
            <input
              type="text"
              required
              placeholder="Group name (e.g. Frontend, Data Platform, Security)"
              value={newTeamName}
              onChange={(e) => setNewTeamName(e.target.value)}
              className="flex-1 min-w-[220px] rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowNewTeam(false)}
                className="rounded-lg px-3 py-2 text-xs text-zinc-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-400"
              >
                Create Group
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Team or Project Members Strip (with Add / Remove Person) */}
      {((mode === "team" && activeTeam) || (mode === "project" && activeProject)) && (
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-zinc-400">
              <Users className="h-3.5 w-3.5" />
              {mode === "team" ? "Group Members" : "Project Members"} ({currentMembers.length})
              <span className="normal-case font-normal text-zinc-500">
                —{" "}
                {mode === "team"
                  ? "access to this group's skills & resources"
                  : "access only to this project's skills & resources"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddMember((v) => !v);
                setMemberError(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <UserPlus className="h-3.5 w-3.5 text-indigo-400" />
              {mode === "team" ? "Invite Person" : "Add Person"}
            </button>
          </div>

          {memberNotice && (
            <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300">
              <span>{memberNotice}</span>
              <button type="button" onClick={() => setMemberNotice(null)} className="text-emerald-400 hover:text-white">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {showAddMember && (
            <form
              onSubmit={handleAddMember}
              className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3 space-y-2.5"
            >
              {availableOrgMembers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                  <span>Quick pick:</span>
                  {availableOrgMembers.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setMemberEmail(u.email);
                        setMemberName(u.name);
                      }}
                      className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-300 hover:border-indigo-500/40 hover:text-white"
                    >
                      {u.name} ({u.email})
                    </button>
                  ))}
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-4">
                <input
                  type="email"
                  required
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  placeholder="Email (e.g. dev@company.com)"
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500 sm:col-span-2"
                />
                <input
                  type="text"
                  value={memberName}
                  onChange={(e) => setMemberName(e.target.value)}
                  placeholder="Name (for new person)"
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as "member" | "admin")}
                    className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none"
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
                  >
                    {mode === "team" ? "Invite" : "Add"}
                  </button>
                </div>
              </div>
              {memberError && <div className="text-xs text-rose-400">{memberError}</div>}
            </form>
          )}

          <div className="flex flex-wrap gap-2">
            {currentMembers.length === 0 ? (
              <div className="text-xs text-zinc-500">No members added yet.</div>
            ) : (
              currentMembers.map((m) => (
                <div
                  key={m.userId}
                  className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs"
                >
                  <span className="font-medium text-zinc-100">{m.name}</span>
                  <span className="text-zinc-500">{m.email}</span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
                    {m.role}
                  </span>
                  {m.userId !== workspace.principal.userId && (
                    <button
                      type="button"
                      onClick={() => handleRemoveMember(m.userId)}
                      className="text-zinc-600 hover:text-rose-400"
                      title={`Remove ${m.name}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {mode === "team" && teamInvites.some((i) => i.status === "pending" || i.status === "expired") && (
            <div className="space-y-1.5 border-t border-zinc-800/80 pt-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Mail className="h-3 w-3 text-indigo-400" />
                Pending invitations
              </div>
              <div className="flex flex-wrap gap-2">
                {teamInvites
                  .filter((i) => i.status === "pending" || i.status === "expired")
                  .map((inv) => (
                    <div
                      key={inv.id}
                      className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/80 px-2.5 py-1 text-xs"
                    >
                      <span className="text-zinc-200">{inv.email}</span>
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] uppercase text-amber-300">
                        {inv.status}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.resendInvite(inv.id);
                            setMemberNotice(`Invitation resent to ${inv.email}`);
                            await loadTeamInvites();
                          } catch (err) {
                            setMemberError(err instanceof Error ? err.message : "Failed to resend");
                          }
                        }}
                        className="text-zinc-400 hover:text-indigo-300"
                        title="Resend invitation"
                      >
                        <RotateCw className="h-3 w-3" />
                      </button>
                      {inv.status === "pending" && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.revokeInvite(inv.id);
                              setMemberNotice(`Revoked invitation for ${inv.email}`);
                              await loadTeamInvites();
                            } catch (err) {
                              setMemberError(err instanceof Error ? err.message : "Failed to revoke");
                            }
                          }}
                          className="text-zinc-500 hover:text-rose-400"
                          title="Revoke invitation"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Harness Mode: Sessions ONLY */}
      {mode === "harness" ? (
        <SessionsSection
          embedded
          harnessFilter={selectedHarness}
          projects={workspace.projects}
        />
      ) : (
        <>
          {/* Sub-tabs: Decisions | Skills | Sessions | RAG | Tools */}
          <div className="flex items-center gap-1 border-b border-zinc-800/80 pb-px">
            {(
              [
                { id: "decisions", label: "Decisions", icon: Lightbulb },
                { id: "skills", label: "Skills", icon: BookMarked },
                { id: "sessions", label: "Sessions", icon: MessageSquareText },
                { id: "rag", label: "RAG", icon: Database },
                { id: "tools", label: "Tools", icon: Wrench },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSubTab(tab.id)}
                  className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                    active
                      ? "border-indigo-400 text-indigo-300"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Sub-tab 1: Decisions & Memories */}
          {subTab === "decisions" && (
            <div className="space-y-6">
              <form
                onSubmit={handleSaveMemory}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                    Record {scopeLabel} decision
                  </span>
                  <div className="flex items-center gap-2">
                    {(["decision", "gotcha", "fact", "preference"] as MemoryKind[]).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setNewKind(k)}
                        className={`rounded-md border px-2.5 py-1 text-xs capitalize transition ${
                          newKind === k
                            ? KIND_STYLES[k]
                            : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={2}
                  required
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Record a decision, pitfall, or fact (paste a GitHub repo URL to auto-create its project)..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    placeholder="Tags (comma separated, e.g. postgres, auth)"
                    className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Save {newKind === "decision" ? "Decision" : "Memory"}
                  </button>
                </div>
                {redactionNotice && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    {redactionNotice}
                  </div>
                )}
              </form>

              {/* Search & Filter */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={`Hybrid search ${scopeLabel} decisions & memories...`}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
                  />
                </div>
                <select
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
                >
                  <option value="">All kinds</option>
                  <option value="decision">Decisions</option>
                  <option value="gotcha">Gotchas</option>
                  <option value="fact">Facts</option>
                  <option value="preference">Preferences</option>
                </select>
                <button
                  type="button"
                  onClick={() => setShowDeleted((v) => !v)}
                  className={`rounded-lg border px-3 py-2 text-sm outline-none transition ${
                    showDeleted
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                      : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                  title="Deleted memories can be restored"
                >
                  {showDeleted ? "Back to memories" : "Recently deleted"}
                </button>
              </div>

              {/* Memories List */}
              <div className="space-y-2.5">
                {loading ? (
                  <div className="py-10 text-center text-sm text-zinc-500">Loading decisions...</div>
                ) : memories.length === 0 && showDeleted ? (
                  <div className="rounded-xl border border-dashed border-zinc-800 py-10 text-center text-sm text-zinc-500">
                    No deleted {scopeLabel} memories.
                  </div>
                ) : memories.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-800 py-10 text-center text-sm text-zinc-500">
                    No {scopeLabel} decisions yet. Add one above or call{" "}
                    <code className="text-zinc-300">save_memory</code> from any MCP harness.
                  </div>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.id}
                      className="group rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4 transition hover:border-zinc-700"
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${KIND_STYLES[m.kind]}`}
                          >
                            {m.kind}
                          </span>
                          {m.harness && (
                            <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-[11px] text-indigo-300">
                              {m.harness}
                            </span>
                          )}
                          {m.redacted && (
                            <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300">
                              redacted
                            </span>
                          )}
                          {m.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                        {m.deletedAt ? (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.restoreMemory(m.id);
                              await loadData();
                            }}
                            className="flex items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-emerald-500/50 hover:text-emerald-300"
                            title="Restore memory"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Restore
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteMemory(m.id);
                              await loadData();
                            }}
                            className="text-zinc-600 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                            title="Delete memory (restorable from Recently deleted)"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      <p className="text-sm leading-relaxed text-zinc-100 whitespace-pre-wrap">
                        {m.content}
                      </p>
                      <div className="mt-2 text-[11px] text-zinc-500">
                        {m.deletedAt
                          ? `Deleted ${new Date(m.deletedAt).toLocaleString()}`
                          : new Date(m.updatedAt).toLocaleString()}
                        {m.score !== undefined ? ` • hybrid score ${m.score.toFixed(4)}` : ""}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Sub-tab 2: Skills */}
          {subTab === "skills" && (
            <SkillsSection
              embedded
              scopeFilter={scopeFilter}
              projectId={mode === "project" ? selectedProjectId : undefined}
              teamId={mode === "team" ? selectedTeamId : undefined}
              projects={workspace.projects}
              teams={workspace.teams}
              onAutoCreatedProjects={(projects) => {
                void handleAutoCreatedProjects(projects);
              }}
            />
          )}

          {/* Sub-tab 3: Sessions */}
          {subTab === "sessions" && (
            <SessionsSection
              embedded
              scopeFilter={scopeFilter}
              projectId={mode === "project" ? selectedProjectId : undefined}
              teamId={mode === "team" ? selectedTeamId : undefined}
              projects={workspace.projects}
            />
          )}

          {/* Sub-tab 4: RAG */}
          {subTab === "rag" && (
            <RagSection
              embedded
              scopeFilter={scopeFilter}
              projectId={mode === "project" ? selectedProjectId : undefined}
              teamId={mode === "team" ? selectedTeamId : undefined}
              projects={workspace.projects}
              selectedProjectId={selectedProjectId}
            />
          )}

          {/* Sub-tab 5: Tools (MCP Servers & Integrations) */}
          {subTab === "tools" && (
            <ToolsSection
              embedded
              scopeFilter={scopeFilter}
              projectId={mode === "project" ? selectedProjectId : undefined}
              teamId={mode === "team" ? selectedTeamId : undefined}
              scopeLabel={scopeLabel}
            />
          )}
        </>
      )}
    </div>
  );
}
