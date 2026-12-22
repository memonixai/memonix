import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "./config.js";
import { sendEmail, setEmailTransport } from "./lib/email.js";
import {
  ALL_TRANSACTIONAL_TEMPLATES,
  authCodeEmail,
  passwordChangedEmail,
  passwordResetEmail,
  paymentFailedEmail,
  salesInquiryAutoReplyEmail,
  supportAutoReplyEmail,
  trialEndingEmail,
  usageLimitEmail,
  welcomeEmail,
  workspaceInviteEmail,
} from "./lib/emailTemplates.js";

describe("Transactional email templates (MNX-015)", () => {
  afterEach(() => {
    setEmailTransport(null);
    vi.restoreAllMocks();
  });

  it("renders every transactional template with the shared Memonix AI layout, subject, text, and html", () => {
    expect(ALL_TRANSACTIONAL_TEMPLATES.length).toBeGreaterThanOrEqual(11);
    const seenIds = new Set<string>();

    for (const entry of ALL_TRANSACTIONAL_TEMPLATES) {
      expect(seenIds.has(entry.id)).toBe(false);
      seenIds.add(entry.id);

      const rendered = entry.render("https://app.memonix.dev");
      expect(rendered.subject.trim().length).toBeGreaterThan(5);
      expect(rendered.text.trim().length).toBeGreaterThan(20);
      expect(rendered.html).toContain("<!DOCTYPE html>");
      expect(rendered.html).toContain("memonix");
      expect(rendered.html).toContain("memonix.dev");
      expect(rendered.html).toContain("#09090b");
      expect(rendered.tags?.some((t) => t.name === "template")).toBe(true);
    }
  });

  it("HTML-escapes user-provided strings to prevent injection", () => {
    const xss = `<script>alert("xss")</script>`;
    const invite = workspaceInviteEmail({
      inviterName: xss,
      workspaceName: `Team & Co <prod>`,
      role: "Admin",
      acceptUrl: "https://app.memonix.dev/invite/abc?a=1&b=2",
    });
    expect(invite.html).not.toContain("<script>");
    expect(invite.html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(invite.html).toContain("Team &amp; Co &lt;prod&gt;");
    expect(invite.html).toContain("a=1&amp;b=2");

    const support = supportAutoReplyEmail({
      name: `<b>Bob</b>`,
      ticketNumber: "SUP-99",
      subject: `Need help <now>`,
      messagePreview: `<img src=x onerror=alert(1)>`,
    });
    expect(support.html).not.toContain("<img ");
    expect(support.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("produces distinct copy and tags for 80% vs 100% usage limits", () => {
    const warn = usageLimitEmail({
      workspaceName: "Acme",
      resource: "memories",
      threshold: 80,
      current: 800,
      limit: 1000,
      planName: "Starter",
      upgradeUrl: "https://app.memonix.dev/?tab=settings",
    });
    const full = usageLimitEmail({
      workspaceName: "Acme",
      resource: "memories",
      threshold: 100,
      current: 1000,
      limit: 1000,
      planName: "Starter",
      upgradeUrl: "https://app.memonix.dev/?tab=settings",
    });

    expect(warn.subject).toContain("80%");
    expect(warn.html).toContain("80% Quota Warning");
    expect(warn.tags?.[0]?.value).toBe("usage_limit_80");

    expect(full.subject).toContain("100%");
    expect(full.html).toContain("100% Quota Reached");
    expect(full.tags?.[0]?.value).toBe("usage_limit_100");
  });

  it("sets appropriate replyTo addresses on sales, support, welcome, and billing templates", () => {
    expect(
      salesInquiryAutoReplyEmail({
        name: "Maya",
        company: "Initech",
        teamSize: "50",
        deploymentTarget: "AWS",
        inquiryId: "inq_1",
      }).replyTo,
    ).toBe("sales@memonix.dev");

    expect(
      supportAutoReplyEmail({
        ticketNumber: "SUP-101",
        subject: "Billing question",
      }).replyTo,
    ).toBe("support@memonix.dev");

    expect(welcomeEmail().replyTo).toBe("support@memonix.dev");
    expect(
      trialEndingEmail({
        workspaceName: "Acme",
        planName: "Team",
        trialEndsAt: "Dec 20, 2026",
        billingUrl: "https://app.memonix.dev/billing",
      }).replyTo,
    ).toBe("sales@memonix.dev");
    expect(
      paymentFailedEmail({
        workspaceName: "Acme",
        planName: "Team",
        updatePaymentUrl: "https://app.memonix.dev/billing",
      }).replyTo,
    ).toBe("support@memonix.dev");
  });

  it("includes expected fields for auth code, password reset, and password changed emails", () => {
    const verify = authCodeEmail({ purpose: "signup", code: "123456", email: "a@b.com" });
    expect(verify.subject).toContain("123456");
    expect(verify.text).toContain("Your Memonix AI verification code is: 123456");
    expect(verify.html).toContain("Confirm email");

    const reset = passwordResetEmail({ resetUrl: "https://app.memonix.dev/reset/tok", code: "654321" });
    expect(reset.subject).toMatch(/Reset your Memonix AI password/);
    expect(reset.text).toContain("654321");
    expect(reset.html).toContain("https://app.memonix.dev/reset/tok");

    const changed = passwordChangedEmail();
    expect(changed.subject).toBe("Your Memonix AI password was changed");
    expect(changed.html).toContain("security@memonix.dev");
  });

  it("forwards html, reply_to, and tags through the Resend transport payload", async () => {
    const prevKey = config.resendApiKey;
    config.resendApiKey = "re_test_key_123";

    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(url),
          auth: headers.get("Authorization"),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ id: "em_mock_123" }), { status: 200 });
      }),
    );

    try {
      for (const entry of ALL_TRANSACTIONAL_TEMPLATES) {
        const rendered = entry.render("https://app.memonix.dev");
        const res = await sendEmail({ to: "recipient@example.com", ...rendered });
        expect(res).toEqual({ sent: true, status: "sent_via_resend", id: "em_mock_123" });
      }

      expect(calls).toHaveLength(ALL_TRANSACTIONAL_TEMPLATES.length);
      expect(calls[0].url).toBe("https://api.resend.com/emails");
      expect(calls[0].auth).toBe("Bearer re_test_key_123");
      expect(calls[0].body.html).toBeTruthy();
      expect(calls[0].body.text).toBeTruthy();

      const supportCall = calls.find(
        (c) => Array.isArray(c.body.tags) && (c.body.tags as Array<{ value: string }>)[0]?.value === "support_auto_reply",
      );
      expect(supportCall?.body.reply_to).toBe("support@memonix.dev");
    } finally {
      config.resendApiKey = prevKey;
    }
  });
});
