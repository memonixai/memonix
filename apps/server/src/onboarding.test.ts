import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { ensureSeedData } from "./db/seed.js";
import { resetCodeRateLimits } from "./lib/authCodes.js";
import { type OutgoingEmail, setEmailTransport } from "./lib/email.js";

describe("Onboarding wizard & first-call detection (MNX-041)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  const outbox: OutgoingEmail[] = [];

  const json = { "Content-Type": "application/json" };
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  function lastCodeFor(email: string): string {
    const mail = [...outbox].reverse().find((m) => m.to === email);
    const match = mail?.text.match(/code is: (\d{6})/);
    if (!match) throw new Error(`no code mailed to ${email}`);
    return match[1];
  }

  async function registerAndVerify(email: string): Promise<{ sessionToken: string; userId: string }> {
    const reg = await app.request("/api/auth/register", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ name: "Onboard User", email, password: "violet-otter-42" }),
    });
    expect(reg.status).toBe(202);

    const verify = await app.request("/api/auth/code/verify", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ email, code: lastCodeFor(email) }),
    });
    expect(verify.status).toBe(200);
    const body = (await verify.json()) as { token: string };
    const meRes = await app.request("/api/me", { headers: auth(body.token) });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { principal: { userId: string } };
    return { sessionToken: body.token, userId: me.principal.userId };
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

  it("guides a new user from signup through token creation, live MCP call detection, and completion", async () => {
    const { sessionToken, userId } = await registerAndVerify("alice.onboard@example.com");

    // 1. /api/me exposes onboarding.shouldShow = true for a brand-new verified user
    const meRes = await app.request("/api/me", { headers: auth(sessionToken) });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      onboarding: {
        emailVerified: boolean;
        completed: boolean;
        hasToken: boolean;
        shouldShow: boolean;
        firstMcpCall: { detected: boolean };
      };
    };
    expect(me.onboarding).toMatchObject({
      emailVerified: true,
      completed: false,
      hasToken: false,
      shouldShow: true,
      firstMcpCall: { detected: false },
    });

    // 2. Onboarding events are validated and recorded with userId
    const badEvt = await app.request("/api/onboarding/event", {
      method: "POST",
      headers: { ...json, ...auth(sessionToken) },
      body: JSON.stringify({ eventType: "not_a_real_event" }),
    });
    expect(badEvt.status).toBe(400);

    const goodEvt = await app.request("/api/onboarding/event", {
      method: "POST",
      headers: { ...json, ...auth(sessionToken) },
      body: JSON.stringify({
        eventType: "onboarding_workspace_chosen",
        metadata: { workspaceType: "personal" },
      }),
    });
    expect(goodEvt.status).toBe(202);

    // 3. Creating an API token flips hasToken = true and emits token_created
    const tokRes = await app.request("/api/tokens", {
      method: "POST",
      headers: { ...json, ...auth(sessionToken) },
      body: JSON.stringify({ name: "Onboarding (test)" }),
    });
    expect(tokRes.status).toBe(201);
    const { token: mcpToken } = (await tokRes.json()) as { token: string };

    const statusBefore = await app.request("/api/onboarding/status", { headers: auth(sessionToken) });
    expect(statusBefore.status).toBe(200);
    expect((await statusBefore.json()).onboarding).toMatchObject({
      hasToken: true,
      shouldShow: true,
      firstMcpCall: { detected: false },
    });

    // 4. First real MCP call using the generated Bearer token is logged to request_logs
    const mcpRes = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcpToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": "claude-code/1.0",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpRes.status).toBe(200);

    // 5. Polling /api/onboarding/status detects the first MCP call and emits first_mcp_call once
    const poll1 = await app.request("/api/onboarding/status", { headers: auth(sessionToken) });
    expect(poll1.status).toBe(200);
    const poll1Body = (await poll1.json()) as {
      onboarding: {
        shouldShow: boolean;
        firstMcpCall: { detected: boolean; method: string | null; userAgent: string | null };
      };
    };
    expect(poll1Body.onboarding.firstMcpCall.detected).toBe(true);
    expect(poll1Body.onboarding.firstMcpCall.method).toBe("tools/list");
    expect(poll1Body.onboarding.firstMcpCall.userAgent).toBe("claude-code/1.0");
    expect(poll1Body.onboarding.shouldShow).toBe(false);

    // Second poll does not duplicate first_mcp_call in page_events
    await app.request("/api/onboarding/status", { headers: auth(sessionToken) });

    // 6. Completing onboarding persists onboarding_completed_at and emits onboarding_completed
    const doneRes = await app.request("/api/onboarding/complete", {
      method: "POST",
      headers: { ...json, ...auth(sessionToken) },
      body: JSON.stringify({ skipped: false, harness: "claude-code", workspaceType: "personal" }),
    });
    expect(doneRes.status).toBe(200);
    const doneBody = (await doneRes.json()) as {
      onboarding: { completed: boolean; completedAt: string | null; shouldShow: boolean };
    };
    expect(doneBody.onboarding.completed).toBe(true);
    expect(doneBody.onboarding.completedAt).toBeTruthy();
    expect(doneBody.onboarding.shouldShow).toBe(false);

    const eventsRes = await db.query<{ event_type: string; count: string }>(
      `SELECT event_type, COUNT(*)::text AS count
       FROM page_events
       WHERE user_id = $1
       GROUP BY event_type`,
      [userId],
    );
    const counts = Object.fromEntries(eventsRes.rows.map((r) => [r.event_type, Number(r.count)]));
    expect(counts.onboarding_workspace_chosen).toBe(1);
    expect(counts.token_created).toBe(1);
    expect(counts.first_mcp_call).toBe(1);
    expect(counts.onboarding_completed).toBe(1);
  });

  it("allows skipping onboarding and records onboarding_skipped", async () => {
    const { sessionToken, userId } = await registerAndVerify("bob.skip@example.com");

    const skipRes = await app.request("/api/onboarding/complete", {
      method: "POST",
      headers: { ...json, ...auth(sessionToken) },
      body: JSON.stringify({ skipped: true }),
    });
    expect(skipRes.status).toBe(200);
    const skipBody = (await skipRes.json()) as {
      onboarding: { completed: boolean; shouldShow: boolean; firstMcpCall: { detected: boolean } };
    };
    expect(skipBody.onboarding).toMatchObject({
      completed: true,
      shouldShow: false,
      firstMcpCall: { detected: false },
    });

    const evtRes = await db.query<{ event_type: string }>(
      `SELECT event_type FROM page_events WHERE user_id = $1 AND event_type = 'onboarding_skipped'`,
      [userId],
    );
    expect(evtRes.rows.length).toBe(1);
  });
});
