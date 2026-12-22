import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { hashPassword } from "./lib/auth.js";
import { createPersonalTenant, type PersonalTenant } from "./services/workspaces.js";

const PASSWORD = "Account-Test-Password-1";

/** MNX-042: Settings → export my data, and delete my account. */
describe("Account export and deletion", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let owner: PersonalTenant; // owns a shared team workspace
  let mate: PersonalTenant; // member of it
  let teamWsId = "";
  let teamOrgId = "";
  const sessions: Record<string, string> = {};

  async function login(email: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    return ((await res.json()) as { token: string }).token;
  }

  async function call(token: string, method: string, path: string, body?: unknown) {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = {};
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function count(sql: string, params: unknown[]): Promise<number> {
    const res = await db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${sql}`, params);
    return Number(res.rows[0]?.n ?? 0);
  }

  async function addMemory(id: string, userId: string, orgId: string, workspaceId: string, scope: string) {
    await db.query(
      `INSERT INTO memories (id, org_id, owner_id, workspace_id, scope, content)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, orgId, userId, workspaceId, scope, `memory ${id}`],
    );
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    for (const [name, email] of [
      ["Olive", "olive@acct.test"],
      ["Mateo", "mateo@acct.test"],
    ]) {
      const t = await createPersonalTenant(db, {
        name,
        email,
        passwordHash: hashPassword(PASSWORD),
        emailVerified: true,
      });
      if (name === "Olive") owner = t;
      else mate = t;
      sessions[name] = await login(email);
    }
    const created = await call(sessions.Olive, "POST", "/billing/workspaces", { name: "Shared Co" });
    expect(created.status).toBe(201);
    teamWsId = created.json.workspace.id;
    teamOrgId = created.json.workspace.orgId;
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [teamWsId, mate.userId],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("exports the user's data as a JSON download, without tool secrets", async () => {
    await addMemory("mem_export_1", owner.userId, owner.orgId, owner.workspaceId, "private");
    await db.query(
      `INSERT INTO tools (id, org_id, owner_id, workspace_id, scope, name, slug, headers)
       VALUES ('tool_exp', $1, $2, $3, 'private', 'Exp', 'exp', '{"Authorization":"enc:v1:secret"}'::jsonb)`,
      [owner.orgId, owner.userId, owner.workspaceId],
    );
    const res = await call(sessions.Olive, "GET", "/account/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename="memonix-data-export-/);
    expect(res.json.format).toBe("memonix-account-export");
    expect(res.json.profile.email).toBe("olive@acct.test");
    expect(res.json.profile.password_hash).toBeUndefined();
    expect(res.json.memories.map((m: { id: string }) => m.id)).toContain("mem_export_1");
    expect(res.json.workspaces.map((w: { id: string }) => w.id).sort()).toEqual(
      [owner.workspaceId, teamWsId].sort(),
    );
    const tool = res.json.tools.find((t: { id: string }) => t.id === "tool_exp");
    expect(tool.headers).toEqual({ Authorization: "[not exported]" });
    expect(JSON.stringify(res.json)).not.toContain("enc:v1:secret");
  });

  it("refuses export and deletion with an API key", async () => {
    const tok = await call(sessions.Olive, "POST", "/tokens", { name: "agent" });
    expect(tok.status).toBe(201);
    const apiKey = tok.json.token as string;
    expect((await call(apiKey, "GET", "/account/export")).status).toBe(403);
    expect((await call(apiKey, "DELETE", "/account", { confirmEmail: "olive@acct.test" })).status).toBe(403);
  });

  it("needs the email typed back and the current password", async () => {
    const wrongEmail = await call(sessions.Olive, "DELETE", "/account", {
      confirmEmail: "other@acct.test",
      password: PASSWORD,
    });
    expect(wrongEmail.status).toBe(400);
    const noPassword = await call(sessions.Olive, "DELETE", "/account", { confirmEmail: "olive@acct.test" });
    expect(noPassword.status).toBe(403);
    const wrongPassword = await call(sessions.Olive, "DELETE", "/account", {
      confirmEmail: "olive@acct.test",
      password: "nope",
    });
    expect(wrongPassword.status).toBe(403);
  });

  it("blocks the only owner of a workspace with other members", async () => {
    const check = await call(sessions.Olive, "GET", "/account/deletion");
    expect(check.status).toBe(200);
    expect(check.json.blockers).toEqual([
      expect.objectContaining({ kind: "sole_owner", workspaceId: teamWsId, workspaceName: "Shared Co" }),
    ]);
    expect(check.json.deletedWorkspaces.map((w: { id: string }) => w.id)).toEqual([owner.workspaceId]);

    const res = await call(sessions.Olive, "DELETE", "/account", {
      confirmEmail: "olive@acct.test",
      password: PASSWORD,
    });
    expect(res.status).toBe(409);
    expect(res.json.error).toMatch(/only owner of "Shared Co"/);
    expect(await count(`users WHERE id = $1`, [owner.userId])).toBe(1);
  });

  it("blocks while a paid Paddle subscription is live, not once it is set to cancel", async () => {
    await db.query(
      `INSERT INTO subscriptions (id, subject_type, subject_id, plan, status, source, paddle_subscription_id)
       VALUES ('sub_mate', 'user', $1, 'pro', 'active', 'paddle', 'sub_paddle_mate')`,
      [mate.userId],
    );
    const blocked = await call(sessions.Mateo, "GET", "/account/deletion");
    expect(blocked.json.blockers).toEqual([
      expect.objectContaining({ kind: "active_subscription", subjectType: "user", plan: "pro" }),
    ]);
    await db.query(
      `UPDATE subscriptions SET metadata = '{"scheduledChange":{"action":"cancel"}}'::jsonb WHERE id = 'sub_mate'`,
    );
    const free = await call(sessions.Mateo, "GET", "/account/deletion");
    expect(free.json.blockers).toEqual([]);
  });

  it("deletes a member: shared content passes to the owner, private content and the personal org go", async () => {
    await addMemory("mem_mate_shared", mate.userId, teamOrgId, teamWsId, "workspace");
    await addMemory("mem_mate_private_in_team", mate.userId, teamOrgId, teamWsId, "private");
    await addMemory("mem_mate_personal", mate.userId, mate.orgId, mate.workspaceId, "private");

    const res = await call(sessions.Mateo, "DELETE", "/account", {
      confirmEmail: "MATEO@acct.test",
      password: PASSWORD,
    });
    expect(res.status).toBe(200);

    expect(await count(`users WHERE id = $1`, [mate.userId])).toBe(0);
    expect(await count(`organizations WHERE id = $1`, [mate.orgId])).toBe(0);
    expect(await count(`workspaces WHERE id = $1`, [mate.workspaceId])).toBe(0);
    expect(await count(`memories WHERE id IN ('mem_mate_private_in_team', 'mem_mate_personal')`, [])).toBe(0);
    const shared = await db.query<{ owner_id: string }>(
      `SELECT owner_id FROM memories WHERE id = 'mem_mate_shared'`,
    );
    expect(shared.rows[0]?.owner_id).toBe(owner.userId);
    expect(await count(`workspace_members WHERE workspace_id = $1`, [teamWsId])).toBe(1);
    expect(
      await count(`audit_log WHERE workspace_id = $1 AND action = 'member.account_deleted'`, [teamWsId]),
    ).toBe(1);

    // The old session no longer works.
    expect((await call(sessions.Mateo, "GET", "/me")).status).toBe(401);
  });

  it("deletes the last member with their workspaces and organizations", async () => {
    const res = await call(sessions.Olive, "DELETE", "/account", {
      confirmEmail: "olive@acct.test",
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    for (const orgId of [owner.orgId, teamOrgId]) {
      expect(await count(`organizations WHERE id = $1`, [orgId])).toBe(0);
    }
    expect(await count(`workspaces WHERE id IN ($1, $2)`, [owner.workspaceId, teamWsId])).toBe(0);
    expect(await count(`memories WHERE owner_id = $1`, [owner.userId])).toBe(0);
    expect(await count(`api_tokens WHERE user_id = $1`, [owner.userId])).toBe(0);
    expect(await count(`tools WHERE id = 'tool_exp'`, [])).toBe(0);
  });
});
