import { config } from "../config.js";

export interface EmailTag {
  name: string;
  value: string;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  from?: string;
  replyTo?: string;
  tags?: EmailTag[];
}

export interface SendEmailResult {
  sent: boolean;
  status: string;
  id?: string;
}

export type EmailTransport = (email: OutgoingEmail) => Promise<SendEmailResult>;

const resendTransport: EmailTransport = async (email) => {
  if (!config.resendApiKey) {
    // No provider configured (local dev / self-host without mail). Log so a developer can
    // still finish the flow; never do this in production, where it would leak codes to logs.
    if (process.env.NODE_ENV !== "production") {
      console.log(`[email:dev] to=${email.to} subject="${email.subject}"\n${email.text}`);
    }
    return { sent: false, status: "no_email_provider" };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: email.from ?? config.resendFromEmail,
        to: [email.to],
        subject: email.subject,
        text: email.text,
        ...(email.html ? { html: email.html } : {}),
        ...(email.replyTo ? { reply_to: email.replyTo } : {}),
        ...(email.tags?.length ? { tags: email.tags } : {}),
      }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { sent: true, status: "sent_via_resend", ...(data.id ? { id: data.id } : {}) };
    }
    console.error(`[email] Resend returned ${res.status}`);
    return { sent: false, status: `resend_error_${res.status}` };
  } catch (err) {
    console.error("[email] Resend network error:", err);
    return { sent: false, status: "resend_network_error" };
  }
};

let transport: EmailTransport = resendTransport;

/** Tests swap the transport to capture outgoing mail; pass null to restore Resend. */
export function setEmailTransport(next: EmailTransport | null): void {
  transport = next ?? resendTransport;
}

export function sendEmail(email: OutgoingEmail): Promise<SendEmailResult> {
  return transport(email);
}
