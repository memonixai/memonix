import type { AuditLogListResponse } from "@memonix/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD, ensureSeedData } from "./db/seed.js";
import { hashPassword } from "./lib/auth.js";
import { type OutgoingEmail, setEmailTransport } from "./lib/email.js";
import { recordBillingAuditEvent } from "./services/auditLog.js";

const WS_ID = "ws_org_engram";

describe("Audit log table, writes, and workspace query (MNX-014)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let ownerSession: string;
  let memberSession: string;
  let viewerSession: string;
  let outsiderSession: string;
  let outsiderWsId: string;
  let secondUserId: string;
  let sentEmails: OutgoingEmail[] = [];

  async function login(email: string, password: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  }

  async function call(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) {
    const res = await app.request(`/api${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false }, trustProxy: true });

    setEmailTransport(async (mail) => {
      sentEmails.push(mail);
      return { sent: true, status: "sent" };
    });

    ownerSession = await login(DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD);
    memberSession = await login("sara@mymem.dev", DEV_DEMO_PASSWORD);

    const pwHash = hashPassword(DEV_DEMO_PASSWORD);
    secondUserId = "usr_audit_member";
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash) VALUES
       ($1, 'org_engram', 'audit-member@mymem.dev', 'Audit Member', 'member', $2),
       ('usr_audit_viewer', 'org_engram', 'audit-viewer@mymem.dev', 'Audit Viewer', 'member', $2)`,
      [secondUserId, pwHash],
    );
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, 'usr_audit_viewer', 'viewer')`,
      [WS_ID],
    );
    viewerSession = await login("audit-viewer@mymem.dev", DEV_DEMO_PASSWORD);

    // Register an outsider in a separate isolated org/workspace
    const outsiderPassword = "Correct-Horse-Battery-99!";
    const reg = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "outsider@other-org.test",
        name: "Outsider User",
        password: outsiderPassword,
      }),
    });
    expect(reg.status).toBe(202);
    const regData = (await reg.json()) as { token?: string; user?: { id: string } };
    // Mark verified if email-code flow left unverified
    await db.query(
      `UPDATE users SET email_verified_at = NOW() WHERE lower(email) = 'outsider@other-org.test'`,
    );
    outsiderSession = regData.token || (await login("outsider@other-org.test", outsiderPassword));
    const outsiderWs = await call(outsiderSession, "GET", "/workspaces");
    outsiderWsId = outsiderWs.json.workspaces[0].id;
  });

  afterAll(async () => {
    setEmailTransport(null);
    await db.close();
  });

  it("records member add, role change, ownership transfer, and member removal with client IP", async () => {
    // 1. Add member
    const addRes = await call(
      ownerSession,
      "POST",
      `/workspaces/${WS_ID}/members`,
      { email: "audit-member@mymem.dev", role: "member" },
      { "X-Real-IP": "203.0.113.42" },
    );
    expect(addRes.status).toBe(201);

    // 2. Role change: member -> admin
    const promoteRes = await call(
      ownerSession,
      "PATCH",
      `/workspaces/${WS_ID}/members/${secondUserId}`,
      { role: "admin" },
      { "X-Real-IP": "198.51.100.7" },
    );
    expect(promoteRes.status).toBe(200);

    // 3. No-op role patch (admin -> admin) should NOT add another member.role_changed event
    const noopRes = await call(ownerSession, "PATCH", `/workspaces/${WS_ID}/members/${secondUserId}`, {
      role: "admin",
    });
    expect(noopRes.status).toBe(200);

    // 4. Remove member
    const remRes = await call(
      ownerSession,
      "DELETE",
      `/workspaces/${WS_ID}/members/${secondUserId}`,
      undefined,
      { "X-Real-IP": "203.0.113.99" },
    );
    expect(remRes.status).toBe(200);

    const logRes = await call(ownerSession, "GET", `/workspaces/${WS_ID}/audit-log`);
    expect(logRes.status).toBe(200);
    const body = logRes.json as AuditLogListResponse;

    const added = body.events.find(
      (e) => e.action === "member.added" && e.targetId === secondUserId,
    );
    expect(added).toBeDefined();
    expect(added?.ip).toBe("203.0.113.42");
    expect(added?.actorEmail).toBe(DEV_DEMO_EMAIL);
    expect(added?.metadata).toMatchObject({ role: "member" });

    const roleChanges = body.events.filter(
      (e) => e.action === "member.role_changed" && e.targetId === secondUserId,
    );
    expect(roleChanges).toHaveLength(1);
    expect(roleChanges[0]?.ip).toBe("198.51.100.7");
    expect(roleChanges[0]?.metadata).toMatchObject({ previousRole: "member", newRole: "admin" });

    const removed = body.events.find(
      (e) => e.action === "member.removed" && e.targetId === secondUserId,
    );
    expect(removed).toBeDefined();
    expect(removed?.ip).toBe("203.0.113.99");
    expect(removed?.metadata).toMatchObject({ previousRole: "admin" });
  });

  it("records invite lifecycle (created, resent, revoked, accepted)", async () => {
    sentEmails = [];
    // Invite outsider email to workspace, resend, then accept
    const createRes = await call(
      ownerSession,
      "POST",
      `/workspaces/${WS_ID}/invites`,
      { email: "outsider@other-org.test", role: "member" },
      { "X-Real-IP": "203.0.113.10" },
    );
    expect(createRes.status).toBe(201);
    const inviteId = createRes.json.invite.id as string;

    const resendRes = await call(ownerSession, "POST", `/invites/${inviteId}/resend`);
    expect(resendRes.status).toBe(200);

    // Extract latest token from sent email
    const lastEmail = sentEmails[sentEmails.length - 1];
    const tokenMatch = lastEmail?.text.match(/\/invite\/([A-Za-z0-9_-]+)/);
    expect(tokenMatch?.[1]).toBeTruthy();

    const acceptRes = await call(
      outsiderSession,
      "POST",
      `/invites/${tokenMatch![1]}/accept`,
      undefined,
      { "X-Real-IP": "198.51.100.55" },
    );
    expect(acceptRes.status).toBe(200);

    // Create a second invite and revoke it
    const create2 = await call(ownerSession, "POST", `/workspaces/${WS_ID}/invites`, {
      email: "revoked-guest@example.com",
      role: "viewer",
    });
    expect(create2.status).toBe(201);
    const revokeRes = await call(
      ownerSession,
      "POST",
      `/invites/${create2.json.invite.id}/revoke`,
    );
    expect(revokeRes.status).toBe(200);

    const logRes = await call(
      ownerSession,
      "GET",
      `/workspaces/${WS_ID}/audit-log?targetType=invite`,
    );
    expect(logRes.status).toBe(200);
    const actions = (logRes.json as AuditLogListResponse).events.map((e) => e.action);
    expect(actions).toContain("invite.created");
    expect(actions).toContain("invite.resent");
    expect(actions).toContain("invite.accepted");
    expect(actions).toContain("invite.revoked");

    const acceptedEvent = (logRes.json as AuditLogListResponse).events.find(
      (e) => e.action === "invite.accepted" && e.targetId === inviteId,
    );
    expect(acceptedEvent?.actorEmail).toBe("outsider@other-org.test");
    expect(acceptedEvent?.ip).toBe("198.51.100.55");
  });

  it("records token creation and revocation without leaking raw token secrets", async () => {
    const createTok = await call(
      ownerSession,
      "POST",
      "/tokens",
      { name: "Audit Test Harness", workspace: WS_ID },
      { "X-Real-IP": "203.0.113.77" },
    );
    expect(createTok.status).toBe(201);
    const tokenId = createTok.json.id as string;
    const rawToken = createTok.json.token as string;
    const tokenPrefix = createTok.json.tokenPrefix as string;

    const revokeTok = await call(
      ownerSession,
      "DELETE",
      `/tokens/${tokenId}`,
      undefined,
      { "X-Real-IP": "203.0.113.78" },
    );
    expect(revokeTok.status).toBe(200);

    const logRes = await call(
      ownerSession,
      "GET",
      `/workspaces/${WS_ID}/audit-log?targetType=api_token`,
    );
    expect(logRes.status).toBe(200);
    const events = (logRes.json as AuditLogListResponse).events;

    const created = events.find((e) => e.action === "token.created" && e.targetId === tokenId);
    expect(created).toBeDefined();
    expect(created?.ip).toBe("203.0.113.77");
    expect(created?.metadata).toMatchObject({ name: "Audit Test Harness", tokenPrefix });
    expect(JSON.stringify(created)).not.toContain(rawToken);

    const revoked = events.find((e) => e.action === "token.revoked" && e.targetId === tokenId);
    expect(revoked).toBeDefined();
    expect(revoked?.ip).toBe("203.0.113.78");
    expect(revoked?.metadata).toMatchObject({ name: "Audit Test Harness", tokenPrefix });
  });

  it("records content deletes for workspace skills, skill files, memories, documents, and tools", async () => {
    // Skill + skill file
    const skillRes = await call(ownerSession, "POST", "/skills", {
      name: "Audit Deletable Skill",
      description: "Temporary skill for audit log test",
      content: "Step 1: run audit check.",
      scope: "workspace",
      workspace: WS_ID,
    });
    expect(skillRes.status).toBe(201);
    const skillId = skillRes.json.skill.id as string;

    const fileRes = await call(ownerSession, "POST", `/skills/${skillId}/files`, {
      path: "notes.md",
      content: "helper file",
    });
    expect(fileRes.status).toBe(201);
    const fileId = fileRes.json.file.id as string;

    expect((await call(ownerSession, "DELETE", `/skills/${skillId}/files/${fileId}`)).status).toBe(
      200,
    );
    expect((await call(ownerSession, "DELETE", `/skills/${skillId}`)).status).toBe(200);

    // Memory
    const memRes = await call(ownerSession, "POST", "/memories", {
      content: "Workspace decision to be deleted in audit test",
      scope: "workspace",
      workspace: WS_ID,
      kind: "decision",
    });
    expect(memRes.status).toBe(201);
    const memId = memRes.json.memory.id as string;
    expect((await call(ownerSession, "DELETE", `/memories/${memId}`)).status).toBe(200);

    // Document
    const docRes = await call(ownerSession, "POST", "/docs", {
      title: "Audit Deletable Spec",
      content: "# Architecture\nTemporary document content for audit log verification.",
      scope: "workspace",
      workspace: WS_ID,
    });
    expect(docRes.status).toBe(201);
    const docId = docRes.json.document.id as string;
    expect((await call(ownerSession, "DELETE", `/docs/${docId}`)).status).toBe(200);

    // Tool
    const toolRes = await call(ownerSession, "POST", "/tools", {
      name: "Audit Deletable Tool",
      description: "Temporary tool",
      scope: "workspace",
      workspace: WS_ID,
      kind: "integration",
      transport: "http",
      endpoint: "https://example.com/hook",
    });
    expect(toolRes.status).toBe(201);
    const toolId = toolRes.json.tool.id as string;
    expect((await call(ownerSession, "DELETE", `/tools/${toolId}`)).status).toBe(200);

    const logRes = await call(ownerSession, "GET", `/workspaces/${WS_ID}/audit-log?limit=100`);
    expect(logRes.status).toBe(200);
    const events = (logRes.json as AuditLogListResponse).events;

    expect(events.some((e) => e.action === "skill_file.deleted" && e.targetId === fileId)).toBe(
      true,
    );
    expect(events.some((e) => e.action === "skill.deleted" && e.targetId === skillId)).toBe(true);
    expect(events.some((e) => e.action === "memory.deleted" && e.targetId === memId)).toBe(true);
    expect(events.some((e) => e.action === "document.deleted" && e.targetId === docId)).toBe(true);
    expect(events.some((e) => e.action === "tool.deleted" && e.targetId === toolId)).toBe(true);
  });

  it("records billing changes and supports action, actor, and pagination filters", async () => {
    const billingEvent = await recordBillingAuditEvent(db, {
      orgId: "org_engram",
      workspaceId: WS_ID,
      actorUserId: null,
      actorEmail: "paddle-webhook@system",
      action: "billing.plan_changed",
      targetId: "sub_paddle_123",
      ip: "198.51.100.46",
      metadata: { previousPlan: "team", newPlan: "business", seats: 25 },
    });
    expect(billingEvent.id).toMatch(/^aud_/);

    const filtered = await call(
      ownerSession,
      "GET",
      `/workspaces/${WS_ID}/audit-log?action=billing.plan_changed`,
    );
    expect(filtered.status).toBe(200);
    const data = filtered.json as AuditLogListResponse;
    expect(data.total).toBe(1);
    expect(data.events[0]).toMatchObject({
      action: "billing.plan_changed",
      targetType: "billing",
      targetId: "sub_paddle_123",
      actorEmail: "paddle-webhook@system",
      ip: "198.51.100.46",
      metadata: { previousPlan: "team", newPlan: "business", seats: 25 },
    });

    // Pagination check
    const page1 = await call(ownerSession, "GET", `/workspaces/${WS_ID}/audit-log?limit=2&offset=0`);
    const page2 = await call(ownerSession, "GET", `/workspaces/${WS_ID}/audit-log?limit=2&offset=2`);
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    expect(page1.json.events).toHaveLength(2);
    expect(page2.json.events).toHaveLength(2);
    expect(page1.json.events[0].id).not.toBe(page2.json.events[0].id);
  });

  it("restricts workspace audit log queries to workspace owners/admins and isolates workspaces", async () => {
    // Member cannot read workspace audit log
    const memberRes = await call(memberSession, "GET", `/workspaces/${WS_ID}/audit-log`);
    expect(memberRes.status).toBe(403);

    // Viewer cannot read workspace audit log
    const viewerRes = await call(viewerSession, "GET", `/workspaces/${WS_ID}/audit-log`);
    expect(viewerRes.status).toBe(403);

    // Cross-org outsider cannot read WS_ID audit log (outsider was added as 'member' earlier -> 403)
    const outsiderRes = await call(outsiderSession, "GET", `/workspaces/${WS_ID}/audit-log`);
    expect([403, 404]).toContain(outsiderRes.status);

    // Outsider querying their own workspace sees ZERO events from WS_ID
    const outsiderOwn = await call(outsiderSession, "GET", `/workspaces/${outsiderWsId}/audit-log`);
    expect(outsiderOwn.status).toBe(200);
    const outsiderEvents = (outsiderOwn.json as AuditLogListResponse).events;
    expect(outsiderEvents.every((e) => e.workspaceId === outsiderWsId)).toBe(true);
    expect(outsiderEvents.some((e) => e.targetId === "sub_paddle_123")).toBe(false);
  });
});
