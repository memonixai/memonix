import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { ensureSeedData } from "./db/seed.js";
import { checkPassword, resetCodeRateLimits } from "./lib/authCodes.js";
import { type OutgoingEmail, setEmailTransport } from "./lib/email.js";

describe("Email-code login (MNX-063)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  const outbox: OutgoingEmail[] = [];

  const json = { "Content-Type": "application/json" };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api${path}`, { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify(body) });

  function lastCodeFor(email: string): string {
    const mail = [...outbox].reverse().find((m) => m.to === email);
    const match = mail?.text.match(/code is: (\d{6})/);
    if (!match) throw new Error(`no code mailed to ${email}`);
    return match[1];
  }

  async function signUp(email: string, password = "violet-otter-42") {
    const res = await post("/auth/register", { name: "Test User", email, password });
    expect(res.status).toBe(202);
    return res;
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    setEmailTransport(async (m) => {
      outbox.push(m);
      return { sent: true, status: "captured" };
    });
  });

  beforeEach(() => resetCodeRateLimits());

  afterAll(async () => {
    setEmailTransport(null);
    await db.close();
  });

  it("rejects weak passwords", () => {
    expect(checkPassword("short1")).toMatch(/at least 10/);
    expect(checkPassword("aaaaabbbbb")).toMatch(/different characters/);
    expect(checkPassword("password123")).toMatch(/too common/);
    expect(checkPassword("dana.smith-2026", "dana.smith@example.com")).toMatch(/email name/);
    expect(checkPassword("violet-otter-42")).toBeNull();
  });

  it("sign-up needs the emailed code before any session exists", async () => {
    const email = "new.user@example.com";
    const reg = await signUp(email);
    expect(await reg.json()).toMatchObject({ verificationRequired: true, email });

    // Password login is refused until the email is confirmed
    const early = await post("/auth/login", { email, password: "violet-otter-42" });
    expect(early.status).toBe(403);
    expect(await early.json()).toMatchObject({ verificationRequired: true });

    const verify = await post("/auth/code/verify", { email, code: lastCodeFor(email) });
    expect(verify.status).toBe(200);
    const { token } = (await verify.json()) as { token: string };
    const me = await app.request("/api/me", { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);

    // Now password login works, and re-registering the address is refused
    expect((await post("/auth/login", { email, password: "violet-otter-42" })).status).toBe(200);
    expect((await post("/auth/register", { name: "Someone Else", email, password: "another-pass-99" })).status).toBe(409);
  });

  it("signs a verified user in with a code, and the code works only once", async () => {
    const email = "code.login@example.com";
    await signUp(email);
    await post("/auth/code/verify", { email, code: lastCodeFor(email) });

    const req = await post("/auth/code/request", { email });
    expect(req.status).toBe(200);
    const code = lastCodeFor(email);
    expect(outbox.at(-1)?.subject).toMatch(/sign-in code/);
    expect(outbox.at(-1)?.text).toContain(`login_code=${code}`);

    expect((await post("/auth/code/verify", { email, code })).status).toBe(200);
    expect((await post("/auth/code/verify", { email, code })).status).toBe(401);
  });

  it("answers the same for unknown emails and sends nothing", async () => {
    const before = outbox.length;
    const res = await post("/auth/code/request", { email: "nobody@example.com" });
    expect(res.status).toBe(200);
    expect(outbox.length).toBe(before);
  });

  it("locks a code after 5 wrong tries and cancels older codes", async () => {
    const email = "lockout@example.com";
    await signUp(email);
    await post("/auth/code/verify", { email, code: lastCodeFor(email) });

    await post("/auth/code/request", { email });
    const first = lastCodeFor(email);
    await post("/auth/code/request", { email });
    const second = lastCodeFor(email);
    if (first !== second) {
      expect((await post("/auth/code/verify", { email, code: first })).status).toBe(401);
    }

    const wrong = second === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      expect((await post("/auth/code/verify", { email, code: wrong })).status).toBe(401);
    }
    expect((await post("/auth/code/verify", { email, code: second })).status).toBe(401);
  });

  it("rejects expired codes", async () => {
    const email = "expired@example.com";
    await signUp(email);
    await db.query(
      `UPDATE auth_codes SET expires_at = NOW() - INTERVAL '1 minute'
       WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [email],
    );
    expect((await post("/auth/code/verify", { email, code: lastCodeFor(email) })).status).toBe(401);
  });

  it("limits sends to 3 per email per 15 minutes", async () => {
    const email = "ratelimit@example.com";
    await signUp(email); // send 1
    await post("/auth/code/request", { email }); // send 2
    await post("/auth/code/request", { email }); // send 3
    const before = outbox.length;
    expect((await post("/auth/code/request", { email })).status).toBe(200);
    expect(outbox.length).toBe(before);
  });

  it("changing the password signs out other sessions", async () => {
    const email = "changer@example.com";
    await signUp(email);
    const verified = await post("/auth/code/verify", { email, code: lastCodeFor(email) });
    const codeSession = ((await verified.json()) as { token: string }).token;
    const login = await post("/auth/login", { email, password: "violet-otter-42" });
    const pwSession = ((await login.json()) as { token: string }).token;

    // A password session must give the current password
    const noCurrent = await post(
      "/auth/password",
      { newPassword: "maple-heron-77" },
      { Authorization: `Bearer ${pwSession}` },
    );
    expect(noCurrent.status).toBe(403);

    // A fresh code session may set a new one without it (forgot-password path)
    const changed = await post(
      "/auth/password",
      { newPassword: "maple-heron-77" },
      { Authorization: `Bearer ${codeSession}` },
    );
    expect(changed.status).toBe(200);
    const { token: newToken } = (await changed.json()) as { token: string };

    const auth = (t: string) => ({ headers: { Authorization: `Bearer ${t}` } });
    expect((await app.request("/api/me", auth(pwSession))).status).toBe(401);
    expect((await app.request("/api/me", auth(codeSession))).status).toBe(401);
    expect((await app.request("/api/me", auth(newToken))).status).toBe(200);
    expect(outbox.at(-1)?.subject).toMatch(/password was changed/);

    expect((await post("/auth/login", { email, password: "violet-otter-42" })).status).toBe(401);
    expect((await post("/auth/login", { email, password: "maple-heron-77" })).status).toBe(200);
  });

  it("isolates each signup into its own org, personal workspace, team and project (MNX-006)", async () => {
    const signupAndVerify = async (name: string, email: string) => {
      const reg = await post("/auth/register", { name, email, password: "violet-otter-42" });
      expect(reg.status).toBe(202);
      const verify = await post("/auth/code/verify", { email, code: lastCodeFor(email) });
      expect(verify.status).toBe(200);
      const { token } = (await verify.json()) as { token: string };
      const meRes = await app.request("/api/me", { headers: { Authorization: `Bearer ${token}` } });
      expect(meRes.status).toBe(200);
      return { token, me: (await meRes.json()) as any };
    };

    const alice = await signupAndVerify("Same Name", "alice.isolated@example.com");
    const bob = await signupAndVerify("Same Name", "bob.isolated@example.com");

    // Neither user is attached to the seeded org/workspace
    for (const u of [alice, bob]) {
      expect(u.me.organization.id).not.toBe("org_engram");
      expect(u.me.principal.role).toBe("admin");
      expect(u.me.workspaces).toHaveLength(1);
      expect(u.me.workspaces[0]).toMatchObject({
        slug: "personal",
        name: "Same Name's Workspace",
        role: "owner",
        memberCount: 1,
      });
      expect(u.me.workspaces[0].id).not.toBe("ws_org_engram");
      expect(u.me.teams).toHaveLength(1);
      expect(u.me.teams[0]).toMatchObject({ slug: "general", name: "General", memberCount: 1 });
      expect(u.me.projects).toHaveLength(1);
      expect(u.me.projects[0]).toMatchObject({ slug: "default", name: "Default Project" });
      expect(u.me.members).toHaveLength(1);
    }

    // Two signups with the same display name get distinct orgs, workspaces, teams and projects
    expect(alice.me.organization.id).not.toBe(bob.me.organization.id);
    expect(alice.me.organization.slug).not.toBe(bob.me.organization.slug);
    expect(alice.me.workspaces[0].id).not.toBe(bob.me.workspaces[0].id);
    expect(alice.me.teams[0].id).not.toBe(bob.me.teams[0].id);
    expect(alice.me.projects[0].id).not.toBe(bob.me.projects[0].id);

    // Seeded org's skills and workspace are completely invisible to new signups
    const skillsRes = await app.request("/api/skills", {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    expect(skillsRes.status).toBe(200);
    expect(((await skillsRes.json()) as { skills: unknown[] }).skills).toEqual([]);

    const seededWsRes = await app.request("/api/workspaces/ws_org_engram/stats", {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    expect(seededWsRes.status).toBe(404);
  });
});
