import { useCallback, useEffect, useState } from "react";
import type { InvitePreview } from "@memonix/shared";
import { AlertCircle, Building2, CheckCircle2, LogOut, Users } from "lucide-react";
import { api, setStoredToken, type WorkspaceMe } from "../lib/api";
import { AuthView } from "./AuthView";
import { BrandLogo } from "./BrandLogo";

interface InviteAcceptPageProps {
  token: string;
  workspace: WorkspaceMe | null;
  onAuthenticated: () => Promise<void>;
  onSignedOut: () => void;
  onAccepted: (result: {
    targetType: "workspace" | "team";
    workspaceId: string | null;
    teamId: string | null;
  }) => Promise<void>;
  onGoHome: () => void;
}

export function InviteAcceptPage({
  token,
  workspace,
  onAuthenticated,
  onSignedOut,
  onAccepted,
  onGoHome,
}: InviteAcceptPageProps) {
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const loadInvite = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getInvitePreview(token);
      setInvite(res.invite);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "This invitation link is invalid.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadInvite();
  }, [loadInvite]);

  async function handleAccept() {
    setAcceptError(null);
    setAccepting(true);
    try {
      const res = await api.acceptInvite(token);
      await onAccepted({
        targetType: res.targetType,
        workspaceId: res.workspaceId,
        teamId: res.teamId,
      });
    } catch (err) {
      setAcceptError(err instanceof Error ? err.message : "Failed to accept invitation");
    } finally {
      setAccepting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Loading invitation...
      </div>
    );
  }

  if (loadError || !invite) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-8">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 text-center shadow-2xl">
          <div className="mb-6 flex justify-center">
            <BrandLogo size="lg" />
          </div>
          <AlertCircle className="mx-auto mb-3 h-10 w-10 text-red-400" />
          <h1 className="text-lg font-semibold text-white">Invitation unavailable</h1>
          <p className="mt-2 text-sm text-zinc-400">{loadError ?? "This invitation link is invalid."}</p>
          <button
            type="button"
            onClick={onGoHome}
            className="mt-6 rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400"
          >
            Go to Memonix AI
          </button>
        </div>
      </div>
    );
  }

  const targetNoun = invite.targetType === "team" ? "group" : "workspace";
  const TargetIcon = invite.targetType === "team" ? Users : Building2;

  if (invite.status !== "pending") {
    const statusMessage =
      invite.status === "accepted"
        ? `This invitation to ${invite.targetName} has already been accepted.`
        : invite.status === "revoked"
          ? `This invitation to ${invite.targetName} was revoked by an admin.`
          : `This invitation to ${invite.targetName} has expired. Ask ${invite.inviterName} to resend it.`;

    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-8">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 text-center shadow-2xl">
          <div className="mb-6 flex justify-center">
            <BrandLogo size="lg" />
          </div>
          {invite.status === "accepted" ? (
            <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
          ) : (
            <AlertCircle className="mx-auto mb-3 h-10 w-10 text-amber-400" />
          )}
          <h1 className="text-lg font-semibold text-white capitalize">Invitation {invite.status}</h1>
          <p className="mt-2 text-sm text-zinc-400">{statusMessage}</p>
          <button
            type="button"
            onClick={onGoHome}
            className="mt-6 rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400"
          >
            {workspace ? "Open Dashboard" : "Go to Memonix AI"}
          </button>
        </div>
      </div>
    );
  }

  // Not signed in yet: show AuthView pre-filled with the invited email and an invitation banner.
  if (!workspace) {
    return (
      <AuthView
        initialMode={invite.accountExists ? "login" : "register"}
        prefillEmail={invite.email}
        onBackToLanding={onGoHome}
        onAuthenticated={onAuthenticated}
        headerBanner={
          <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5 text-sm">
            <div className="flex items-center gap-2 font-medium text-indigo-200">
              <TargetIcon className="h-4 w-4 text-indigo-400" />
              You&apos;re invited to {invite.targetName}
            </div>
            <p className="mt-1 text-xs text-zinc-300">
              <strong className="text-white">{invite.inviterName}</strong> invited{" "}
              <span className="font-mono text-indigo-200">{invite.email}</span> to join this{" "}
              {targetNoun} as <span className="capitalize">{invite.role}</span>.{" "}
              {invite.accountExists
                ? "Sign in with that email to accept."
                : "Create your account with that email to accept."}
            </p>
          </div>
        }
      />
    );
  }

  const emailMatches = workspace.principal.email.toLowerCase() === invite.email.toLowerCase();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 shadow-2xl">
        <div className="mb-6">
          <BrandLogo size="lg" subtitle="Harness-Agnostic Team Memory & Skills (MCP)" />
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-indigo-400">
            <TargetIcon className="h-3.5 w-3.5" />
            {targetNoun} invitation
          </div>
          <h1 className="mt-1.5 text-lg font-semibold text-white">Join {invite.targetName}</h1>
          <p className="mt-1 text-sm text-zinc-400">
            <strong className="text-zinc-200">{invite.inviterName}</strong> invited{" "}
            <span className="font-mono text-zinc-200">{invite.email}</span> as{" "}
            <span className="capitalize text-zinc-200">{invite.role}</span>.
          </p>
        </div>

        {!emailMatches ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-200">
              You&apos;re currently signed in as{" "}
              <span className="font-mono font-medium">{workspace.principal.email}</span>, but this
              invitation was sent to <span className="font-mono font-medium">{invite.email}</span>.
            </div>
            <button
              type="button"
              onClick={() => {
                setStoredToken(null);
                onSignedOut();
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-700"
            >
              <LogOut className="h-4 w-4" />
              Sign out &amp; switch account
            </button>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            {acceptError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {acceptError}
              </div>
            )}
            <button
              type="button"
              disabled={accepting}
              onClick={() => void handleAccept()}
              className="w-full rounded-lg bg-indigo-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
            >
              {accepting ? "Joining..." : `Accept invitation to ${invite.targetName}`}
            </button>
            <button
              type="button"
              onClick={onGoHome}
              className="w-full rounded-lg border border-zinc-800 px-4 py-2 text-sm text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
            >
              Not now
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
