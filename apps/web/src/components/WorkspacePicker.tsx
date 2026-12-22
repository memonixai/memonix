import type { WorkspaceSummary } from "@memonix/shared";
import { useEffect, useRef, useState } from "react";
import { Building2, Check, ChevronDown, ChevronRight, Plus, User } from "lucide-react";
import type { WorkspaceMe } from "../lib/api";
import { BrandLogo } from "./BrandLogo";

/**
 * Users who belong to several workspaces (their own plus ones they joined) pick one at
 * sign-in. The dashboard, and every API key created in it, then works on that workspace
 * only. Personal users (one workspace) never see this.
 */
export function needsWorkspacePicker(me: WorkspaceMe): boolean {
  return me.workspaces.length > 1;
}

export function isPersonalWorkspace(me: WorkspaceMe, ws: WorkspaceSummary): boolean {
  return ws.slug === "personal" && ws.orgId === me.principal.orgId;
}

/** "Personal" for the user's own workspace, the workspace name otherwise. */
export function workspaceLabel(me: WorkspaceMe, ws: WorkspaceSummary): string {
  return isPersonalWorkspace(me, ws) ? "Personal" : ws.name;
}

interface WorkspacePickerProps {
  me: WorkspaceMe;
  currentId?: string | null;
  onPick: (workspaceId: string) => void;
  onSignOut: () => void;
}

export function WorkspacePicker({ me, currentId, onPick, onSignOut }: WorkspacePickerProps) {
  const sorted = sortWorkspaces(me);

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-center">
          <BrandLogo size="sm" />
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold text-white">Choose a workspace</h1>
            <p className="text-sm text-zinc-400">
              You belong to more than one workspace. The dashboard and any API key you create
              in this session work on the workspace you pick, and nothing from your other
              workspaces is visible there.
            </p>
          </div>
          <ul className="space-y-2">
            {sorted.map((ws) => {
              const personal = isPersonalWorkspace(me, ws);
              const Icon = personal ? User : Building2;
              const current = ws.id === currentId;
              return (
                <li key={ws.id}>
                  <button
                    type="button"
                    onClick={() => onPick(ws.id)}
                    className={`flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left transition ${
                      current
                        ? "border-indigo-500/50 bg-indigo-500/10"
                        : "border-zinc-800 bg-zinc-950 hover:border-zinc-700 hover:bg-zinc-900"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-zinc-100">
                        {workspaceLabel(me, ws)}
                      </span>
                      <span className="block text-xs text-zinc-500">
                        {personal
                          ? "Your own memories, skills and sessions"
                          : `${ws.role} · ${ws.memberCount} member${ws.memberCount === 1 ? "" : "s"}`}
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="text-center">
          <button type="button" onClick={onSignOut} className="text-xs text-zinc-500 hover:text-zinc-300">
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

/** Personal first, then joined workspaces by name. */
function sortWorkspaces(me: WorkspaceMe): WorkspaceSummary[] {
  return [...me.workspaces].sort((a, b) => {
    const pa = isPersonalWorkspace(me, a) ? 0 : 1;
    const pb = isPersonalWorkspace(me, b) ? 0 : 1;
    return pa - pb || a.name.localeCompare(b.name);
  });
}

interface WorkspaceSwitcherProps {
  me: WorkspaceMe;
  current: WorkspaceSummary | undefined;
  onPick: (workspaceId: string) => void;
  /** Opens the "Create a team workspace" card in Settings. */
  onCreateTeam: () => void;
}

/**
 * Sidebar dropdown that always shows which workspace the dashboard is on (Personal for the
 * user's own one) and lets the user switch, or start a team workspace when they have none.
 */
export function WorkspaceSwitcher({ me, current, onPick, onCreateTeam }: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const sorted = sortWorkspaces(me);
  const currentPersonal = current ? isPersonalWorkspace(me, current) : false;
  const CurrentIcon = currentPersonal ? User : Building2;
  const hasPersonal = me.workspaces.some((w) => isPersonalWorkspace(me, w));

  return (
    <div ref={ref} className="relative mt-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-left text-xs text-zinc-300 transition hover:border-zinc-700"
        title="The dashboard and the API keys you create here work on this workspace"
      >
        <CurrentIcon className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
        <span className="min-w-0 flex-1 truncate font-medium text-white">
          {current ? workspaceLabel(me, current) : "Choose a workspace"}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 py-1 shadow-xl shadow-black/40"
        >
          <div className="px-3 pt-1 pb-1.5 text-[10px] font-medium tracking-wide text-zinc-500 uppercase">
            Workspaces
          </div>
          {sorted.map((ws) => {
            const personal = isPersonalWorkspace(me, ws);
            const Icon = personal ? User : Building2;
            const selected = ws.id === current?.id;
            return (
              <button
                key={ws.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  if (!selected) onPick(ws.id);
                }}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition ${
                  selected ? "bg-indigo-500/10 text-indigo-200" : "text-zinc-300 hover:bg-zinc-800"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{workspaceLabel(me, ws)}</span>
                  <span className="block text-[10px] text-zinc-500">
                    {personal ? "Just you" : `${ws.role} · ${ws.memberCount} member${ws.memberCount === 1 ? "" : "s"}`}
                  </span>
                </span>
                {selected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
              </button>
            );
          })}
          {hasPersonal && (
            <>
              <div className="my-1 border-t border-zinc-800" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onCreateTeam();
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                New workspace
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
