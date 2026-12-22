import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { hashPassword } from "./lib/auth.js";
import { createPersonalTenant, type PersonalTenant } from "./services/workspaces.js";

const PASSWORD = "Lock-Test-Password-1";

/**
 * Users who joined another workspace pick one workspace per API key (and per dashboard
 * session). A locked key sees that workspace only; personal users keep unrestricted keys.
 */
describe("Workspace-locked API keys and sessions", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let alice: PersonalTenant; // personal account that also joined Acme
  let acme: PersonalTenant; // Acme owner's tenant; its workspace is the "company" one
  let carol: PersonalTenant; // personal-only user
  let aliceSession: string;
  let carolSession: string;

  async function login(email: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  }

  async function call(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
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

  async function memoryTexts(token: string, headers: Record<string, string> = {}) {
    const res = await call(token, "GET", "/memories", undefined, headers);
    expect(res.status).toBe(200);
    return (res.json.memories as Array<{ content: string }>).map((m) => m.content);
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    const passwordHash = hashPassword(PASSWORD);
    alice = await createPersonalTenant(db, {
      name: "Alice",
      email: "alice@lock.test",
      passwordHash,
      emailVerified: true,
    });
    acme = await createPersonalTenant(db, {
      name: "Acme",
      email: "owner@acme.test",
      passwordHash,
      emailVerified: true,
    });
    carol = await createPersonalTenant(db, {
      name: "Carol",
      email: "carol@lock.test",
      passwordHash,
      emailVerified: true,
    });
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [acme.workspaceId, alice.userId],
    );

    aliceSession = await login("alice@lock.test");
    carolSession = await login("carol@lock.test");
    const acmeSession = await login("owner@acme.test");

    // Alice's personal note (created before any lock: no workspace tag).
    expect(
      (await call(aliceSession, "POST", "/memories", { content: "alice personal note", scope: "private" }))
        .status,
    ).toBe(201);
    // Acme's shared knowledge.
    expect(
      (
        await call(acmeSession, "POST", "/memories", {
          content: "acme workspace decision",
          scope: "workspace",
          workspace: acme.workspaceId,
        })
      ).status,
    ).toBe(201);
  });

  afterAll(async () => {
    await db.close?.();
  });

  it("locks keys of multi-workspace users to the chosen workspace", async () => {
    const created = await call(aliceSession, "POST", "/tokens", {
      name: "Acme laptop",
      workspace: acme.workspaceId,
    });
    expect(created.status).toBe(201);
    expect(created.json.workspaceId).toBe(acme.workspaceId);

    const listed = await call(aliceSession, "GET", "/tokens");
    const row = listed.json.tokens.find((t: { id: string }) => t.id === created.json.id);
    expect(row.workspaceId).toBe(acme.workspaceId);

    const acmeKey = created.json.token as string;
    const seen = await memoryTexts(acmeKey);
    expect(seen).toContain("acme workspace decision");
    expect(seen).not.toContain("alice personal note");

    // A private note saved through the Acme key stays inside Acme.
    expect(
      (await call(acmeKey, "POST", "/memories", { content: "alice note made at acme", scope: "private" }))
        .status,
    ).toBe(201);
    expect(await memoryTexts(acmeKey)).toContain("alice note made at acme");

    const personalKey = (
      await call(aliceSession, "POST", "/tokens", { name: "Home", workspace: alice.workspaceId })
    ).json.token as string;
    const personalSeen = await memoryTexts(personalKey);
    expect(personalSeen).toContain("alice personal note");
    expect(personalSeen).not.toContain("acme workspace decision");
    expect(personalSeen).not.toContain("alice note made at acme");

    // The key can't reach into another workspace by naming it.
    const other = await call(acmeKey, "GET", `/memories?scope=workspace&workspace=${alice.workspaceId}`);
    expect(other.json.memories ?? []).toHaveLength(0);
  });

  it("confines dashboard sessions that send X-MyMem-Workspace", async () => {
    const unlocked = await memoryTexts(aliceSession);
    expect(unlocked).toEqual(expect.arrayContaining(["alice personal note", "acme workspace decision"]));

    const locked = await memoryTexts(aliceSession, { "X-MyMem-Workspace": acme.workspaceId });
    expect(locked).toContain("acme workspace decision");
    expect(locked).not.toContain("alice personal note");

    // /me still lists every workspace so the picker can switch.
    const me = await call(aliceSession, "GET", "/me", undefined, {
      "X-MyMem-Workspace": acme.workspaceId,
    });
    expect(me.status).toBe(200);
    expect(me.json.workspaces.map((w: { id: string }) => w.id)).toEqual(
      expect.arrayContaining([alice.workspaceId, acme.workspaceId]),
    );

    const foreign = await call(aliceSession, "GET", "/memories", undefined, {
      "X-MyMem-Workspace": carol.workspaceId,
    });
    expect(foreign.status).toBe(403);
  });

  it("keeps personal users' keys unrestricted", async () => {
    const created = await call(carolSession, "POST", "/tokens", { name: "Carol laptop" });
    expect(created.status).toBe(201);
    expect(created.json.workspaceId).toBeNull();
  });

  it("stops a locked key once the user leaves its workspace", async () => {
    const acmeKey = (
      await call(aliceSession, "POST", "/tokens", { name: "Acme CI", workspace: acme.workspaceId })
    ).json.token as string;
    expect((await call(acmeKey, "GET", "/memories")).status).toBe(200);

    await db.query(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [
      acme.workspaceId,
      alice.userId,
    ]);
    expect((await call(acmeKey, "GET", "/memories")).status).toBe(401);
  });
});
