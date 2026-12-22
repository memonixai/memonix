import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD, ensureSeedData } from "./db/seed.js";
import { resetCodeRateLimits } from "./lib/authCodes.js";
import { type OutgoingEmail, setEmailTransport } from "./lib/email.js";
import { hashInviteToken, setWorkspaceSeatHook } from "./services/invites.js";

const WS_ID = "ws_org_engram";
const MEMBER_EMAIL = "sara@mymem.dev";

function extractInviteToken(email: OutgoingEmail): string {
  const match = email.text.match(/\/invite\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error(`No invite token found in email text:\n${email.text}`);
  return decodeURIComponent(match[1]);
}

function extractSixDigitCode(email: OutgoingEmail): string {
  const match = email.text.match(/\b(\d{6})\b/);
  if (!match) throw new Error(`No 6-digit code in email text:\n${email.text}`);
  return match[1];
}

describe("Workspace & Group Invitations (MNX-011)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let adminSession: string;
  let memberSession: string;
  let seedTeamId: string;
  let sentEmails: OutgoingEmail[];

  async function login(email: string, password: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  }

  async function call(token: string | null, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await app.request(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  }

  async function registerAndVerify(name: string, email: string, password: string): Promise<string> {
    const before = sentEmails.length;
    const reg = await call(null, "POST", "/auth/register", { name, email, password });
    expect(reg.status).toBe(202);
    const codeEmail = sentEmails.slice(before).find((e) => e.to.toLowerCase() === email.toLowerCase());
    expect(codeEmail).toBeTruthy();
    const code = extractSixDigitCode(codeEmail!);
    const ver = await call(null, "POST", "/auth/code/verify", { email, code });
    expect(ver.status).toBe(200);
    return ver.json.token as string;
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    sentEmails = [];
    setEmailTransport(async (email) => {
      sentEmails.push(email);
      return { sent: true, status: "test-captured" };
    });
    adminSession = await login(DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD);
    memberSession = await login(MEMBER_EMAIL, DEV_DEMO_PASSWORD);
    const adminMe = await call(adminSession, "GET", "/me");
    seedTeamId = adminMe.json.teams[0].id;
  });

  afterEach(() => {
    setWorkspaceSeatHook(null);
    resetCodeRateLimits();
  });

  afterAll(async () => {
    setEmailTransport(null);
    await db.close();
  });

  it("never creates user rows without consent on POST /workspaces|teams|projects/:id/members", async () => {
    const beforeCount = Number(
      (await db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM users`)).rows[0].n,
    );

    const wsRes = await call(adminSession, "POST", `/workspaces/${WS_ID}/members`, {
      email: "uninvited-ws@example.com",
      name: "Silent User",
    });
    expect(wsRes.status).toBe(404);
    expect(wsRes.json.code).toBe("INVITE_REQUIRED");

    const teamRes = await call(adminSession, "POST", `/teams/${seedTeamId}/members`, {
      email: "uninvited-team@example.com",
    });
    expect(teamRes.status).toBe(404);
    expect(teamRes.json.code).toBe("INVITE_REQUIRED");

    const projRes = await call(adminSession, "POST", "/projects/prj_billing_api/members", {
      email: "uninvited-proj@example.com",
    });
    expect(projRes.status).toBe(404);
    expect(projRes.json.code).toBe("INVITE_REQUIRED");

    const afterCount = Number(
      (await db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM users`)).rows[0].n,
    );
    expect(afterCount).toBe(beforeCount);
  });

  it("enforces admin permissions for workspace invites, stores hashed tokens, and sends invite email", async () => {
    // Non-admin member cannot invite or list invites
    expect(
      (
        await call(memberSession, "POST", `/workspaces/${WS_ID}/invites`, {
          email: "newcomer@example.com",
          role: "member",
        })
      ).status,
    ).toBe(403);
    expect((await call(memberSession, "GET", `/workspaces/${WS_ID}/invites`)).status).toBe(403);

    const beforeEmails = sentEmails.length;
    const created = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "newcomer@example.com",
      role: "member",
    });
    expect(created.status).toBe(201);
    expect(created.json.emailSent).toBe(true);
    expect(created.json.invite).toMatchObject({
      email: "newcomer@example.com",
      role: "member",
      status: "pending",
      targetType: "workspace",
      workspaceId: WS_ID,
    });

    // Duplicate pending invite is rejected with 409
    const dup = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "NEWCOMER@example.com",
      role: "member",
    });
    expect(dup.status).toBe(409);

    // Inviting an existing workspace member is rejected with 409
    const alreadyMember = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: MEMBER_EMAIL,
      role: "member",
    });
    expect(alreadyMember.status).toBe(409);

    // Email was sent with a real accept URL, and DB stores ONLY the sha256 hash
    const inviteMail = sentEmails.slice(beforeEmails).find((e) => e.to === "newcomer@example.com");
    expect(inviteMail).toBeTruthy();
    const rawToken = extractInviteToken(inviteMail!);
    const dbRow = await db.query<{ token_hash: string; expires_at: string }>(
      `SELECT token_hash, expires_at FROM workspace_invites WHERE id = $1`,
      [created.json.invite.id],
    );
    expect(dbRow.rows[0].token_hash).toBe(hashInviteToken(rawToken));
    expect(dbRow.rows[0].token_hash).not.toBe(rawToken);
    // 7-day expiry
    const deltaDays = (new Date(dbRow.rows[0].expires_at).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(deltaDays).toBeGreaterThan(6.9);
    expect(deltaDays).toBeLessThan(7.1);

    // Public preview works without auth and reports accountExists: false
    const preview = await call(null, "GET", `/invites/${encodeURIComponent(rawToken)}`);
    expect(preview.status).toBe(200);
    expect(preview.json.invite).toMatchObject({
      email: "newcomer@example.com",
      role: "member",
      status: "pending",
      targetType: "workspace",
      accountExists: false,
    });

    // Wrong-email user cannot accept
    const wrongAccept = await call(memberSession, "POST", `/invites/${encodeURIComponent(rawToken)}/accept`);
    expect(wrongAccept.status).toBe(403);

    // Invitee signs up with consent, then accepts
    const newcomerToken = await registerAndVerify(
      "New Comer",
      "newcomer@example.com",
      "StrongPass123!",
    );
    const accepted = await call(newcomerToken, "POST", `/invites/${encodeURIComponent(rawToken)}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.json).toMatchObject({
      ok: true,
      targetType: "workspace",
      workspaceId: WS_ID,
      role: "member",
    });

    // Invitee sees the workspace as a member (NOT admin, even though they're admin of their own personal org!)
    const me = await call(newcomerToken, "GET", "/me");
    expect(me.status).toBe(200);
    const joinedWs = me.json.workspaces.find((w: any) => w.id === WS_ID);
    expect(joinedWs).toMatchObject({ id: WS_ID, role: "member" });
    expect(me.json.principal.adminWorkspaceIds).not.toContain(WS_ID);

    // Invitee can read workspace skills from the joined workspace
    const wsSkills = await call(newcomerToken, "GET", `/skills?scope=workspace&workspace=${WS_ID}`);
    expect(wsSkills.status).toBe(200);
    expect(wsSkills.json.skills.some((s: any) => s.slug === "company-commit-conventions")).toBe(true);

    // Idempotent re-accept by the same user succeeds
    const reAccept = await call(newcomerToken, "POST", `/invites/${encodeURIComponent(rawToken)}/accept`);
    expect(reAccept.status).toBe(200);
    expect(reAccept.json.alreadyAccepted).toBe(true);
  });

  it("supports revoke and resend (rotating the token) and rejects expired invites", async () => {
    const before = sentEmails.length;
    const inv1 = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "revoked-user@example.com",
      role: "member",
    });
    expect(inv1.status).toBe(201);
    const tok1 = extractInviteToken(sentEmails[before]);

    // Non-admin cannot revoke
    expect((await call(memberSession, "POST", `/invites/${inv1.json.invite.id}/revoke`)).status).toBe(403);

    // Admin revokes
    const revoked = await call(adminSession, "POST", `/invites/${inv1.json.invite.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.json.invite.status).toBe("revoked");

    const previewRevoked = await call(null, "GET", `/invites/${encodeURIComponent(tok1)}`);
    expect(previewRevoked.status).toBe(200);
    expect(previewRevoked.json.invite.status).toBe("revoked");

    const acceptRevoked = await call(adminSession, "POST", `/invites/${encodeURIComponent(tok1)}/accept`);
    expect(acceptRevoked.status).toBe(410);

    // Resend rotates token and invalidates the old link
    const beforeResend = sentEmails.length;
    const inv2 = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "resent-user@example.com",
      role: "admin",
    });
    expect(inv2.status).toBe(201);
    const oldToken = extractInviteToken(sentEmails[beforeResend]);

    // Force-expire it in DB, then verify expired status, then resend to revive it
    await db.query(
      `UPDATE workspace_invites SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1`,
      [inv2.json.invite.id],
    );
    const expiredPreview = await call(null, "GET", `/invites/${encodeURIComponent(oldToken)}`);
    expect(expiredPreview.status).toBe(200);
    expect(expiredPreview.json.invite.status).toBe("expired");

    const beforeResend2 = sentEmails.length;
    const resent = await call(adminSession, "POST", `/invites/${inv2.json.invite.id}/resend`);
    expect(resent.status).toBe(200);
    expect(resent.json.invite.status).toBe("pending");
    const newToken = extractInviteToken(sentEmails[beforeResend2]);
    expect(newToken).not.toBe(oldToken);

    // Old token is now invalid (404), new token is valid
    expect((await call(null, "GET", `/invites/${encodeURIComponent(oldToken)}`)).status).toBe(404);
    const newPreview = await call(null, "GET", `/invites/${encodeURIComponent(newToken)}`);
    expect(newPreview.status).toBe(200);
    expect(newPreview.json.invite.status).toBe("pending");
  });

  it("invokes the workspace seat consumption hook on accept and enforces 402 when seats are full", async () => {
    const before = sentEmails.length;
    const inv = await call(adminSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "seat-capped@example.com",
      role: "member",
    });
    expect(inv.status).toBe(201);
    const rawToken = extractInviteToken(sentEmails[before]);
    const userToken = await registerAndVerify(
      "Seat Capped",
      "seat-capped@example.com",
      "StrongPass123!",
    );

    const hookCalls: string[] = [];
    setWorkspaceSeatHook(async (_db, ctx) => {
      hookCalls.push(`${ctx.workspaceId}:${ctx.userId}`);
      return {
        allowed: false,
        seatsUsed: 5,
        seatLimit: 5,
        upgradeUrl: "/app/billing",
        message: "All 5 seats are in use.",
      };
    });

    const blocked = await call(userToken, "POST", `/invites/${encodeURIComponent(rawToken)}/accept`);
    expect(blocked.status).toBe(402);
    expect(blocked.json).toMatchObject({ limit: 5, used: 5, upgradeUrl: "/app/billing" });
    expect(hookCalls).toHaveLength(1);

    // Invite remains pending and user was not added
    const preview = await call(null, "GET", `/invites/${encodeURIComponent(rawToken)}`);
    expect(preview.json.invite.status).toBe("pending");
  });

  it("supports group (team) invites across orgs without consuming workspace seats", async () => {
    const existingToken = await registerAndVerify(
      "Group Guest",
      "group-guest@example.com",
      "StrongPass123!",
    );

    const before = sentEmails.length;
    const created = await call(adminSession, "POST", `/teams/${seedTeamId}/invites`, {
      email: "group-guest@example.com",
      role: "member",
    });
    expect(created.status).toBe(201);
    expect(created.json.invite).toMatchObject({
      targetType: "team",
      teamId: seedTeamId,
      email: "group-guest@example.com",
      status: "pending",
    });

    const rawToken = extractInviteToken(sentEmails[before]);
    const preview = await call(null, "GET", `/invites/${encodeURIComponent(rawToken)}`);
    expect(preview.status).toBe(200);
    expect(preview.json.invite).toMatchObject({
      targetType: "team",
      teamId: seedTeamId,
      accountExists: true,
    });

    // Ensure workspace seat hook is NOT invoked for group invites
    let seatHookCalled = false;
    setWorkspaceSeatHook(async () => {
      seatHookCalled = true;
      return { allowed: false, seatsUsed: 1, seatLimit: 1 };
    });

    const accepted = await call(existingToken, "POST", `/invites/${encodeURIComponent(rawToken)}/accept`);
    expect(accepted.status).toBe(200);
    expect(seatHookCalled).toBe(false);
    expect(accepted.json).toMatchObject({ ok: true, targetType: "team", teamId: seedTeamId });

    // Guest now sees the group in /me
    const me = await call(existingToken, "GET", "/me");
    expect(me.status).toBe(200);
    expect(me.json.teams.some((t: any) => t.id === seedTeamId)).toBe(true);
  });
});
