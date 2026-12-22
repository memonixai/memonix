import { useCallback, useEffect, useState } from "react";
import type {
  WorkspaceDefaultRole,
  WorkspaceInvitePolicy,
  WorkspaceRetentionSettings,
  WorkspaceSummary,
} from "@memonix/shared";
import {
  AlertTriangle,
  AtSign,
  Clock,
  Settings,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import { api } from "../lib/api";

interface WorkspaceAdminSettingsTabProps {
  workspace: WorkspaceSummary;
  currentUserId: string;
  onRefresh: () => Promise<void>;
  onSlugChanged: (newSlug: string) => void;
  onDeleted: () => void;
  onError: (msg: string) => void;
}

export function WorkspaceAdminSettingsTab({
  workspace,
  currentUserId,
  onRefresh,
  onSlugChanged,
  onDeleted,
  onError,
}: WorkspaceAdminSettingsTabProps) {
  const isOwner = workspace.role === "owner";

  // General settings
  const [name, setName] = useState(workspace.name);
  const [slug, setSlug] = useState(workspace.slug);
  const [description, setDescription] = useState(workspace.description ?? "");
  const [defaultRole, setDefaultRole] = useState<WorkspaceDefaultRole>(
    workspace.defaultRole ?? "member",
  );
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [generalNotice, setGeneralNotice] = useState<string | null>(null);

  // Retention
  const [retention, setRetention] = useState<WorkspaceRetentionSettings | null>(null);
  const [retentionMode, setRetentionMode] = useState<"indefinite" | "days">("indefinite");
  const [retentionDays, setRetentionDays] = useState("90");
  const [savingRetention, setSavingRetention] = useState(false);
  const [retentionNotice, setRetentionNotice] = useState<string | null>(null);

  // Danger zone
  const [transferUserId, setTransferUserId] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setName(workspace.name);
    setSlug(workspace.slug);
    setDescription(workspace.description ?? "");
    setDefaultRole(workspace.defaultRole ?? "member");
  }, [workspace]);

  const loadRetention = useCallback(async () => {
    try {
      const res = await api.getWorkspaceRetention(workspace.id);
      setRetention(res.retention);
      if (res.retention.configuredDays === null) {
        setRetentionMode("indefinite");
      } else {
        setRetentionMode("days");
        setRetentionDays(String(res.retention.configuredDays));
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load retention settings");
    }
  }, [workspace.id, onError]);

  useEffect(() => {
    void loadRetention();
  }, [loadRetention]);

  async function handleSaveGeneral(e: React.FormEvent) {
    e.preventDefault();
    setSavingGeneral(true);
    setGeneralNotice(null);
    try {
      const res = await api.updateWorkspace(workspace.id, {
        name: name.trim(),
        slug: slug.trim(),
        description: description.trim() || null,
        defaultRole,
      });
      await onRefresh();
      if (res.workspace.slug !== workspace.slug) {
        onSlugChanged(res.workspace.slug);
      }
      setGeneralNotice("Workspace settings saved.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save workspace settings");
    } finally {
      setSavingGeneral(false);
    }
  }

  async function handleSaveRetention(e: React.FormEvent) {
    e.preventDefault();
    setSavingRetention(true);
    setRetentionNotice(null);
    try {
      const nextDays = retentionMode === "indefinite" ? null : Number(retentionDays);
      if (retentionMode === "days" && (!Number.isInteger(nextDays) || (nextDays ?? 0) < 1)) {
        onError("Retention days must be a whole number between 1 and 3650.");
        setSavingRetention(false);
        return;
      }
      const res = await api.updateWorkspaceRetention(workspace.id, nextDays);
      setRetention(res.retention);
      setRetentionNotice(
        nextDays === null
          ? "Session retention set to indefinite."
          : `Session retention set to ${nextDays} days.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update retention policy");
    } finally {
      setSavingRetention(false);
    }
  }

  async function handleTransferOwnership(e: React.FormEvent) {
    e.preventDefault();
    if (!transferUserId) return;
    const target = (workspace.members ?? []).find((m) => m.userId === transferUserId);
    if (
      !window.confirm(
        `Transfer ownership of "${workspace.name}" to ${target?.name ?? target?.email ?? transferUserId}? You will become an admin.`,
      )
    ) {
      return;
    }
    setTransferring(true);
    setTransferNotice(null);
    try {
      await api.transferWorkspaceOwnership(workspace.id, transferUserId);
      setTransferUserId("");
      setTransferNotice("Workspace ownership transferred.");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to transfer ownership");
    } finally {
      setTransferring(false);
    }
  }

  async function handleDeleteWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (deleteConfirm.trim() !== workspace.name) return;
    setDeleting(true);
    try {
      await api.deleteWorkspace(workspace.id);
      await onRefresh();
      onDeleted();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to delete workspace");
    } finally {
      setDeleting(false);
    }
  }

  const transferableMembers = (workspace.members ?? []).filter(
    (m) => m.userId !== currentUserId && m.role !== "owner",
  );

  return (
    <div className="space-y-6">
      {/* General Settings */}
      <form
        onSubmit={handleSaveGeneral}
        className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
      >
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Settings className="h-4 w-4 text-indigo-300" />
            General Settings
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            Workspace name, URL slug, description, and default role for newly joined members.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-zinc-300">Workspace name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              minLength={2}
              maxLength={100}
              required
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium text-zinc-300">Slug (URL identifier)</span>
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              minLength={2}
              maxLength={60}
              required
              disabled={workspace.slug === "personal"}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-indigo-500 disabled:opacity-60"
            />
          </label>
        </div>

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-zinc-300">Description</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={400}
            placeholder="Optional short description"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
          />
        </label>

        <label className="block max-w-xs space-y-1 text-xs">
          <span className="font-medium text-zinc-300">Default role for new members</span>
          <select
            value={defaultRole}
            onChange={(e) => setDefaultRole(e.target.value as WorkspaceDefaultRole)}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
          >
            <option value="member">Member (read + contribute)</option>
            <option value="viewer">Viewer (read-only)</option>
          </select>
        </label>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={savingGeneral}
            className="rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
          >
            {savingGeneral ? "Saving..." : "Save changes"}
          </button>
          {generalNotice && <span className="text-xs text-emerald-300">{generalNotice}</span>}
        </div>
      </form>

      {/* Invite Policy */}
      <JoinPolicyCard key={workspace.id} workspace={workspace} onError={onError} />

      {/* Session Retention */}
      <form
        onSubmit={handleSaveRetention}
        className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
      >
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Clock className="h-4 w-4 text-indigo-300" />
            Session Retention
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            Controls how long shared agent sessions are retained before automatic cleanup.
          </p>
        </div>

        {!retention ? (
          <div className="text-xs text-zinc-500">Loading retention policy...</div>
        ) : (
          <>
            <div className="text-xs text-zinc-300">
              Current effective retention:{" "}
              <span className="font-medium text-white">
                {retention.effectiveDays === null
                  ? "Indefinite"
                  : `${retention.effectiveDays} days`}
              </span>{" "}
              (plan: <span className="uppercase">{retention.planId}</span>)
            </div>

            {retention.adminConfigurable ? (
              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={retentionMode}
                  onChange={(e) => setRetentionMode(e.target.value as "indefinite" | "days")}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                >
                  <option value="indefinite">Indefinite</option>
                  <option value="days">Custom number of days</option>
                </select>
                {retentionMode === "days" && (
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                    className="w-28 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                  />
                )}
                <button
                  type="submit"
                  disabled={savingRetention}
                  className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
                >
                  {savingRetention ? "Saving..." : "Update retention"}
                </button>
                {retentionNotice && (
                  <span className="text-xs text-emerald-300">{retentionNotice}</span>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                Custom retention periods are available on the Workspace and Self-Hosted plans.
              </p>
            )}
          </>
        )}
      </form>

      {/* Danger Zone */}
      <div className="space-y-5 rounded-xl border border-rose-500/30 bg-rose-950/10 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-300">
            <AlertTriangle className="h-4 w-4" />
            Danger Zone
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            {isOwner
              ? "Sensitive workspace actions. Ownership transfer and deletion are recorded in the audit log."
              : "Only workspace owners can transfer ownership or delete this workspace."}
          </p>
        </div>

        {isOwner && (
          <>
            <form
              onSubmit={handleTransferOwnership}
              className="space-y-2 border-t border-rose-500/20 pt-4"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                <UserCheck className="h-3.5 w-3.5 text-amber-300" />
                Transfer workspace ownership
              </div>
              <p className="text-xs text-zinc-500">
                Assign another member as the workspace owner. Your role will change to admin.
              </p>
              {transferableMembers.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  Invite at least one other member before transferring ownership.
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <select
                    value={transferUserId}
                    onChange={(e) => setTransferUserId(e.target.value)}
                    className="min-w-[220px] rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                  >
                    <option value="">Select a member...</option>
                    {transferableMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name} ({m.email}) — {m.role}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={!transferUserId || transferring}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {transferring ? "Transferring..." : "Transfer ownership"}
                  </button>
                  {transferNotice && (
                    <span className="text-xs text-emerald-300">{transferNotice}</span>
                  )}
                </div>
              )}
            </form>

            <form
              onSubmit={handleDeleteWorkspace}
              className="space-y-2 border-t border-rose-500/20 pt-4"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-rose-300">
                <Trash2 className="h-3.5 w-3.5" />
                Delete workspace
              </div>
              <p className="text-xs text-zinc-500">
                Type <span className="font-mono text-zinc-300">{workspace.name}</span> to confirm.
                Workspace-scoped items will be demoted to private scope for their authors.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  placeholder={workspace.name}
                  className="min-w-[220px] rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white outline-none focus:border-rose-500"
                />
                <button
                  type="submit"
                  disabled={deleteConfirm.trim() !== workspace.name || deleting}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                >
                  {deleting ? "Deleting..." : "Delete workspace"}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

// ── Who can join: allowed domains (aliases) and addresses ──────────────────

function ChipList({
  items,
  onRemove,
  empty,
}: {
  items: string[];
  onRemove: (item: string) => void;
  empty: string;
}) {
  if (items.length === 0) return <p className="text-xs text-zinc-500">{empty}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span
          key={item}
          className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
        >
          {item}
          <button
            type="button"
            aria-label={`Remove ${item}`}
            onClick={() => onRemove(item)}
            className="text-zinc-500 hover:text-rose-300"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

export function JoinPolicyCard({
  workspace,
  onError,
}: {
  workspace: WorkspaceSummary;
  onError: (msg: string) => void;
}) {
  const [policy, setPolicy] = useState<WorkspaceInvitePolicy | null>(null);
  const [domainInput, setDomainInput] = useState("");
  const [addressInput, setAddressInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.getWorkspaceInvitePolicy(workspace.id);
      setPolicy(res.policy);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load join policy");
    }
  }, [workspace.id, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Partial<WorkspaceInvitePolicy>, message: string) {
    setSaving(true);
    setNotice(null);
    try {
      const res = await api.updateWorkspaceInvitePolicy(workspace.id, patch);
      setPolicy(res.policy);
      setNotice(message);
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update join policy");
      return false;
    } finally {
      setSaving(false);
    }
  }

  if (!policy) {
    return <div className="py-6 text-center text-sm text-zinc-500">Loading join policy...</div>;
  }

  const open = policy.allowedDomains.length === 0 && policy.allowedEmails.length === 0;

  return (
    <div className="space-y-5 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
          <AtSign className="h-4 w-4 text-indigo-300" />
          Who can join {workspace.name}
        </h3>
        <p className="mt-1 text-xs text-zinc-400">
          {open
            ? "No restriction yet: admins can invite any email address. Add your company domains (and their aliases) to lock it down."
            : "Only addresses on these domains, or listed individually, can be invited or join."}
        </p>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-2">
          <div className="text-xs font-medium text-zinc-300">Email domains &amp; aliases</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const d = domainInput.trim().replace(/^@+/, "").toLowerCase();
              if (!d || policy.allowedDomains.includes(d)) return;
              void save({ allowedDomains: [...policy.allowedDomains, d] }, `Added @${d}`).then(
                (ok) => ok && setDomainInput(""),
              );
            }}
            className="flex gap-2"
          >
            <input
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              placeholder="acme.com"
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-white outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
            >
              Add
            </button>
          </form>
          <ChipList
            items={policy.allowedDomains.map((d) => `@${d}`)}
            empty="No domains."
            onRemove={(item) => {
              const d = item.slice(1);
              const next = policy.allowedDomains.filter((x) => x !== d);
              void save(
                {
                  allowedDomains: next,
                  ...(next.length === 0 ? { autoJoinVerifiedDomains: false } : {}),
                },
                `Removed ${item}`,
              );
            }}
          />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-zinc-300">Individual addresses</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const a = addressInput.trim().toLowerCase();
              if (!a || policy.allowedEmails.includes(a)) return;
              void save({ allowedEmails: [...policy.allowedEmails, a] }, `Added ${a}`).then(
                (ok) => ok && setAddressInput(""),
              );
            }}
            className="flex gap-2"
          >
            <input
              type="email"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder="contractor@example.com"
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-white outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
            >
              Add
            </button>
          </form>
          <ChipList
            items={policy.allowedEmails}
            empty="No individual addresses."
            onRemove={(a) =>
              void save({ allowedEmails: policy.allowedEmails.filter((x) => x !== a) }, `Removed ${a}`)
            }
          />
        </div>
      </div>

      <div className="space-y-3 border-t border-zinc-800 pt-4">
        <PolicySwitch
          label="Auto-join for verified domains"
          hint="Anyone who signs up with a verified address on an allowed domain joins this workspace automatically with the default role."
          checked={policy.autoJoinVerifiedDomains}
          disabled={saving || policy.allowedDomains.length === 0}
          onChange={(v) => void save({ autoJoinVerifiedDomains: v }, v ? "Auto-join on" : "Auto-join off")}
        />
        <PolicySwitch
          label="Require admin approval"
          hint="Invitations sent by non-admins wait in the Invitations list until an admin approves them."
          checked={policy.requireApproval}
          disabled={saving}
          onChange={(v) => void save({ requireApproval: v }, v ? "Approval required" : "Approval not required")}
        />
        <PolicySwitch
          label="Members can invite"
          hint="Lets members invite people into their groups. Off: only owners and admins send invitations."
          checked={policy.whoCanInvite === "members"}
          disabled={saving}
          onChange={(v) =>
            void save({ whoCanInvite: v ? "members" : "admins_only" }, v ? "Members can invite" : "Admins only")
          }
        />
      </div>

      {notice && <div className="text-xs text-emerald-300">{notice}</div>}
    </div>
  );
}

function PolicySwitch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className={`flex items-start justify-between gap-4 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <span>
        <span className="block text-sm text-zinc-200">{label}</span>
        <span className="block text-xs text-zinc-500">{hint}</span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-indigo-500"
      />
    </label>
  );
}
