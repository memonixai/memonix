import { config } from "../config.js";
import type { EmailTag } from "./email.js";

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  tags?: EmailTag[];
}

export type BadgeTone = "brand" | "warning" | "danger" | "success";

interface LayoutOptions {
  preheader: string;
  title: string;
  eyebrow?: { label: string; tone?: BadgeTone };
  bodyHtml: string;
  cta?: { label: string; url: string };
  footerNote?: string;
  supportEmail?: string;
}

const DEFAULT_SUPPORT_EMAIL = "support@memonix.dev";
const DEFAULT_SALES_EMAIL = "sales@memonix.dev";
const DEFAULT_SECURITY_EMAIL = "security@memonix.dev";

const BADGE_STYLES: Record<BadgeTone, { bg: string; fg: string; border: string }> = {
  brand: { bg: "#eef2ff", fg: "#4338ca", border: "#c7d2fe" },
  warning: { bg: "#fef3c7", fg: "#b45309", border: "#fde68a" },
  danger: { bg: "#ffe4e6", fg: "#be123c", border: "#fecdd3" },
  success: { bg: "#d1fae5", fg: "#047857", border: "#a7f3d0" },
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeOrigin(origin?: string): string {
  return (origin ?? config.appOrigin).replace(/\/+$/, "");
}

function detailRowsHtml(rows: Array<{ label: string; value: string }>): string {
  const trs = rows
    .map(
      (r, idx) => `<tr>
        <td style="padding:8px 0;${idx > 0 ? "border-top:1px solid #e4e4e7;" : ""}font-size:13px;color:#71717a;width:38%;vertical-align:top;">${escapeHtml(r.label)}</td>
        <td style="padding:8px 0;${idx > 0 ? "border-top:1px solid #e4e4e7;" : ""}font-size:13px;color:#18181b;font-weight:600;vertical-align:top;">${escapeHtml(r.value)}</td>
      </tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;padding:12px 16px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:10px;border-collapse:separate;">
    ${trs}
  </table>`;
}

/**
 * Shared Memonix AI transactional email layout.
 * Uses table-based centering and inline CSS for reliable rendering across Gmail, Apple Mail, and Outlook.
 */
export function renderEmailLayout(opts: LayoutOptions): string {
  const supportEmail = opts.supportEmail ?? DEFAULT_SUPPORT_EMAIL;
  const tone = opts.eyebrow?.tone ?? "brand";
  const badge = BADGE_STYLES[tone];

  const eyebrowHtml = opts.eyebrow
    ? `<div style="margin:0 0 12px 0;">
        <span style="display:inline-block;padding:4px 10px;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${badge.fg};background-color:${badge.bg};border:1px solid ${badge.border};border-radius:999px;">${escapeHtml(opts.eyebrow.label)}</span>
      </div>`
    : "";

  const ctaHtml = opts.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 16px 0;">
        <tr>
          <td style="border-radius:10px;background-color:#4f46e5;">
            <a href="${escapeHtml(opts.cta.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(opts.cta.label)}</a>
          </td>
        </tr>
      </table>
      <p style="margin:0 0 8px 0;font-size:12px;line-height:1.5;color:#71717a;word-break:break-all;">
        If the button doesn&rsquo;t work, copy and paste this link:<br />
        <a href="${escapeHtml(opts.cta.url)}" style="color:#4f46e5;text-decoration:underline;">${escapeHtml(opts.cta.url)}</a>
      </p>`
    : "";

  const footerNoteHtml = opts.footerNote
    ? `<p style="margin:20px 0 0 0;padding-top:16px;border-top:1px solid #f4f4f5;font-size:13px;line-height:1.55;color:#71717a;">${escapeHtml(opts.footerNote)}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${escapeHtml(opts.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:#18181b;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(opts.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(9,9,11,0.06);">
          <tr>
            <td style="background-color:#09090b;padding:20px 28px;border-bottom:1px solid #27272a;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:32px;height:32px;border-radius:9px;background-color:#1e1b4b;border:1px solid #4f46e5;text-align:center;vertical-align:middle;font-size:17px;font-weight:700;color:#818cf8;line-height:32px;">m</td>
                  <td style="padding-left:10px;vertical-align:middle;">
                    <span style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">memonix</span>
                    <span style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#818cf8;"> ai</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${eyebrowHtml}
              <h1 style="margin:0 0 14px 0;font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#09090b;">${escapeHtml(opts.title)}</h1>
              <div style="font-size:15px;line-height:1.6;color:#3f3f46;">
                ${opts.bodyHtml}
              </div>
              ${ctaHtml}
              ${footerNoteHtml}
            </td>
          </tr>
        </table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr>
            <td style="padding:18px 12px 0 12px;text-align:center;font-size:12px;line-height:1.6;color:#71717a;">
              Memonix AI &middot; Shared Team Memory &amp; Skills Hub for AI Coding Agents<br />
              Questions? Contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#52525b;text-decoration:underline;">${escapeHtml(supportEmail)}</a> &middot; <a href="https://memonix.dev" style="color:#52525b;text-decoration:underline;">memonix.dev</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── 1. Verify email / Sign-in code ──────────────────────────────────────────

export interface AuthCodeEmailInput {
  purpose: "signup" | "login";
  code: string;
  email: string;
  link?: string;
  expiresMinutes?: number;
}

export function authCodeEmail(input: AuthCodeEmailInput): RenderedEmail {
  const expiresMinutes = input.expiresMinutes ?? 10;
  const link =
    input.link ??
    `${normalizeOrigin()}/login?login_email=${encodeURIComponent(input.email)}&login_code=${encodeURIComponent(input.code)}`;
  const isSignup = input.purpose === "signup";
  const action = isSignup ? "confirm your email and finish signing up" : "sign in";
  // Gmail's "Copy code" chip is heuristic (no published markup): it picks up mails that
  // say "verification code" and show one clearly labeled code. Keep the code visible
  // exactly once in the body, labeled, and use the phrase in subject and text.
  const subject = isSignup
    ? `${input.code} is your Memonix AI verification code`
    : `${input.code} is your Memonix AI sign-in code`;

  const text = [
    `Your Memonix AI verification code is: ${input.code}`,
    ``,
    `Enter this code to ${action}. It expires in ${expiresMinutes} minutes and works once.`,
    ``,
    `Or open this link to continue in one step:`,
    link,
    ``,
    `If you didn't ask for this code, ignore this email. Your account is safe.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 14px 0;">Your verification code is:</p>
    <div style="margin:16px 0 20px 0;padding:18px 20px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:12px;text-align:center;">
      <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:6px;color:#09090b;">${escapeHtml(input.code)}</span>
    </div>
    <p style="margin:0;">Enter this code to ${escapeHtml(action)}. It expires in ${expiresMinutes} minutes. Or click the button below to continue in one step.</p>`;

  const html = renderEmailLayout({
    preheader: `Your verification code is ${input.code}. Expires in ${expiresMinutes} minutes.`,
    eyebrow: { label: isSignup ? "Verify Email" : "Sign-In Code", tone: "brand" },
    title: isSignup ? "Verify your email address" : "Your verification code",
    bodyHtml,
    cta: { label: isSignup ? "Confirm email" : "Sign in to Memonix AI", url: link },
    footerNote: `If you didn't ask for this code, you can safely ignore this email.`,
  });

  return {
    subject,
    text,
    html,
    tags: [{ name: "template", value: isSignup ? "verify_email" : "signin_code" }],
  };
}

// ── 2. Password reset & Password changed ────────────────────────────────────

export interface PasswordResetEmailInput {
  name?: string;
  resetUrl: string;
  code?: string;
  expiresMinutes?: number;
}

export function passwordResetEmail(input: PasswordResetEmailInput): RenderedEmail {
  const expiresMinutes = input.expiresMinutes ?? 15;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = "Reset your Memonix AI password";

  const textLines = [
    greeting,
    ``,
    `We received a request to reset the password on your Memonix AI account.`,
    ``,
    ...(input.code ? [`Reset code: ${input.code}`, ``] : []),
    `Open this link to choose a new password:`,
    input.resetUrl,
    ``,
    `This link expires in ${expiresMinutes} minutes. If you didn't request a password reset, you can ignore this email — your password will remain unchanged.`,
  ];

  const codeHtml = input.code
    ? `<div style="margin:16px 0;padding:16px 20px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:12px;text-align:center;">
        <div style="font-size:12px;color:#71717a;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.06em;">Reset code</div>
        <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#09090b;">${escapeHtml(input.code)}</span>
      </div>`
    : "";

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 12px 0;">We received a request to reset the password on your Memonix AI account.</p>
    ${codeHtml}
    <p style="margin:0;">Click the button below to set a new password. All other active sessions will be signed out once your password is updated.</p>`;

  const html = renderEmailLayout({
    preheader: `Reset your Memonix AI password. Link expires in ${expiresMinutes} minutes.`,
    eyebrow: { label: "Security", tone: "brand" },
    title: "Reset your password",
    bodyHtml,
    cta: { label: "Reset password", url: input.resetUrl },
    footerNote: `This link expires in ${expiresMinutes} minutes. If you didn't request this, ignore this email — your account is safe.`,
    supportEmail: DEFAULT_SECURITY_EMAIL,
  });

  return {
    subject,
    text: textLines.join("\n"),
    html,
    tags: [{ name: "template", value: "password_reset" }],
  };
}

export interface PasswordChangedEmailInput {
  name?: string;
  signInUrl?: string;
  securityEmail?: string;
}

export function passwordChangedEmail(input: PasswordChangedEmailInput = {}): RenderedEmail {
  const securityEmail = input.securityEmail ?? DEFAULT_SECURITY_EMAIL;
  const signInUrl = input.signInUrl ?? `${normalizeOrigin()}/login`;
  const subject = "Your Memonix AI password was changed";

  const text = [
    "The password on your Memonix AI account was just changed, and other sessions were signed out.",
    "",
    `If this wasn't you, sign in with an email code right away (${signInUrl}) and change it again, then write to ${securityEmail}.`,
  ].join("\n");

  const greeting = input.name?.trim() ? `<p style="margin:0 0 12px 0;">Hi ${escapeHtml(input.name.trim())},</p>` : "";
  const bodyHtml = `${greeting}
    <p style="margin:0 0 12px 0;">The password on your Memonix AI account was just changed, and all other active sessions were signed out for your security.</p>
    <p style="margin:0;">If you made this change, no further action is needed. If you didn&rsquo;t, sign in with an email code immediately to change your password again and contact <a href="mailto:${escapeHtml(securityEmail)}" style="color:#4f46e5;text-decoration:underline;">${escapeHtml(securityEmail)}</a>.</p>`;

  const html = renderEmailLayout({
    preheader: "Your Memonix AI password was changed and other sessions were signed out.",
    eyebrow: { label: "Security Notice", tone: "warning" },
    title: "Your password was changed",
    bodyHtml,
    cta: { label: "Sign in with email code", url: signInUrl },
    footerNote: `Need urgent help? Email ${securityEmail}.`,
    supportEmail: securityEmail,
  });

  return {
    subject,
    text,
    html,
    tags: [{ name: "template", value: "password_changed" }],
  };
}

export interface AccountDeletedEmailInput {
  name?: string;
  securityEmail?: string;
}

/** Sent once, after the account and its data were deleted (MNX-042). */
export function accountDeletedEmail(input: AccountDeletedEmailInput = {}): RenderedEmail {
  const securityEmail = input.securityEmail ?? DEFAULT_SECURITY_EMAIL;
  const subject = "Your Memonix AI account was deleted";
  const text = [
    "Your Memonix AI account was deleted, with its personal workspace, private memories, skills, documents, sessions and API keys.",
    "Content you shared in workspaces other people still use stays there, owned by the workspace owner.",
    "",
    `If you didn't ask for this, write to ${securityEmail} right away.`,
  ].join("\n");

  const greeting = input.name?.trim() ? `<p style="margin:0 0 12px 0;">Hi ${escapeHtml(input.name.trim())},</p>` : "";
  const bodyHtml = `${greeting}
    <p style="margin:0 0 12px 0;">Your Memonix AI account was deleted, with its personal workspace, private memories, skills, documents, sessions and API keys. Agents that used your keys can no longer connect.</p>
    <p style="margin:0 0 12px 0;">Content you shared in workspaces other people still use stays there, owned by the workspace owner.</p>
    <p style="margin:0;">If you didn&rsquo;t ask for this, contact <a href="mailto:${escapeHtml(securityEmail)}" style="color:#4f46e5;text-decoration:underline;">${escapeHtml(securityEmail)}</a> right away.</p>`;

  const html = renderEmailLayout({
    preheader: "Your Memonix AI account and its data were deleted.",
    eyebrow: { label: "Account", tone: "warning" },
    title: "Your account was deleted",
    bodyHtml,
    footerNote: `Questions? Email ${securityEmail}.`,
    supportEmail: securityEmail,
  });

  return { subject, text, html, tags: [{ name: "template", value: "account_deleted" }] };
}

// ── 3. Workspace invite ─────────────────────────────────────────────────────

export interface WorkspaceInviteEmailInput {
  inviterName: string;
  workspaceName: string;
  role: string;
  acceptUrl: string;
  expiresDays?: number;
  targetType?: "workspace" | "group";
}

export function workspaceInviteEmail(input: WorkspaceInviteEmailInput): RenderedEmail {
  const expiresDays = input.expiresDays ?? 7;
  const targetType = input.targetType ?? "workspace";
  const targetLabel = targetType === "group" ? "Group" : "Workspace";
  const targetNoun = targetType === "group" ? "group" : "workspace";
  const subject = `${input.inviterName} invited you to ${input.workspaceName} on Memonix AI`;

  const text = [
    `${input.inviterName} invited you to join the "${input.workspaceName}" ${targetNoun} on Memonix AI as a ${input.role}.`,
    ``,
    `Accept your invitation:`,
    input.acceptUrl,
    ``,
    `Memonix AI gives your team shared memories, skills, and RAG docs across Claude Code, Cursor, Codex, and other MCP coding agents.`,
    ``,
    `This invitation expires in ${expiresDays} days.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 14px 0;"><strong>${escapeHtml(input.inviterName)}</strong> invited you to join the <strong>${escapeHtml(input.workspaceName)}</strong> ${targetNoun} on Memonix AI.</p>
    ${detailRowsHtml([
      { label: targetLabel, value: input.workspaceName },
      { label: "Role", value: input.role },
      { label: "Invited by", value: input.inviterName },
    ])}
    <p style="margin:0;">Once you join, you can connect your coding agent over MCP to share team memories, skills, and project knowledge.</p>`;

  const html = renderEmailLayout({
    preheader: `${input.inviterName} invited you to join ${input.workspaceName} on Memonix AI.`,
    eyebrow: { label: targetType === "group" ? "Group Invitation" : "Workspace Invitation", tone: "brand" },
    title: `Join ${input.workspaceName} on Memonix AI`,
    bodyHtml,
    cta: { label: "Accept invitation", url: input.acceptUrl },
    footerNote: `This invitation expires in ${expiresDays} days. If you weren't expecting it, you can safely ignore this email.`,
  });

  return {
    subject,
    text,
    html,
    tags: [{ name: "template", value: targetType === "group" ? "group_invite" : "workspace_invite" }],
  };
}

// ── 4. Welcome + connect your first agent ───────────────────────────────────

export interface WelcomeEmailInput {
  name?: string;
  dashboardUrl?: string;
  settingsUrl?: string;
}

export function welcomeEmail(input: WelcomeEmailInput = {}): RenderedEmail {
  const origin = normalizeOrigin();
  const dashboardUrl = input.dashboardUrl ?? `${origin}/`;
  const settingsUrl = input.settingsUrl ?? `${origin}/?tab=settings`;
  const greeting = input.name?.trim() ? `Welcome to Memonix AI, ${input.name.trim()}!` : "Welcome to Memonix AI!";
  const subject = "Welcome to Memonix AI — connect your first agent";

  const text = [
    greeting,
    ``,
    `Your account is ready. Connect your first AI coding agent in under two minutes:`,
    ``,
    `1. Open Settings in your dashboard: ${settingsUrl}`,
    `2. Create an API token and copy the MCP config for Claude Code, Cursor, Codex, or Windsurf.`,
    `3. Start a session — your agent can immediately search and save shared team memories, skills, and RAG docs.`,
    ``,
    `Open dashboard: ${dashboardUrl}`,
    ``,
    `Need a hand getting set up? Reply to ${DEFAULT_SUPPORT_EMAIL}.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 16px 0;">Your workspace is live. Connect your first AI coding agent in three quick steps:</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px 0;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:12px;">
      <tr>
        <td style="padding:14px 16px;border-bottom:1px solid #e4e4e7;">
          <strong style="color:#4f46e5;">1. Create an MCP token</strong><br />
          <span style="font-size:13px;color:#52525b;">Head to Settings &rarr; API Tokens and generate a personal token for your harness.</span>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 16px;border-bottom:1px solid #e4e4e7;">
          <strong style="color:#4f46e5;">2. Paste the MCP config</strong><br />
          <span style="font-size:13px;color:#52525b;">Copy the ready-made snippet for Claude Code, Cursor, Codex, or any Streamable HTTP MCP client.</span>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 16px;">
          <strong style="color:#4f46e5;">3. Save your first memory or skill</strong><br />
          <span style="font-size:13px;color:#52525b;">Every session can now recall decisions, runbooks, and indexed docs automatically.</span>
        </td>
      </tr>
    </table>`;

  const html = renderEmailLayout({
    preheader: "Your Memonix AI account is ready. Connect your first coding agent in 2 minutes.",
    eyebrow: { label: "Getting Started", tone: "success" },
    title: "Connect your first coding agent",
    bodyHtml,
    cta: { label: "Connect an agent", url: settingsUrl },
    footerNote: `Dashboard: ${dashboardUrl} — Reply to ${DEFAULT_SUPPORT_EMAIL} if you run into anything.`,
  });

  return {
    subject,
    text,
    html,
    replyTo: DEFAULT_SUPPORT_EMAIL,
    tags: [{ name: "template", value: "welcome" }],
  };
}

// ── 5. Trial ending (3 days before) ─────────────────────────────────────────

export interface TrialEndingEmailInput {
  name?: string;
  workspaceName: string;
  planName: string;
  daysLeft?: number;
  trialEndsAt: string;
  billingUrl: string;
}

export function trialEndingEmail(input: TrialEndingEmailInput): RenderedEmail {
  const daysLeft = input.daysLeft ?? 3;
  const dayLabel = daysLeft === 1 ? "1 day" : `${daysLeft} days`;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = `Your Memonix AI ${input.planName} trial ends in ${dayLabel}`;

  const text = [
    greeting,
    ``,
    `Your ${input.planName} trial for ${input.workspaceName} ends in ${dayLabel} (on ${input.trialEndsAt}).`,
    ``,
    `To keep uninterrupted access to team memories, skills, RAG search, and all workspace seats, add a payment method before your trial ends:`,
    input.billingUrl,
    ``,
    `If you don't upgrade, your workspace will move to the Free plan and your data will remain safe.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px 0;">Your <strong>${escapeHtml(input.planName)}</strong> trial for <strong>${escapeHtml(input.workspaceName)}</strong> ends in <strong>${escapeHtml(dayLabel)}</strong>.</p>
    ${detailRowsHtml([
      { label: "Workspace", value: input.workspaceName },
      { label: "Trial plan", value: input.planName },
      { label: "Trial ends", value: input.trialEndsAt },
    ])}
    <p style="margin:0;">Add a payment method to keep your team&rsquo;s quotas, seats, and RAG limits uninterrupted. If you choose not to upgrade, your workspace moves to the Free plan and your data stays intact.</p>`;

  const html = renderEmailLayout({
    preheader: `Your ${input.planName} trial for ${input.workspaceName} ends in ${dayLabel}.`,
    eyebrow: { label: `Trial Ending · ${dayLabel} Left`, tone: "warning" },
    title: `Your ${input.planName} trial ends in ${dayLabel}`,
    bodyHtml,
    cta: { label: "Manage billing & upgrade", url: input.billingUrl },
    footerNote: `Questions about plans or invoicing? Write to ${DEFAULT_SALES_EMAIL}.`,
  });

  return {
    subject,
    text,
    html,
    replyTo: DEFAULT_SALES_EMAIL,
    tags: [{ name: "template", value: "trial_ending" }],
  };
}

// ── 5b. Coupon code (grant) and grant ending (MNX-068) ──────────────────────

export interface CouponCodeEmailInput {
  code: string;
  planName: string;
  /** Discount percentage (1–100); defaults to 100 (free membership). */
  discountPercent?: number;
  /** Seats for a Workspace code; null for Pro. */
  seats: number | null;
  durationLabel: string;
  /** YYYY-MM-DD, last day to redeem; null = no expiry. */
  expiresAt: string | null;
  redeemUrl: string;
  senderName?: string;
  message?: string;
}

export function couponCodeEmail(input: CouponCodeEmailInput): RenderedEmail {
  const from = input.senderName?.trim() || "The Memonix AI team";
  const pct = input.discountPercent ?? 100;
  const isFree = pct >= 100;
  const subject = isFree
    ? `${from} sent you a free Memonix AI ${input.planName} membership`
    : `${from} sent you ${pct}% off Memonix AI ${input.planName}`;
  const rows = [
    { label: "Code", value: input.code },
    { label: "Plan", value: input.seats ? `${input.planName} · ${input.seats} seats` : input.planName },
    ...(!isFree ? [{ label: "Discount", value: `${pct}% off` }] : []),
    { label: "Duration", value: input.durationLabel },
    ...(input.expiresAt ? [{ label: "Redeem by", value: input.expiresAt }] : []),
  ];

  const text = [
    `Hi,`,
    ``,
    isFree
      ? `${from} sent you a free Memonix AI ${input.planName} membership.`
      : `${from} sent you ${pct}% off Memonix AI ${input.planName}.`,
    ...(input.message ? [``, input.message] : []),
    ``,
    ...rows.map((r) => `${r.label}: ${r.value}`),
    ``,
    isFree
      ? `Redeem it here (sign up first if you don't have an account):`
      : `Claim your discount here (sign up first if you don't have an account):`,
    input.redeemUrl,
  ].join("\n");

  const messageHtml = input.message
    ? `<p style="margin:0 0 14px 0;padding:12px 14px;border-left:3px solid #c7d2fe;background-color:#f8fafc;white-space:pre-line;">${escapeHtml(input.message)}</p>`
    : "";
  const bodyHtml = `<p style="margin:0 0 12px 0;">Hi,</p>
    <p style="margin:0 0 14px 0;"><strong>${escapeHtml(from)}</strong> sent you ${
      isFree
        ? `a free Memonix AI <strong>${escapeHtml(input.planName)}</strong> membership. No card needed.`
        : `<strong>${pct}% off</strong> Memonix AI <strong>${escapeHtml(input.planName)}</strong>.`
    }</p>
    ${messageHtml}
    ${detailRowsHtml(rows)}
    <p style="margin:0;">Open the link below and sign in (or create an account) to ${isFree ? "activate it" : "apply your discount at checkout"}.</p>`;

  const html = renderEmailLayout({
    preheader: isFree
      ? `Your code ${input.code} for a free ${input.planName} membership.`
      : `Your code ${input.code} for ${pct}% off ${input.planName}.`,
    eyebrow: { label: isFree ? "Free membership" : `${pct}% off`, tone: "success" },
    title: isFree ? `A free ${input.planName} membership for you` : `${pct}% off Memonix AI ${input.planName}`,
    bodyHtml,
    cta: { label: isFree ? "Redeem your code" : "Claim your discount", url: input.redeemUrl },
  });

  return { subject, text, html, tags: [{ name: "template", value: "coupon_code" }] };
}

export interface GrantEndingEmailInput {
  name?: string;
  planName: string;
  /** YYYY-MM-DD */
  endsAt: string;
  billingUrl: string;
}

export function grantEndingEmail(input: GrantEndingEmailInput): RenderedEmail {
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = `Your free Memonix AI ${input.planName} membership ends on ${input.endsAt}`;
  const text = [
    greeting,
    ``,
    `Your free ${input.planName} membership ends on ${input.endsAt}.`,
    ``,
    `To keep your ${input.planName} limits, upgrade here:`,
    input.billingUrl,
    ``,
    `If you don't, your account moves to the Free plan. Nothing is deleted: anything over the Free limits becomes read-only.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px 0;">Your free <strong>${escapeHtml(input.planName)}</strong> membership ends on <strong>${escapeHtml(input.endsAt)}</strong>.</p>
    <p style="margin:0;">Upgrade to keep your ${escapeHtml(input.planName)} limits. If you don&rsquo;t, your account moves to the Free plan. Nothing is deleted: anything over the Free limits becomes read-only.</p>`;

  const html = renderEmailLayout({
    preheader: `Your free ${input.planName} membership ends on ${input.endsAt}.`,
    eyebrow: { label: "Membership ending", tone: "warning" },
    title: `Your free ${input.planName} membership ends soon`,
    bodyHtml,
    cta: { label: "Upgrade", url: input.billingUrl },
    footerNote: `Questions about plans? Write to ${DEFAULT_SALES_EMAIL}.`,
  });

  return {
    subject,
    text,
    html,
    replyTo: DEFAULT_SALES_EMAIL,
    tags: [{ name: "template", value: "grant_ending" }],
  };
}

// ── 6. Payment failed ───────────────────────────────────────────────────────

export interface PaymentFailedEmailInput {
  name?: string;
  workspaceName: string;
  planName: string;
  amount?: string;
  failureReason?: string;
  graceDays?: number;
  updatePaymentUrl: string;
}

export function paymentFailedEmail(input: PaymentFailedEmailInput): RenderedEmail {
  const graceDays = input.graceDays ?? 7;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = `Action needed: payment failed for ${input.workspaceName}`;

  const detailLines = [
    `Workspace: ${input.workspaceName}`,
    `Plan: ${input.planName}`,
    ...(input.amount ? [`Amount: ${input.amount}`] : []),
    ...(input.failureReason ? [`Reason: ${input.failureReason}`] : []),
  ];

  const text = [
    greeting,
    ``,
    `We couldn't process the latest payment for your Memonix AI subscription.`,
    ``,
    ...detailLines,
    ``,
    `Please update your payment method within ${graceDays} days to avoid any interruption to your workspace:`,
    input.updatePaymentUrl,
    ``,
    `We'll automatically retry the charge once your billing details are updated.`,
  ].join("\n");

  const rows: Array<{ label: string; value: string }> = [
    { label: "Workspace", value: input.workspaceName },
    { label: "Plan", value: input.planName },
  ];
  if (input.amount) rows.push({ label: "Amount", value: input.amount });
  if (input.failureReason) rows.push({ label: "Details", value: input.failureReason });

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px 0;">We weren&rsquo;t able to process the latest payment for your Memonix AI subscription.</p>
    ${detailRowsHtml(rows)}
    <p style="margin:0;">Please update your payment method within <strong>${escapeHtml(String(graceDays))} days</strong> so your team keeps full access without interruption. Your existing memories and skills will never be deleted.</p>`;

  const html = renderEmailLayout({
    preheader: `Payment failed for ${input.workspaceName}. Update your payment method to keep access.`,
    eyebrow: { label: "Payment Failed", tone: "danger" },
    title: "Please update your payment method",
    bodyHtml,
    cta: { label: "Update payment method", url: input.updatePaymentUrl },
    footerNote: `Need an invoice or help with billing? Reply to ${DEFAULT_SUPPORT_EMAIL}.`,
  });

  return {
    subject,
    text,
    html,
    replyTo: DEFAULT_SUPPORT_EMAIL,
    tags: [{ name: "template", value: "payment_failed" }],
  };
}

// ── 7. Usage limit (80% / 100%) ─────────────────────────────────────────────

export interface UsageLimitEmailInput {
  name?: string;
  workspaceName: string;
  resource: string;
  threshold: 80 | 100;
  current: number;
  limit: number;
  planName: string;
  upgradeUrl: string;
}

export function usageLimitEmail(input: UsageLimitEmailInput): RenderedEmail {
  const isReached = input.threshold === 100;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = isReached
    ? `${input.workspaceName} reached 100% of its ${input.resource} limit`
    : `${input.workspaceName} is at 80% of its ${input.resource} limit`;

  const statusSentence = isReached
    ? `Your workspace ${input.workspaceName} has reached 100% of its ${input.resource} quota on the ${input.planName} plan (${input.current.toLocaleString()} / ${input.limit.toLocaleString()}). New writes to ${input.resource} are paused until you upgrade or free up space.`
    : `Your workspace ${input.workspaceName} has used 80% of its ${input.resource} quota on the ${input.planName} plan (${input.current.toLocaleString()} / ${input.limit.toLocaleString()}).`;

  const text = [
    greeting,
    ``,
    statusSentence,
    ``,
    `Upgrade your plan for higher limits:`,
    input.upgradeUrl,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px 0;">${escapeHtml(statusSentence)}</p>
    ${detailRowsHtml([
      { label: "Workspace", value: input.workspaceName },
      { label: "Plan", value: input.planName },
      { label: "Resource", value: input.resource },
      { label: "Usage", value: `${input.current.toLocaleString()} / ${input.limit.toLocaleString()} (${input.threshold}%)` },
    ])}
    <p style="margin:0;">${
      isReached
        ? "Upgrade your plan to immediately raise this limit and keep your agents writing without interruption."
        : "Upgrade anytime to raise your quota before your team hits the cap."
    }</p>`;

  const html = renderEmailLayout({
    preheader: `${input.workspaceName} is at ${input.threshold}% of its ${input.resource} limit.`,
    eyebrow: {
      label: isReached ? "100% Quota Reached" : "80% Quota Warning",
      tone: isReached ? "danger" : "warning",
    },
    title: isReached ? `You reached your ${input.resource} limit` : `Approaching your ${input.resource} limit`,
    bodyHtml,
    cta: { label: "Upgrade plan", url: input.upgradeUrl },
    footerNote: `Need custom enterprise limits? Contact ${DEFAULT_SALES_EMAIL}.`,
  });

  return {
    subject,
    text,
    html,
    replyTo: DEFAULT_SALES_EMAIL,
    tags: [{ name: "template", value: isReached ? "usage_limit_100" : "usage_limit_80" }],
  };
}

// ── 8. Sales inquiry auto-reply ─────────────────────────────────────────────

export interface SalesInquiryAutoReplyInput {
  name: string;
  company: string;
  teamSize: string;
  deploymentTarget: string;
  inquiryId: string;
  replyTo?: string;
}

export function salesInquiryAutoReplyEmail(input: SalesInquiryAutoReplyInput): RenderedEmail {
  const replyTo = input.replyTo ?? DEFAULT_SALES_EMAIL;
  const subject = `We received your Memonix AI inquiry (${input.company})`;

  const text = [
    `Hi ${input.name},`,
    ``,
    `Thanks for reaching out to Memonix AI about ${input.company}. We received your request and will get back to you within 1 business day.`,
    ``,
    `Reference: ${input.inquiryId}`,
    `Company: ${input.company}`,
    `Team size: ${input.teamSize}`,
    `Deployment target: ${input.deploymentTarget}`,
    ``,
    `Feel free to reply directly to this email (${replyTo}) if you'd like to share architecture requirements, security questionnaires, or preferred meeting times.`,
  ].join("\n");

  const bodyHtml = `<p style="margin:0 0 12px 0;">Hi ${escapeHtml(input.name)},</p>
    <p style="margin:0 0 14px 0;">Thanks for reaching out to Memonix AI. We received your inquiry for <strong>${escapeHtml(input.company)}</strong> and a founder will follow up within <strong>1 business day</strong>.</p>
    ${detailRowsHtml([
      { label: "Reference ID", value: input.inquiryId },
      { label: "Organization", value: input.company },
      { label: "Team size", value: input.teamSize },
      { label: "Deployment", value: input.deploymentTarget },
    ])}
    <p style="margin:0;">You can reply directly to this email if you want to add security requirements, procurement details, or times that work for a quick call.</p>`;

  const html = renderEmailLayout({
    preheader: `We received your Memonix AI inquiry for ${input.company} (${input.inquiryId}).`,
    eyebrow: { label: "Sales Inquiry Received", tone: "success" },
    title: "Thanks for reaching out to Memonix AI",
    bodyHtml,
    footerNote: `Reference ${input.inquiryId}. Reply directly to ${replyTo} to add more details.`,
    supportEmail: replyTo,
  });

  return {
    subject,
    text,
    html,
    replyTo,
    tags: [{ name: "template", value: "sales_inquiry_auto_reply" }],
  };
}

// ── 9. Support auto-reply ───────────────────────────────────────────────────

export interface SupportAutoReplyInput {
  name?: string;
  ticketNumber: string;
  subject: string;
  messagePreview?: string;
  replyTo?: string;
}

export function supportAutoReplyEmail(input: SupportAutoReplyInput): RenderedEmail {
  const replyTo = input.replyTo ?? DEFAULT_SUPPORT_EMAIL;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const subject = `[${input.ticketNumber}] We received your support request: ${input.subject}`;

  const textLines = [
    greeting,
    ``,
    `We received your support request and opened ticket ${input.ticketNumber}.`,
    ``,
    `Ticket: ${input.ticketNumber}`,
    `Subject: ${input.subject}`,
    ...(input.messagePreview?.trim() ? [``, `Your message:`, input.messagePreview.trim()] : []),
    ``,
    `We'll get back to you as soon as possible (typically within 1 business day). Reply directly to this email (${replyTo}) to add screenshots, logs, or extra context.`,
  ];

  const previewHtml = input.messagePreview?.trim()
    ? `<div style="margin:14px 0;padding:12px 16px;background-color:#fafafa;border-left:3px solid #6366f1;border-radius:0 8px 8px 0;font-size:13px;color:#52525b;white-space:pre-wrap;">${escapeHtml(input.messagePreview.trim())}</div>`
    : "";

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px 0;">We received your message and logged it under ticket <strong>${escapeHtml(input.ticketNumber)}</strong>. Our team will get back to you within 1 business day.</p>
    ${detailRowsHtml([
      { label: "Ticket number", value: input.ticketNumber },
      { label: "Subject", value: input.subject },
    ])}
    ${previewHtml}
    <p style="margin:0;">Reply directly to this email anytime to add logs, screenshots, or extra details to your ticket.</p>`;

  const html = renderEmailLayout({
    preheader: `Support ticket ${input.ticketNumber} received: ${input.subject}`,
    eyebrow: { label: `Ticket ${input.ticketNumber}`, tone: "brand" },
    title: "We received your support request",
    bodyHtml,
    footerNote: `Keep ${input.ticketNumber} in the subject line when replying to ${replyTo}.`,
    supportEmail: replyTo,
  });

  return {
    subject,
    text: textLines.join("\n"),
    html,
    replyTo,
    tags: [{ name: "template", value: "support_auto_reply" }],
  };
}

// ── 10. Support ticket agent reply (MNX-032) ────────────────────────────────

export interface SupportTicketReplyInput {
  name?: string;
  ticketNumber: string;
  subject: string;
  replyBody: string;
  agentName?: string;
  replyTo?: string;
}

export function supportTicketReplyEmail(input: SupportTicketReplyInput): RenderedEmail {
  const replyTo = input.replyTo ?? DEFAULT_SUPPORT_EMAIL;
  const cleanSubject = input.subject.replace(/^Re:\s*/i, "").trim();
  const subject = `[${input.ticketNumber}] Re: ${cleanSubject}`;
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hi,";
  const signature = input.agentName?.trim()
    ? `${input.agentName.trim()} — Memonix AI Support`
    : "Memonix AI Support";

  const textLines = [
    greeting,
    ``,
    input.replyBody.trim(),
    ``,
    `— ${signature}`,
    ``,
    `Ticket: ${input.ticketNumber}`,
    `Reply directly to this email (${replyTo}) to continue this conversation.`,
  ];

  const bodyHtml = `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>
    <div style="margin:0 0 16px 0;padding:14px 16px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:10px;font-size:14px;line-height:1.65;color:#18181b;white-space:pre-wrap;">${escapeHtml(input.replyBody.trim())}</div>
    <p style="margin:0 0 12px 0;font-size:13px;color:#52525b;">&mdash; ${escapeHtml(signature)}</p>
    <p style="margin:0;font-size:13px;color:#71717a;">Reply directly to this email anytime to add more details to ticket <strong>${escapeHtml(input.ticketNumber)}</strong>.</p>`;

  const html = renderEmailLayout({
    preheader: `${input.ticketNumber}: ${input.replyBody.trim().slice(0, 90)}`,
    eyebrow: { label: `Ticket ${input.ticketNumber}`, tone: "brand" },
    title: `Update on ${input.ticketNumber}`,
    bodyHtml,
    footerNote: `Keep ${input.ticketNumber} in the subject line when replying to ${replyTo}.`,
    supportEmail: replyTo,
  });

  return {
    subject,
    text: textLines.join("\n"),
    html,
    replyTo,
    tags: [{ name: "template", value: "support_ticket_reply" }],
  };
}

// ── Sample catalog (for tests & Resend verification script) ─────────────────

export interface SampleTemplateEntry {
  id: string;
  label: string;
  render: (appOrigin?: string) => RenderedEmail;
}

export const ALL_TRANSACTIONAL_TEMPLATES: SampleTemplateEntry[] = [
  {
    id: "verify_email",
    label: "Verify email (sign-up code)",
    render: (origin) =>
      authCodeEmail({
        purpose: "signup",
        code: "482910",
        email: "alex@example.com",
        link: `${normalizeOrigin(origin)}/login?login_email=alex%40example.com&login_code=482910`,
      }),
  },
  {
    id: "signin_code",
    label: "Sign-in code",
    render: (origin) =>
      authCodeEmail({
        purpose: "login",
        code: "739204",
        email: "alex@example.com",
        link: `${normalizeOrigin(origin)}/login?login_email=alex%40example.com&login_code=739204`,
      }),
  },
  {
    id: "password_reset",
    label: "Password reset",
    render: (origin) =>
      passwordResetEmail({
        name: "Alex",
        code: "518294",
        resetUrl: `${normalizeOrigin(origin)}/login?reset_token=sample_tok_123`,
      }),
  },
  {
    id: "password_changed",
    label: "Password changed notice",
    render: (origin) =>
      passwordChangedEmail({
        name: "Alex",
        signInUrl: `${normalizeOrigin(origin)}/login`,
      }),
  },
  {
    id: "workspace_invite",
    label: "Workspace invite",
    render: (origin) =>
      workspaceInviteEmail({
        inviterName: "Alex Rivera",
        workspaceName: "Core Platform",
        role: "Member",
        acceptUrl: `${normalizeOrigin(origin)}/invite/sample_inv_token`,
      }),
  },
  {
    id: "welcome",
    label: "Welcome + connect your first agent",
    render: (origin) =>
      welcomeEmail({
        name: "Alex",
        dashboardUrl: `${normalizeOrigin(origin)}/`,
        settingsUrl: `${normalizeOrigin(origin)}/?tab=settings`,
      }),
  },
  {
    id: "coupon_code",
    label: "Free membership code",
    render: (origin) =>
      couponCodeEmail({
        code: "MNX-7KQ2-XR9P",
        planName: "Workspace",
        seats: 5,
        durationLabel: "12 months",
        expiresAt: "2027-03-31",
        redeemUrl: `${normalizeOrigin(origin)}/redeem?code=MNX-7KQ2-XR9P`,
        senderName: "Alex",
        message: "Thanks for being a design partner!",
      }),
  },
  {
    id: "grant_ending",
    label: "Free membership ending (7 days before)",
    render: (origin) =>
      grantEndingEmail({
        name: "Alex",
        planName: "Pro",
        endsAt: "2027-01-15",
        billingUrl: `${normalizeOrigin(origin)}/app?tab=settings#billing`,
      }),
  },
  {
    id: "trial_ending",
    label: "Trial ending (3 days before)",
    render: (origin) =>
      trialEndingEmail({
        name: "Alex",
        workspaceName: "Core Platform",
        planName: "Team",
        daysLeft: 3,
        trialEndsAt: "December 19, 2026",
        billingUrl: `${normalizeOrigin(origin)}/?tab=settings&section=billing`,
      }),
  },
  {
    id: "payment_failed",
    label: "Payment failed",
    render: (origin) =>
      paymentFailedEmail({
        name: "Alex",
        workspaceName: "Core Platform",
        planName: "Team",
        amount: "$49.00",
        failureReason: "Card declined (insufficient funds)",
        updatePaymentUrl: `${normalizeOrigin(origin)}/?tab=settings&section=billing`,
      }),
  },
  {
    id: "usage_limit_80",
    label: "80% usage limit warning",
    render: (origin) =>
      usageLimitEmail({
        name: "Alex",
        workspaceName: "Core Platform",
        resource: "memories",
        threshold: 80,
        current: 800,
        limit: 1000,
        planName: "Starter",
        upgradeUrl: `${normalizeOrigin(origin)}/?tab=settings&section=billing`,
      }),
  },
  {
    id: "usage_limit_100",
    label: "100% usage limit reached",
    render: (origin) =>
      usageLimitEmail({
        name: "Alex",
        workspaceName: "Core Platform",
        resource: "memories",
        threshold: 100,
        current: 1000,
        limit: 1000,
        planName: "Starter",
        upgradeUrl: `${normalizeOrigin(origin)}/?tab=settings&section=billing`,
      }),
  },
  {
    id: "sales_inquiry_auto_reply",
    label: "Sales inquiry auto-reply",
    render: () =>
      salesInquiryAutoReplyEmail({
        name: "Maya Lin",
        company: "Initech Cloud",
        teamSize: "51-200",
        deploymentTarget: "AWS VPC / Docker Compose",
        inquiryId: "inq_sample_001",
      }),
  },
  {
    id: "support_auto_reply",
    label: "Support auto-reply",
    render: () =>
      supportAutoReplyEmail({
        name: "Alex",
        ticketNumber: "SUP-1042",
        subject: "MCP token connection question",
        messagePreview: "Hi team, how do we scope an MCP token to a single workspace?",
      }),
  },
  {
    id: "support_ticket_reply",
    label: "Support ticket reply",
    render: () =>
      supportTicketReplyEmail({
        name: "Alex",
        ticketNumber: "SUP-1042",
        subject: "MCP token connection question",
        replyBody:
          "You can generate a workspace-scoped API token under Settings -> API Tokens and select the workspace from the dropdown.",
        agentName: "Alex",
      }),
  },
];
