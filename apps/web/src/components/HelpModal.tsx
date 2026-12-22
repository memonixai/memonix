import { useEffect, useState } from "react";
import type { SupportTicketCategory, SupportTicketRecord } from "@memonix/shared";
import { CheckCircle2, LifeBuoy, Loader2, Mail, Send, X } from "lucide-react";
import { api } from "../lib/api";

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  userEmail: string;
  workspaceId?: string;
}

const CATEGORIES: Array<{ id: SupportTicketCategory; label: string }> = [
  { id: "general", label: "General question" },
  { id: "bug", label: "Bug report" },
  { id: "billing", label: "Billing & plan" },
  { id: "account", label: "Account & access" },
  { id: "feature", label: "Feature request" },
  { id: "security", label: "Security" },
];

const STATUS_STYLES: Record<SupportTicketRecord["status"], string> = {
  open: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  closed: "border-zinc-700 bg-zinc-800/70 text-zinc-400",
};

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

export function HelpModal({ open, onClose, userEmail, workspaceId }: HelpModalProps) {
  const [category, setCategory] = useState<SupportTicketCategory>("general");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedTicket, setSubmittedTicket] = useState<SupportTicketRecord | null>(null);
  const [recentTickets, setRecentTickets] = useState<SupportTicketRecord[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLoadingTickets(true);
    api
      .listMySupportTickets()
      .then((res) => setRecentTickets(res.tickets))
      .catch(() => {
        // non-blocking
      })
      .finally(() => setLoadingTickets(false));
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !message.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createSupportTicket({
        subject: subject.trim(),
        message: message.trim(),
        category,
        workspaceId,
      });
      setSubmittedTicket(res.ticket);
      setRecentTickets((prev) => [res.ticket, ...prev.filter((t) => t.id !== res.ticket.id)]);
      setSubject("");
      setMessage("");
      setCategory("general");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit support request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30">
              <LifeBuoy className="h-4 w-4" />
            </div>
            <div>
              <h2 id="help-modal-title" className="text-sm font-semibold text-white">
                Help &amp; Support
              </h2>
              <p className="text-xs text-zinc-400">
                We typically reply within 1 business day to{" "}
                <span className="text-zinc-200">{userEmail}</span>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close help dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {submittedTicket && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <div className="space-y-1">
                  <p className="font-medium text-emerald-100">
                    Ticket <span className="font-mono">{submittedTicket.ticketNumber}</span> opened
                  </p>
                  <p className="text-emerald-200/85">
                    We sent a confirmation email with your ticket number to{" "}
                    <span className="font-medium">{userEmail}</span>. Reply directly to that email
                    anytime to add screenshots or logs.
                  </p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Or email directly
                </label>
                <a
                  href="mailto:support@memonix.dev"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-white"
                >
                  <Mail className="h-3.5 w-3.5 text-indigo-400" />
                  support@memonix.dev
                </a>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">Subject</label>
              <input
                type="text"
                required
                maxLength={200}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary of what you need help with"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">Message</label>
              <textarea
                required
                rows={5}
                maxLength={10000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Describe the issue, steps to reproduce, or question. Include any error message or harness name (Claude Code, Cursor, Codex, etc.)."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-900 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !subject.trim() || !message.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Submit ticket
              </button>
            </div>
          </form>

          {/* Recent tickets */}
          <div className="border-t border-zinc-800/80 pt-4">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                Your recent tickets
              </h3>
              {loadingTickets && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500" />}
            </div>
            {recentTickets.length === 0 ? (
              <p className="text-xs text-zinc-500">
                {loadingTickets ? "Loading tickets..." : "No support tickets submitted yet."}
              </p>
            ) : (
              <div className="space-y-2">
                {recentTickets.slice(0, 5).map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-indigo-300">
                          {t.ticketNumber}
                        </span>
                        <span className="truncate text-xs font-medium text-zinc-200">
                          {t.subject}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        {t.category} · {t.messageCount} {t.messageCount === 1 ? "message" : "messages"} ·{" "}
                        {formatShortDate(t.lastMessageAt)}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${STATUS_STYLES[t.status]}`}
                    >
                      {t.status}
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
