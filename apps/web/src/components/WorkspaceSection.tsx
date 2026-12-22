import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  SkillRecord,
  WorkspaceInviteRecord,
  WorkspaceRole,
  WorkspaceSessionRecord,
  WorkspaceStats,
  WorkspaceStatsWindow,
  WorkspaceSummary,
} from "@memonix/shared";
import {
  Activity,
  BookMarked,
  Building2,
  Info,
  Mail,
  PenLine,
  Plus,
  RotateCw,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { ApiError, api, type WorkspaceMe } from "../lib/api";

type SkillListItem = Omit<SkillRecord, "content">;

const HARNESS_FILTERS = [
  "all",
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "gemini-cli",
  "windsurf",
  "other",
];

interface WorkspaceSectionProps {
  workspace: WorkspaceMe;
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  /** Opens the workspace admin page (`/<workspace-slug>/admin`). Shown to owners and admins. */
  onOpenAdmin: (workspace: WorkspaceSummary) => void;
}

/** Owners and admins run the workspace from its admin page. */
export function isWorkspaceAdminRole(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Path of a workspace's admin page: `/<slug>/admin`. */
export function workspaceAdminPath(ws: Pick<WorkspaceSummary, "slug" | "id">): string {
  return `/${encodeURIComponent(ws.slug || ws.id)}/admin`;
}

export function ErrorBanner({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
      <span>{message}</span>
      <button type="button" onClick={onDismiss} className="text-rose-300/70 hover:text-rose-200">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50 ${
        checked ? "bg-indigo-500" : "bg-zinc-700"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition ${
          checked ? "translate-x-4" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export function RoleBadge({ role }: { role: string }) {
  if (role === "owner") {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[11px] font-medium text-indigo-300">
        <ShieldCheck className="h-3 w-3" />
        owner
      </span>
    );
  }
  if (role === "admin") {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
        <ShieldCheck className="h-3 w-3" />
        admin
      </span>
    );
  }
  if (role === "viewer") {
    return (
      <span className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">
        viewer
      </span>
    );
  }
  return (
    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
      member
    </span>
  );
}

export function WorkspaceSection({
  workspace,
  selectedWorkspaceId,
  onSelectWorkspace,
  onOpenAdmin,
}: WorkspaceSectionProps) {
  const current: WorkspaceSummary | undefined = workspace.workspaces.find(
    (w) => w.id === selectedWorkspaceId,
  );
  const isAdmin = isWorkspaceAdminRole(current?.role);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-indigo-300" />
            <h2 className="text-2xl font-semibold tracking-tight text-white">
              {current?.name ?? "Workspace"}
            </h2>
            {current && <RoleBadge role={current.role} />}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-zinc-400">
            {current?.description ||
              "Skills your company shares with every member. They reach your harnesses automatically."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {workspace.workspaces.length > 1 && (
            <select
              value={selectedWorkspaceId}
              onChange={(e) => onSelectWorkspace(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
            >
              {workspace.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          )}
          {current && isAdmin && (
            <button
              type="button"
              onClick={() => onOpenAdmin(current)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-400"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Workspace admin
            </button>
          )}
        </div>
      </div>

      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      {!current ? (
        <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-12 text-center text-sm text-zinc-500">
          You are not a member of any workspace yet. Ask a workspace admin to invite you.
        </div>
      ) : (
        <>
          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-4 py-3 text-xs text-zinc-300">
              <span>
                You administer this workspace. Publish skills, manage who can join, and see insights and billing
                on its admin page.
              </span>
              <button
                type="button"
                onClick={() => onOpenAdmin(current)}
                className="font-medium text-indigo-300 hover:text-indigo-200"
              >
                Open {workspaceAdminPath(current)} →
              </button>
            </div>
          )}
          <WorkspaceSkills key={current.id} workspace={current} isAdmin={false} readOnly onError={setError} />
        </>
      )}
    </div>
  );
}

// ── Skills ─────────────────────────────────────────────────────────────────
export function WorkspaceSkills({
  workspace,
  isAdmin,
  readOnly = false,
  onError,
}: {
  workspace: WorkspaceSummary;
  isAdmin: boolean;
  /** Members' view in the app: browse only, no edit and no per-user switch. */
  readOnly?: boolean;
  onError: (msg: string) => void;
}) {
  const [skills, setSkills] = useState<SkillListItem[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<SkillRecord | null>(null);
  const [editor, setEditor] = useState<null | {
    name: string;
    description: string;
    content: string;
    tags: string;
    isNew: boolean;
  }>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listSkills({
        scope: "workspace",
        workspace: workspace.id,
        q: query || undefined,
      });
      setSkills(res.skills);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load skills");
    } finally {
      setLoading(false);
    }
  }, [workspace.id, query, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setExpanded(null);
    setEditor(null);
  }, [workspace.id]);

  async function toggleSkill(skill: SkillListItem, enabled: boolean) {
    setSkills((prev) => prev.map((s) => (s.id === skill.id ? { ...s, disabled: !enabled } : s)));
    try {
      await api.setSkillEnabled(skill.id, enabled);
    } catch (err) {
      // Revert the optimistic update
      setSkills((prev) => prev.map((s) => (s.id === skill.id ? { ...s, disabled: enabled } : s)));
      onError(err instanceof Error ? err.message : "Failed to update skill");
    }
  }

  async function openSkill(skill: SkillListItem) {
    if (expanded?.id === skill.id) {
      setExpanded(null);
      return;
    }
    try {
      const res = await api.getSkill(skill.id);
      setExpanded(res.skill);
      setEditor(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load skill");
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editor) return;
    setSaving(true);
    try {
      const res = await api.upsertSkill({
        name: editor.name.trim(),
        description: editor.description.trim(),
        content: editor.content,
        scope: "workspace",
        workspace: workspace.id,
        tags: editor.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setEditor(null);
      setExpanded(res.skill);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save skill");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(skill: SkillRecord) {
    if (!window.confirm(`Delete "${skill.name}" for everyone in ${workspace.name}?`)) return;
    try {
      await api.deleteSkill(skill.id);
      setExpanded(null);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to delete skill");
    }
  }

  const enabledCount = skills.filter((s) => !s.disabled).length;

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3 text-xs text-zinc-400">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
        {readOnly ? (
          <span>
            Workspace skills are managed by your workspace admins and reach your harnesses via{" "}
            <code className="text-indigo-300">search_skills</code>. You can read them here; only admins can
            change them.
          </span>
        ) : isAdmin ? (
          <span>
            Skills published here reach every member's harnesses via{" "}
            <code className="text-indigo-300">search_skills</code>. Members can't edit or delete them, but they
            can switch a skill off for their own use.
          </span>
        ) : (
          <span>
            Workspace skills are managed by your admins. Switch one off to hide it from your own harnesses. It
            stays available to everyone else and you can turn it back on anytime.
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search workspace skills..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
          />
        </div>
        <span className="text-xs text-zinc-500">
          {readOnly
            ? `${skills.length} skill${skills.length === 1 ? "" : "s"}`
            : `${enabledCount} of ${skills.length} enabled for you`}
        </span>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setExpanded(null);
              setEditor({ name: "", description: "", content: "", tags: "", isNew: true });
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            New workspace skill
          </button>
        )}
      </div>

      {editor && (
        <form onSubmit={handleSave} className="space-y-3 rounded-xl border border-indigo-500/30 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              {editor.isNew ? "Publish a workspace skill" : `Edit ${editor.name}`}
            </h3>
            <button type="button" onClick={() => setEditor(null)} className="text-zinc-500 hover:text-zinc-200">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              value={editor.name}
              disabled={!editor.isNew}
              onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              placeholder="Skill name (e.g. release-checklist)"
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500 disabled:opacity-60"
              required
              minLength={2}
            />
            <input
              value={editor.tags}
              onChange={(e) => setEditor({ ...editor, tags: e.target.value })}
              placeholder="Tags (comma separated)"
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </div>
          <input
            value={editor.description}
            onChange={(e) => setEditor({ ...editor, description: e.target.value })}
            placeholder="One-line description shown in search results"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            required
            minLength={4}
          />
          <textarea
            value={editor.content}
            onChange={(e) => setEditor({ ...editor, content: e.target.value })}
            placeholder="Verbatim SKILL.md instructions..."
            rows={10}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
            required
            minLength={10}
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
            >
              {saving ? "Saving..." : editor.isNew ? "Publish to workspace" : "Save new version"}
            </button>
          </div>
        </form>
      )}

      {loading && skills.length === 0 ? (
        <div className="py-10 text-center text-sm text-zinc-500">Loading skills...</div>
      ) : skills.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-sm text-zinc-500">
          {isAdmin
            ? "No workspace skills yet. Publish one to share it with every member."
            : "Your admins haven't published any workspace skills yet."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {skills.map((s) => {
            const open = expanded?.id === s.id;
            const enabled = !s.disabled;
            return (
              <div
                key={s.id}
                className={`rounded-xl border transition ${
                  open ? "border-indigo-500/40 bg-zinc-900/70" : "border-zinc-800/80 bg-zinc-900/50"
                } ${enabled ? "" : "opacity-70"}`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => void openSkill(s)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void openSkill(s);
                  }}
                  className="flex cursor-pointer items-start justify-between gap-4 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{s.name}</span>
                      <span className="text-[11px] text-zinc-500">v{s.version}</span>
                      {!enabled && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
                          off for you
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-zinc-400">{s.description}</p>
                    {s.tags.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {s.tags.map((t) => (
                          <span key={t} className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {!readOnly && (
                    <div className="flex items-center gap-2 pt-0.5">
                      <span className="text-[11px] text-zinc-500">{enabled ? "Enabled" : "Disabled"}</span>
                      <Toggle
                        checked={enabled}
                        onChange={(next) => void toggleSkill(s, next)}
                        label={enabled ? "Disable for my harnesses" : "Enable for my harnesses"}
                      />
                    </div>
                  )}
                </div>
                {open && expanded && (
                  <div className="space-y-3 border-t border-zinc-800 px-4 pt-3 pb-4">
                    {isAdmin && (
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setEditor({
                              name: expanded.name,
                              description: expanded.description,
                              content: expanded.content,
                              tags: expanded.tags.join(", "),
                              isNew: false,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
                        >
                          <PenLine className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(expanded)}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    )}
                    <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
                      {expanded.content}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Members ────────────────────────────────────────────────────────────────
export function WorkspaceMembers({
  workspace,
  isAdmin,
  currentUserId,
  onChanged,
  onError,
  onAddSeats,
}: {
  workspace: WorkspaceSummary;
  isAdmin: boolean;
  currentUserId: string;
  onChanged: () => Promise<void>;
  onError: (msg: string) => void;
  /** Opens the billing card (seat stepper) when an invite hits the seat limit. */
  onAddSeats?: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("member");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [seatPrompt, setSeatPrompt] = useState<string | null>(null);
  const [invites, setInvites] = useState<WorkspaceInviteRecord[]>([]);
  const members = workspace.members ?? [];

  const loadInvites = useCallback(async () => {
    if (!isAdmin) {
      setInvites([]);
      return;
    }
    try {
      const res = await api.listWorkspaceInvites(workspace.id);
      setInvites(res.invites);
    } catch {
      // ignore if user lost admin role
    }
  }, [isAdmin, workspace.id]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  async function run(action: () => Promise<unknown>, successMsg?: string) {
    setBusy(true);
    setNotice(null);
    setSeatPrompt(null);
    try {
      await action();
      await Promise.all([onChanged(), loadInvites()]);
      if (successMsg) setNotice(successMsg);
    } catch (err) {
      // Seat limit (402): offer the seat stepper on the billing card instead of a bare error.
      if (err instanceof ApiError && err.status === 402 && err.data.resource === "workspace_seats") {
        setSeatPrompt(err.message.replace(/\s*Upgrade or add seats at \S+\.?$/, ""));
        return;
      }
      onError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {isAdmin && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const targetEmail = email.trim();
            if (!targetEmail) return;
            void run(async () => {
              await api.createWorkspaceInvite(workspace.id, {
                email: targetEmail,
                role,
              });
              setEmail("");
              setRole("member");
            }, `Invitation emailed to ${targetEmail}`);
          }}
          className="grid gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:grid-cols-[1fr_auto_auto]"
        >
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@company.com"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            required
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as WorkspaceRole)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 outline-none"
          >
            <option value="viewer">Viewer</option>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
          >
            <UserPlus className="h-4 w-4" />
            Send invite
          </button>
        </form>
      )}

      {seatPrompt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <span>{seatPrompt} Pending invites count as seats.</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onAddSeats
                  ? onAddSeats()
                  : document.getElementById("workspace-billing")?.scrollIntoView({ behavior: "smooth", block: "start" })
              }
              className="rounded-md bg-amber-500/20 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-500/30"
            >
              Add seats
            </button>
            <button type="button" aria-label="Dismiss" onClick={() => setSeatPrompt(null)} className="text-amber-300 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-400 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-zinc-800">
        <table className="w-full text-sm">
          <thead className="bg-zinc-900/80 text-left text-xs text-zinc-500">
            <tr>
              <th className="px-4 py-2 font-medium">Member</th>
              <th className="px-4 py-2 font-medium">Role</th>
              {isAdmin && <th className="px-4 py-2 text-right font-medium">Manage</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/80">
            {members.map((m) => (
              <tr key={m.userId} className="bg-zinc-900/30">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-zinc-100">
                    {m.name}
                    {m.userId === currentUserId && <span className="ml-1.5 text-xs text-zinc-500">(you)</span>}
                  </div>
                  <div className="text-xs text-zinc-500">{m.email}</div>
                </td>
                <td className="px-4 py-2.5">
                  {isAdmin ? (
                    <select
                      value={m.role}
                      disabled={busy}
                      onChange={(e) =>
                        void run(() =>
                          api.setWorkspaceMemberRole(workspace.id, m.userId, e.target.value as WorkspaceRole),
                        )
                      }
                      className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                      {(workspace.role === "owner" || m.role === "owner") && (
                        <option value="owner">Owner</option>
                      )}
                    </select>
                  ) : (
                    <RoleBadge role={m.role} />
                  )}
                </td>
                {isAdmin && (
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Remove ${m.name} from ${workspace.name}?`)) {
                          void run(() => api.removeWorkspaceMember(workspace.id, m.userId));
                        }
                      }}
                      className="rounded-md p-1.5 text-zinc-500 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                      title="Remove from workspace"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && invites.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
            <Mail className="h-3.5 w-3.5 text-indigo-400" />
            Invitations ({invites.filter((i) => i.status === "pending").length} pending
            {invites.some((i) => i.status === "pending_approval") &&
              `, ${invites.filter((i) => i.status === "pending_approval").length} awaiting approval`}
            )
          </div>
          <div className="overflow-hidden rounded-xl border border-zinc-800">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900/80 text-left text-xs text-zinc-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Email</th>
                  <th className="px-4 py-2 font-medium">Role</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {invites.map((inv) => (
                  <tr key={inv.id} className="bg-zinc-900/30">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-zinc-200">{inv.email}</div>
                      <div className="text-[11px] text-zinc-500">
                        {inv.status === "pending"
                          ? `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`
                          : `Sent ${new Date(inv.createdAt).toLocaleDateString()}`}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <RoleBadge role={inv.role} />
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${
                          inv.status === "pending" || inv.status === "pending_approval"
                            ? "bg-amber-500/15 text-amber-300"
                            : inv.status === "accepted"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {inv.status.replace("_", " ")}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        {inv.status === "pending_approval" && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void run(() => api.approveInvite(inv.id), `Approved ${inv.email}`)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void run(() => api.rejectInvite(inv.id), `Rejected ${inv.email}`)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {(inv.status === "pending" || inv.status === "expired") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void run(
                                () => api.resendInvite(inv.id),
                                `Invitation resent to ${inv.email}`,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 hover:border-indigo-500/40 hover:text-white disabled:opacity-50"
                            title="Resend invitation email"
                          >
                            <RotateCw className="h-3 w-3" />
                            Resend
                          </button>
                        )}
                        {inv.status === "pending" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void run(
                                () => api.revokeInvite(inv.id),
                                `Revoked invitation for ${inv.email}`,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                            title="Revoke invitation"
                          >
                            <X className="h-3 w-3" />
                            Revoke
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sessions (admin oversight) ─────────────────────────────────────────────
export function WorkspaceSessions({
  workspace,
  onError,
}: {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}) {
  const [sessions, setSessions] = useState<WorkspaceSessionRecord[]>([]);
  const [query, setQuery] = useState("");
  const [harness, setHarness] = useState("all");
  const [member, setMember] = useState("");
  const [selected, setSelected] = useState<WorkspaceSessionRecord | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWorkspaceSessions(workspace.id, {
        q: query || undefined,
        harness: harness === "all" ? undefined : harness,
        member: member || undefined,
      });
      setSessions(res.sessions);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load sessions");
    } finally {
      setLoading(false);
    }
  }, [workspace.id, query, harness, member, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openSession(s: WorkspaceSessionRecord) {
    try {
      const res = await api.getWorkspaceSession(workspace.id, s.id);
      setSelected(res.session);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load session");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-xs text-amber-200/80">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          Sessions members share with a project, group or the workspace are listed here. Private sessions stay
          private: admins only see them as counts in Insights. Secrets are redacted before storage.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search titles, summaries, transcripts..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500"
          />
        </div>
        <select
          value={member}
          onChange={(e) => setMember(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
        >
          <option value="">All members</option>
          {(workspace.members ?? []).map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </select>
        <select
          value={harness}
          onChange={(e) => setHarness(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none"
        >
          {HARNESS_FILTERS.map((h) => (
            <option key={h} value={h}>
              {h === "all" ? "All harnesses" : h}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-2.5 lg:col-span-2">
          {loading && sessions.length === 0 ? (
            <div className="py-10 text-center text-sm text-zinc-500">Loading sessions...</div>
          ) : sessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-sm text-zinc-500">
              No sessions match these filters.
            </div>
          ) : (
            sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => void openSession(s)}
                className={`w-full rounded-xl border p-4 text-left transition ${
                  selected?.id === s.id
                    ? "border-indigo-500/50 bg-indigo-500/10"
                    : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                    {s.harness}
                  </span>
                  <span className="text-[11px] text-zinc-500">{s.scope}</span>
                </div>
                <div className="mt-2 text-sm font-medium text-white">{s.title}</div>
                <p className="mt-1 line-clamp-2 text-xs text-zinc-400">{s.summary}</p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
                  <span>{s.ownerName}</span>
                  <span>{new Date(s.updatedAt).toLocaleString()}</span>
                </div>
              </button>
            ))
          )}
        </div>
        <div className="lg:col-span-3">
          {selected ? (
            <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <div>
                <h3 className="text-lg font-semibold text-white">{selected.title}</h3>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                  <span>
                    {selected.ownerName} · {selected.ownerEmail}
                  </span>
                  <span>•</span>
                  <span>{selected.harness}</span>
                  <span>•</span>
                  <span className="font-mono">{selected.sessionId}</span>
                  {selected.redacted && (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                      <ShieldCheck className="h-3 w-3" />
                      secrets redacted
                    </span>
                  )}
                </div>
              </div>
              {selected.summary && (
                <div>
                  <div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">Summary</div>
                  <p className="text-sm text-zinc-200">{selected.summary}</p>
                </div>
              )}
              <div>
                <div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">Transcript</div>
                <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
                  {selected.transcript || "(empty)"}
                </pre>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-16 text-center text-sm text-zinc-500">
              Select a session to read its summary and transcript.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Insights (admin stats) ─────────────────────────────────────────────────
function StatCard({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-white">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-zinc-500">{hint}</div>}
    </div>
  );
}

export function WorkspaceInsights({
  workspace,
  onError,
}: {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}) {
  const [statsWindow, setStatsWindow] = useState<WorkspaceStatsWindow>("30d");
  const [stats, setStats] = useState<WorkspaceStats | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .workspaceStats(workspace.id, statsWindow)
      .then((s) => {
        if (!cancelled) setStats(s);
      })
      .catch((err) => onError(err instanceof Error ? err.message : "Failed to load stats"));
    return () => {
      cancelled = true;
    };
  }, [workspace.id, statsWindow, onError]);

  const maxDaily = useMemo(
    () => Math.max(1, ...(stats?.daily ?? []).map((d) => Math.max(d.sessions, d.mcpCalls))),
    [stats],
  );
  const maxHarness = useMemo(
    () => Math.max(1, ...(stats?.harnessBreakdown ?? []).map((h) => h.sessions)),
    [stats],
  );

  if (!stats) {
    return <div className="py-10 text-center text-sm text-zinc-500">Loading insights...</div>;
  }

  const t = stats.totals;
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-zinc-400">
          <Activity className="h-4 w-4 text-indigo-300" />
          Activity in the last {statsWindow.replace("d", " days")}
        </div>
        <div className="flex rounded-lg border border-zinc-800 p-0.5">
          {(["7d", "30d", "90d"] as WorkspaceStatsWindow[]).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setStatsWindow(w)}
              className={`rounded-md px-3 py-1 text-xs font-medium ${
                statsWindow === w ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Members" value={t.members} hint={`${t.admins} admin${t.admins === 1 ? "" : "s"}`} />
        <StatCard label="Active members" value={t.activeMembers} hint="logged a session" />
        <StatCard label="Sessions" value={t.sessionsInWindow} hint={`${t.sessions} all-time`} />
        <StatCard label="MCP calls" value={t.mcpCallsInWindow} hint="by workspace members" />
        <StatCard label="Workspace skills" value={t.skills} />
        <StatCard label="Workspace memories" value={t.memories} />
        <StatCard label="Workspace docs" value={t.documents} />
        <StatCard label="Workspace tools" value={t.tools} />
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Daily activity</h3>
          <div className="flex items-center gap-3 text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-sm bg-indigo-400" /> Sessions
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-sm bg-emerald-400/70" /> MCP calls
            </span>
          </div>
        </div>
        <div className="flex h-36 items-end gap-[2px]">
          {stats.daily.map((d) => (
            <div
              key={d.day}
              className="group relative flex h-full flex-1 items-end gap-[1px]"
              title={`${d.day}: ${d.sessions} sessions, ${d.mcpCalls} MCP calls`}
            >
              <div
                className="flex-1 rounded-t-sm bg-indigo-400"
                style={{ height: `${(d.sessions / maxDaily) * 100}%`, minHeight: d.sessions ? 2 : 0 }}
              />
              <div
                className="flex-1 rounded-t-sm bg-emerald-400/70"
                style={{ height: `${(d.mcpCalls / maxDaily) * 100}%`, minHeight: d.mcpCalls ? 2 : 0 }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-zinc-500">
          <span>{stats.daily[0]?.day}</span>
          <span>{stats.daily[stats.daily.length - 1]?.day}</span>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 lg:col-span-2">
          <h3 className="mb-3 text-sm font-semibold text-white">Member activity</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="pb-2 font-medium">Member</th>
                <th className="pb-2 text-right font-medium">Sessions</th>
                <th className="pb-2 text-right font-medium">MCP calls</th>
                <th className="pb-2 text-right font-medium">Last session</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {stats.memberActivity.map((m) => (
                <tr key={m.userId}>
                  <td className="py-2">
                    <div className="flex items-center gap-1.5 text-zinc-100">
                      {m.name}
                      {(m.role === "owner" || m.role === "admin") && (
                        <ShieldCheck className="h-3 w-3 text-amber-300" />
                      )}
                    </div>
                    <div className="text-xs text-zinc-500">{m.email}</div>
                  </td>
                  <td className="py-2 text-right tabular-nums text-zinc-200">
                    {m.sessionsInWindow}
                    <span className="ml-1 text-xs text-zinc-500">/ {m.sessions}</span>
                  </td>
                  <td className="py-2 text-right tabular-nums text-zinc-200">{m.mcpCallsInWindow}</td>
                  <td className="py-2 text-right text-xs text-zinc-400">
                    {m.lastSessionAt ? new Date(m.lastSessionAt).toLocaleDateString() : "never"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-6">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="mb-3 text-sm font-semibold text-white">Harnesses</h3>
            {stats.harnessBreakdown.length === 0 ? (
              <p className="text-xs text-zinc-500">No sessions in this window.</p>
            ) : (
              <div className="space-y-2">
                {stats.harnessBreakdown.map((h) => (
                  <div key={h.harness}>
                    <div className="flex justify-between text-xs text-zinc-300">
                      <span>{h.harness}</span>
                      <span className="tabular-nums">{h.sessions}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-zinc-800">
                      <div
                        className="h-1.5 rounded-full bg-indigo-400"
                        style={{ width: `${(h.sessions / maxHarness) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="mb-1 text-sm font-semibold text-white">Skill adoption</h3>
            <p className="mb-3 text-[11px] text-zinc-500">Members who switched each workspace skill off.</p>
            {stats.skillAdoption.length === 0 ? (
              <p className="text-xs text-zinc-500">No workspace skills yet.</p>
            ) : (
              <div className="space-y-1.5">
                {stats.skillAdoption.map((s) => (
                  <div key={s.skillId} className="flex items-center justify-between text-xs">
                    <span className="truncate text-zinc-300">{s.name}</span>
                    <span
                      className={`tabular-nums ${s.disabledBy > 0 ? "text-amber-300" : "text-zinc-500"}`}
                    >
                      {s.disabledBy} off · {Math.max(0, t.members - s.disabledBy)} on
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
