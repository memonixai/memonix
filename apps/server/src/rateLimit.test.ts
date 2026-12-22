import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { generateApiToken, newId } from "./lib/auth.js";
import { setEmailTransport } from "./lib/email.js";
import {
  DEFAULT_RATE_LIMITS,
  MCP_ORG_BURST_LIMITS,
  MCP_ORG_RATE_LIMITS,
  MCP_PLAN_BURST_LIMITS,
  MCP_PLAN_RATE_LIMITS,
  TokenBucketLimiter,
} from "./lib/rateLimit.js";
import { isCommunityEdition } from "./edition.js";

// Checks hosted-cloud behaviour (plans, billing, marketing routes); skipped in the open-source core.
const cloudIt = it.skipIf(isCommunityEdition());

describe("TokenBucketLimiter unit behaviour", () => {
  it("consumes up to capacity, returns 429 metadata, and refills over time", () => {
    let clock = 1_000_000;
    const limiter = new TokenBucketLimiter({ now: () => clock });
    const spec = { capacity: 5, windowMs: 60_000 }; // 1 token per 12s

    for (let i = 0; i < 5; i++) {
      const r = limiter.consume("k1", spec);
      expect(r.allowed).toBe(true);
      expect(r.remaining).toBe(4 - i);
      expect(r.retryAfterSeconds).toBe(0);
    }

    const blocked = limiter.consume("k1", spec);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(12);

    // Halfway to next token: still blocked, shorter Retry-After
    clock += 6_000;
    const stillBlocked = limiter.consume("k1", spec);
    expect(stillBlocked.allowed).toBe(false);
    expect(stillBlocked.retryAfterSeconds).toBe(6);

    // After full 12s: 1 token refilled
    clock += 6_000;
    const allowedAgain = limiter.consume("k1", spec);
    expect(allowedAgain.allowed).toBe(true);
    expect(allowedAgain.remaining).toBe(0);

    // After a full window: back to full capacity
    clock += 60_000;
    const fullAgain = limiter.consume("k1", spec);
    expect(fullAgain.allowed).toBe(true);
    expect(fullAgain.remaining).toBe(4);
  });

  it("evicts old keys when maxKeys is exceeded", () => {
    let clock = 1_000_000;
    const limiter = new TokenBucketLimiter({ now: () => clock, maxKeys: 3 });
    const spec = { capacity: 5, windowMs: 60_000 };

    limiter.consume("a", spec);
    limiter.consume("b", spec);
    limiter.consume("c", spec);
    expect(limiter.size).toBe(3);

    clock += 1000;
    limiter.consume("d", spec);
    expect(limiter.size).toBe(3);
  });

  it("consumeAll is atomic on rejection and reports longest Retry-After / tightest remaining", () => {
    let clock = 1_000_000;
    const limiter = new TokenBucketLimiter({ now: () => clock });
    const fastSpec = { capacity: 10, windowMs: 1_000 };
    const slowSpec = { capacity: 2, windowMs: 60_000 }; // 1 token per 30s

    // 2 calls pass; tightest remaining comes from slowSpec (1, then 0)
    const r1 = limiter.consumeAll([
      { key: "fast", spec: fastSpec },
      { key: "slow", spec: slowSpec },
    ]);
    expect(r1.allowed).toBe(true);
    expect(r1.limit).toBe(2);
    expect(r1.remaining).toBe(1);

    const r2 = limiter.consumeAll([
      { key: "fast", spec: fastSpec },
      { key: "slow", spec: slowSpec },
    ]);
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);

    // 3rd call fails on slowSpec; fastSpec must NOT be decremented (stays at 8)
    const r3 = limiter.consumeAll([
      { key: "fast", spec: fastSpec },
      { key: "slow", spec: slowSpec },
    ]);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBe(30);
    expect(limiter.peek("fast", fastSpec).remaining).toBe(8);
  });
});

describe("HTTP Rate Limiting (MNX-012)", () => {
  let db: DbClient;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    setEmailTransport(async () => ({ sent: true, status: "captured" }));
  });

  afterAll(async () => {
    setEmailTransport(null);
    await db.close();
  });

  it("enforces 5/min per IP on /api/auth/* with 429 and Retry-After, then refills", async () => {
    let clock = 2_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });

    const authReq = (path: string, body: unknown, ip: string) =>
      app.request(`/api${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": ip,
        },
        body: JSON.stringify(body),
      });

    // 5 requests across /api/auth/* endpoints from IP A all pass rate limiting
    for (let i = 0; i < 5; i++) {
      const path = i % 2 === 0 ? "/auth/login" : "/auth/code/request";
      const body =
        path === "/auth/login"
          ? { email: "nobody@example.com", password: "wrong" }
          : { email: "nobody@example.com" };
      const res = await authReq(path, body, "203.0.113.10");
      expect(res.status).not.toBe(429);
      expect(res.headers.get("X-RateLimit-Limit")).toBe(String(DEFAULT_RATE_LIMITS.auth.capacity));
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(String(4 - i));
    }

    // 6th request from IP A is rejected with 429 + Retry-After
    const limited = await authReq("/auth/login", { email: "nobody@example.com", password: "wrong" }, "203.0.113.10");
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(12);
    expect(limited.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(await limited.json()).toMatchObject({
      error: expect.stringMatching(/too many requests/i),
      retryAfterSeconds: retryAfter,
    });

    // Different IP is completely unaffected
    const otherIp = await authReq("/auth/code/request", { email: "nobody@example.com" }, "203.0.113.11");
    expect(otherIp.status).toBe(200);

    // Advance clock by 12s (1 refilled token) -> IP A can make 1 more request
    clock += 12_000;
    const recovered = await authReq("/auth/code/request", { email: "nobody@example.com" }, "203.0.113.10");
    expect(recovered.status).toBe(200);
  });

  it("allows normal agent workflows on /mcp (start_session + searches) without tripping", async () => {
    let clock = 3_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock } });

    const mcpPost = (id: number, method: string, params: Record<string, unknown> = {}) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "CF-Connecting-IP": "198.51.100.20",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });

    // Simulate a normal agent workflow: start_session + several rapid searches/tool calls
    const workflowCalls: Array<{ method: string; params: Record<string, unknown> }> = [
      { method: "tools/list", params: {} },
      { method: "tools/call", params: { name: "start_session", arguments: { harness: "vitest" } } },
      { method: "tools/call", params: { name: "search_skills", arguments: { query: "deploy" } } },
      { method: "tools/call", params: { name: "search_memory", arguments: { query: "rate limit" } } },
      { method: "tools/call", params: { name: "search_docs", arguments: { query: "architecture" } } },
      { method: "tools/call", params: { name: "search_conversations", arguments: { query: "auth" } } },
      { method: "tools/list", params: {} },
      { method: "tools/list", params: {} },
      { method: "tools/list", params: {} },
      { method: "tools/list", params: {} },
    ];

    for (let i = 0; i < workflowCalls.length; i++) {
      const call = workflowCalls[i];
      const res = await mcpPost(i + 1, call.method, call.params);
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Limit")).toBe(String(MCP_PLAN_BURST_LIMITS.free.capacity));
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(
        String(MCP_PLAN_BURST_LIMITS.free.capacity - (i + 1)),
      );
    }
  });

  it("blocks a burst of 50 MCP calls in 1s from one token after the per-second burst and refills", async () => {
    let clock = 4_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock } });

    const callMcp = (id: number) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "CF-Connecting-IP": "198.51.100.21",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
      });

    // Send 50 calls within 1 second (20ms apart => 1000ms total; free burst is 20 + 10/s refill => ~30 max)
    let okCount = 0;
    let limitedCount = 0;
    let firstLimitedRes: Response | null = null;

    for (let i = 1; i <= 50; i++) {
      const res = await callMcp(i);
      if (res.status === 200) {
        okCount++;
      } else if (res.status === 429) {
        limitedCount++;
        if (!firstLimitedRes) firstLimitedRes = res;
      } else {
        throw new Error(`Unexpected status ${res.status}`);
      }
      // Advance 20ms per call (50 calls across 1 second)
      clock += 20;
    }

    expect(okCount).toBeGreaterThanOrEqual(MCP_PLAN_BURST_LIMITS.free.capacity);
    expect(okCount).toBeLessThanOrEqual(
      MCP_PLAN_BURST_LIMITS.free.capacity + (MCP_PLAN_BURST_LIMITS.free.refillAmount ?? 0),
    );
    expect(limitedCount).toBeGreaterThan(0);
    expect(firstLimitedRes).not.toBeNull();
    expect(Number(firstLimitedRes!.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await firstLimitedRes!.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029, message: expect.stringMatching(/rate limit exceeded/i) },
      id: null,
    });

    // After waiting 1 second, tokens refill and calls succeed again
    clock += 1_000;
    const recovered = await callMcp(51);
    expect(recovered.status).toBe(200);
  });

  it("scales per-token burst limits by plan tier", async () => {
    let clock = 4_500_000;
    let activeTier: "free" | "pro" = "pro";
    const app = createApp(db, {
      rateLimit: {
        now: () => clock,
        resolvePlanTier: () => activeTier,
        // Widen IP limit so we isolate per-token plan burst scaling
        limits: {
          mcpIpBurst: { capacity: 100, windowMs: 1_000 },
        },
      },
    });

    const callMcp = (id: number) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "CF-Connecting-IP": "198.51.100.22",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
      });

    // Pro burst capacity is 40 (higher than free's 20)
    for (let i = 1; i <= MCP_PLAN_BURST_LIMITS.pro.capacity; i++) {
      const res = await callMcp(i);
      expect(res.status).toBe(200);
    }
    const blocked = await callMcp(MCP_PLAN_BURST_LIMITS.pro.capacity + 1);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029 },
      id: null,
    });
  });

  it("enforces per-IP burst limits on authenticated /mcp calls across separate orgs/tokens", async () => {
    // Create a second org + user + token so per-token and per-org buckets are completely separate
    const org2Id = newId("org");
    const ws2Id = newId("ws");
    const user2Id = newId("usr");
    const tok2 = generateApiToken();

    await db.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      org2Id,
      "Second Org",
      `second-org-${org2Id}`,
    ]);
    await db.query(
      `INSERT INTO workspaces (id, org_id, name, slug) VALUES ($1, $2, $3, $4)`,
      [ws2Id, org2Id, "Default", "default"],
    );
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash)
       VALUES ($1, $2, $3, $4, 'admin', 'not-used')`,
      [user2Id, org2Id, `owner-${user2Id}@example.com`, "Org2 Owner"],
    );
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [ws2Id, user2Id],
    );
    await db.query(
      `INSERT INTO api_tokens (id, user_id, org_id, name, token_hash, token_prefix)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [newId("tok"), user2Id, org2Id, "Org2 Token", tok2.tokenHash, tok2.tokenPrefix],
    );

    let clock = 5_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });
    const sharedIp = "198.51.100.77";

    const callMcp = (token: string, ip: string, id: number) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "X-Real-IP": ip,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
      });

    // Token 1 (org 1) uses 15 calls (below its 20 burst), Token 2 (org 2) uses 15 calls (below its 20 burst)
    // Total from sharedIp = 30 == DEFAULT_RATE_LIMITS.mcpIpBurst.capacity
    const half = DEFAULT_RATE_LIMITS.mcpIpBurst.capacity / 2;
    for (let i = 1; i <= half; i++) {
      expect((await callMcp(DEV_MCP_TOKEN, sharedIp, i)).status).toBe(200);
      expect((await callMcp(tok2.rawToken, sharedIp, half + i)).status).toBe(200);
    }

    // 31st call from sharedIp is rejected by the per-IP limit even though both tokens have remaining burst
    const blocked = await callMcp(tok2.rawToken, sharedIp, 99);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029, message: expect.stringMatching(/rate limit exceeded/i) },
      id: null,
    });

    // Same token from a different IP still succeeds
    const otherIpRes = await callMcp(tok2.rawToken, "198.51.100.78", 100);
    expect(otherIpRes.status).toBe(200);
  });

  it("enforces per-org aggregate limits on /mcp across multiple tokens from different IPs", async () => {
    const devUser = await db.query<{ id: string; org_id: string }>(
      `SELECT id, org_id FROM users WHERE email = $1 LIMIT 1`,
      [DEV_DEMO_EMAIL],
    );
    const tokA = generateApiToken();
    const tokB = generateApiToken();
    for (const [label, tok] of [
      ["Org Burst A", tokA],
      ["Org Burst B", tokB],
    ] as const) {
      await db.query(
        `INSERT INTO api_tokens (id, user_id, org_id, name, token_hash, token_prefix)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [newId("tok"), devUser.rows[0].id, devUser.rows[0].org_id, label, tok.tokenHash, tok.tokenPrefix],
      );
    }

    // Also create a token in a separate org to verify org isolation
    const otherOrgId = newId("org");
    const otherWsId = newId("ws");
    const otherUserId = newId("usr");
    const otherOrgTok = generateApiToken();
    await db.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      otherOrgId,
      "Isolated Org",
      `isolated-org-${otherOrgId}`,
    ]);
    await db.query(
      `INSERT INTO workspaces (id, org_id, name, slug) VALUES ($1, $2, $3, $4)`,
      [otherWsId, otherOrgId, "Default", "default"],
    );
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash)
       VALUES ($1, $2, $3, $4, 'admin', 'not-used')`,
      [otherUserId, otherOrgId, `iso-${otherUserId}@example.com`, "Iso Owner"],
    );
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [otherWsId, otherUserId],
    );
    await db.query(
      `INSERT INTO api_tokens (id, user_id, org_id, name, token_hash, token_prefix)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [newId("tok"), otherUserId, otherOrgId, "Iso Token", otherOrgTok.tokenHash, otherOrgTok.tokenPrefix],
    );

    let clock = 6_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });

    const callMcp = (token: string, ip: string, id: number) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "X-Real-IP": ip,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
      });

    // Free org burst capacity is 30. Token A (IP 1) makes 15 calls, Token B (IP 2) makes 15 calls.
    // Neither token hits its 20/s per-token burst, nor does either IP hit its 30/s per-IP limit.
    const halfOrg = MCP_ORG_BURST_LIMITS.free.capacity / 2;
    for (let i = 1; i <= halfOrg; i++) {
      expect((await callMcp(tokA.rawToken, "203.0.113.201", i)).status).toBe(200);
      expect((await callMcp(tokB.rawToken, "203.0.113.202", halfOrg + i)).status).toBe(200);
    }

    // 31st call in the same org (even from a 3rd IP & original token) hits the per-org ceiling
    const blockedOrg = await callMcp(DEV_MCP_TOKEN, "203.0.113.203", 99);
    expect(blockedOrg.status).toBe(429);
    expect(Number(blockedOrg.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blockedOrg.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029, message: expect.stringMatching(/rate limit exceeded/i) },
      id: null,
    });

    // A different org is completely unaffected
    const otherOrgRes = await callMcp(otherOrgTok.rawToken, "203.0.113.204", 100);
    expect(otherOrgRes.status).toBe(200);

    // Verify per-org per-minute aggregate ceiling as well (sanity check constant is wired)
    expect(MCP_ORG_RATE_LIMITS.free.capacity).toBeGreaterThan(MCP_PLAN_RATE_LIMITS.free.capacity);
  });

  it("enforces per-token plan-based limits on /mcp and isolates separate tokens", async () => {
    // Create a second API token for the same user to verify per-token isolation
    const second = generateApiToken();
    const devUser = await db.query<{ id: string; org_id: string }>(
      `SELECT id, org_id FROM users WHERE email = $1 LIMIT 1`,
      [DEV_DEMO_EMAIL],
    );
    await db.query(
      `INSERT INTO api_tokens (id, user_id, org_id, name, token_hash, token_prefix)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        newId("tok"),
        devUser.rows[0].id,
        devUser.rows[0].org_id,
        "Second Agent Token",
        second.tokenHash,
        second.tokenPrefix,
      ],
    );

    let activeTier: "free" | "pro" = "free";
    const app = createApp(db, {
      rateLimit: {
        resolvePlanTier: () => activeTier,
        limits: {
          mcpByPlan: {
            free: { capacity: 3, windowMs: 60_000 },
            pro: { capacity: 6, windowMs: 60_000 },
          },
        },
      },
    });

    const callMcp = (token: string, id: number) =>
      app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} }),
      });

    // Free plan: 3 calls allowed, 4th returns 429 JSON-RPC with Retry-After
    for (let i = 1; i <= 3; i++) {
      expect((await callMcp(DEV_MCP_TOKEN, i)).status).toBe(200);
    }
    const blockedFree = await callMcp(DEV_MCP_TOKEN, 4);
    expect(blockedFree.status).toBe(429);
    expect(Number(blockedFree.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blockedFree.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029, message: expect.stringMatching(/rate limit exceeded/i) },
      id: null,
    });

    // Separate token on the same user has its own bucket and is unaffected
    activeTier = "pro";
    for (let i = 1; i <= 6; i++) {
      const res = await callMcp(second.rawToken, i);
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Limit")).toBe("6");
    }
    const blockedPro = await callMcp(second.rawToken, 7);
    expect(blockedPro.status).toBe(429);
    expect(Number(blockedPro.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });

  it("rate limits brute-force invalid tokens on /mcp without blocking valid tokens from other IPs", async () => {
    const app = createApp(db, { trustProxy: true });
    const attackerIp = "198.51.100.99";
    const otherIp = "198.51.100.100";

    for (let i = 0; i < DEFAULT_RATE_LIMITS.mcpAuthFail.capacity; i++) {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer mymem_invalid_guess_${i}`,
          "Content-Type": "application/json",
          "X-Real-IP": attackerIp,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" }),
      });
      expect(res.status).toBe(401);
    }

    const throttled = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer mymem_invalid_guess_overflow",
        "Content-Type": "application/json",
        "X-Real-IP": attackerIp,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }),
    });
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // Legitimate token from another IP still succeeds
    const valid = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Real-IP": otherIp,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 100, method: "tools/list", params: {} }),
    });
    expect(valid.status).toBe(200);
  });

  cloudIt("enforces per-IP rate limits on /api/self-host/inquiry and /api/analytics/event", async () => {
    let clock = 7_000_000;
    const app = createApp(db, {
      trustProxy: true,
      rateLimit: {
        now: () => clock,
        // Widen global /api/* per-second catch-all so we isolate the per-minute route specs here
        limits: { apiIp: { capacity: 100, windowMs: 1_000 } },
      },
    });

    const inquiryPayload = {
      name: "Dana Smith",
      email: "dana@acme.io",
      company: "Acme Corp",
      teamSize: "11-50",
      deploymentTarget: "Docker Compose",
    };

    // /api/self-host/inquiry: 5 allowed, 6th returns 429 with Retry-After
    for (let i = 0; i < DEFAULT_RATE_LIMITS.selfHostInquiry.capacity; i++) {
      const res = await app.request("/api/self-host/inquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.50" },
        body: JSON.stringify(inquiryPayload),
      });
      expect(res.status).toBe(201);
    }
    const blockedInquiry = await app.request("/api/self-host/inquiry", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.50" },
      body: JSON.stringify(inquiryPayload),
    });
    expect(blockedInquiry.status).toBe(429);
    expect(Number(blockedInquiry.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // Different IP can still submit an inquiry
    const otherInquiry = await app.request("/api/self-host/inquiry", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.51" },
      body: JSON.stringify(inquiryPayload),
    });
    expect(otherInquiry.status).toBe(201);

    // /api/analytics/event: 60 allowed, 61st returns 429 with Retry-After
    for (let i = 0; i < DEFAULT_RATE_LIMITS.analyticsEvent.capacity; i++) {
      const res = await app.request("/api/analytics/event", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.60" },
        body: JSON.stringify({ eventType: "page_view", path: "/" }),
      });
      expect(res.status).toBe(202);
    }
    const blockedEvent = await app.request("/api/analytics/event", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.60" },
      body: JSON.stringify({ eventType: "page_view", path: "/" }),
    });
    expect(blockedEvent.status).toBe(429);
    expect(Number(blockedEvent.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // Different IP can still send analytics events
    const otherEvent = await app.request("/api/analytics/event", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Real-IP": "192.0.2.61" },
      body: JSON.stringify({ eventType: "page_view", path: "/" }),
    });
    expect(otherEvent.status).toBe(202);
  });

  it("enforces global per-IP catch-all rate limit (20 req/s) on /api/*", async () => {
    let clock = 8_000_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });

    const apiReq = (ip: string) =>
      app.request("/api/me", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "X-Real-IP": ip,
        },
      });

    for (let i = 0; i < DEFAULT_RATE_LIMITS.apiIp.capacity; i++) {
      const res = await apiReq("192.0.2.80");
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Limit")).toBe(String(DEFAULT_RATE_LIMITS.apiIp.capacity));
    }

    const blocked = await apiReq("192.0.2.80");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({
      error: expect.stringMatching(/too many requests/i),
      retryAfterSeconds: expect.any(Number),
    });

    // Different IP is unaffected
    expect((await apiReq("192.0.2.81")).status).toBe(200);

    // After 1 second, the per-second catch-all bucket refills
    clock += 1_000;
    expect((await apiReq("192.0.2.80")).status).toBe(200);
  });
});

describe("Client IP trust & MCP pre-lookup hardening (MNX-073)", () => {
  let db: DbClient;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    setEmailTransport(async () => ({ sent: true, status: "captured" }));
  });

  afterAll(async () => {
    setEmailTransport(null);
    await db.close();
  });

  it("ignores spoofed X-Forwarded-For, CF-Connecting-IP, and X-Real-IP from one socket (shares one bucket)", async () => {
    let clock = 9_000_000;
    // Default trustProxy=false: direct socket connection must ignore all proxy headers
    const app = createApp(db, { rateLimit: { now: () => clock } });
    const singleSocketEnv = { incoming: { socket: { remoteAddress: "::ffff:198.51.100.42" } } };

    for (let i = 0; i < DEFAULT_RATE_LIMITS.auth.capacity; i++) {
      const req = new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `203.0.113.${10 + i}`,
          "CF-Connecting-IP": `192.0.2.${10 + i}`,
          "X-Real-IP": `198.51.100.${10 + i}`,
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      });
      const res = await app.fetch(req, singleSocketEnv);
      expect(res.status).not.toBe(429);
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(
        String(DEFAULT_RATE_LIMITS.auth.capacity - 1 - i),
      );
    }

    // 6th request with yet another spoofed X-Forwarded-For still hits 429 on the same socket bucket
    const blockedReq = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.250",
        "CF-Connecting-IP": "192.0.2.250",
        "X-Real-IP": "198.51.100.250",
      },
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
    });
    const blockedRes = await app.fetch(blockedReq, singleSocketEnv);
    expect(blockedRes.status).toBe(429);
    expect(Number(blockedRes.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });

  it("ignores X-Forwarded-For and CF-Connecting-IP even when trustProxy=true, and only trusts X-Real-IP from a private proxy peer", async () => {
    let clock = 9_100_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });

    // 1. Direct public socket peer cannot spoof X-Real-IP even when trustProxy=true
    const publicSocketEnv = { incoming: { socket: { remoteAddress: "203.0.113.77" } } };
    for (let i = 0; i < DEFAULT_RATE_LIMITS.auth.capacity; i++) {
      const req = new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": `192.0.2.${i + 1}`,
          "CF-Connecting-IP": `198.51.100.${i + 1}`,
          "X-Forwarded-For": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      });
      const res = await app.fetch(req, publicSocketEnv);
      expect(res.status).not.toBe(429);
    }
    const blockedPublic = await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": "192.0.2.99",
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      }),
      publicSocketEnv,
    );
    expect(blockedPublic.status).toBe(429);

    // 2. Private Docker proxy peer (Caddy on 172.18.0.2): X-Real-IP is honoured,
    //    while CF-Connecting-IP / X-Forwarded-For are ignored.
    const caddySocketEnv = { incoming: { socket: { remoteAddress: "::ffff:172.18.0.2" } } };
    for (let i = 0; i < DEFAULT_RATE_LIMITS.auth.capacity; i++) {
      const req = new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": "198.51.100.200",
          "CF-Connecting-IP": `192.0.2.${i + 1}`,
          "X-Forwarded-For": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      });
      const res = await app.fetch(req, caddySocketEnv);
      expect(res.status).not.toBe(429);
    }
    // Same X-Real-IP with different spoofed CF-Connecting-IP hits 429
    const blockedCaddy = await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": "198.51.100.200",
          "CF-Connecting-IP": "192.0.2.254",
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      }),
      caddySocketEnv,
    );
    expect(blockedCaddy.status).toBe(429);

    // Different X-Real-IP from Caddy gets its own bucket
    const otherClient = await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Real-IP": "198.51.100.201",
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
      }),
      caddySocketEnv,
    );
    expect(otherClient.status).not.toBe(429);
  });

  it("rejects malformed bearer tokens on /mcp without querying Postgres", async () => {
    const app = createApp(db, { trustProxy: true });
    const querySpy = vi.spyOn(db, "query");

    const malformedTokens = [
      "wrong_prefix_0123456789abcdef0123456789abcdef",
      "mymem_tooshort",
      `mymem_${"a".repeat(33)}`, // 1 char too long
      `mymem_${"a".repeat(31)}!`, // invalid character
      "not-a-jwt-and-no-prefix",
      "a".repeat(2000),
    ];

    try {
      for (let i = 0; i < malformedTokens.length; i++) {
        querySpy.mockClear();
        const res = await app.request("/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${malformedTokens[i]}`,
            "Content-Type": "application/json",
            "X-Real-IP": "198.51.100.150",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" }),
        });
        expect(res.status).toBe(401);
        const authQueries = querySpy.mock.calls.filter(([sql]) =>
          /api_tokens|FROM users/i.test(String(sql)),
        );
        expect(authQueries).toHaveLength(0);
      }
    } finally {
      querySpy.mockRestore();
    }
  });

  it("returns 429 on /mcp bad-token flood without any DB queries after the auth-fail limit", async () => {
    let clock = 9_200_000;
    const app = createApp(db, { rateLimit: { now: () => clock }, trustProxy: true });
    const attackerIp = "198.51.100.180";
    const querySpy = vi.spyOn(db, "query");

    try {
      // Exhaust mcpAuthFail with well-formed (38-char) nonexistent mymem_ tokens
      for (let i = 0; i < DEFAULT_RATE_LIMITS.mcpAuthFail.capacity; i++) {
        const fakeToken = `mymem_${String(i).padStart(32, "0")}`;
        const res = await app.request("/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fakeToken}`,
            "Content-Type": "application/json",
            "X-Real-IP": attackerIp,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" }),
        });
        expect(res.status).toBe(401);
      }

      // After the limit, flood 10 more well-formed tokens: all must return 429 with 0 auth DB queries
      for (let i = 0; i < 10; i++) {
        querySpy.mockClear();
        const fakeToken = `mymem_${String(100 + i).padStart(32, "9")}`;
        const res = await app.request("/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fakeToken}`,
            "Content-Type": "application/json",
            "X-Real-IP": attackerIp,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 100 + i, method: "tools/list" }),
        });
        expect(res.status).toBe(429);
        expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
        const authQueries = querySpy.mock.calls.filter(([sql]) =>
          /api_tokens|FROM users/i.test(String(sql)),
        );
        expect(authQueries).toHaveLength(0);
      }
    } finally {
      querySpy.mockRestore();
    }
  });

  it("enforces per-IP /mcp burst limit before token DB lookup", async () => {
    let clock = 9_300_000;
    const app = createApp(db, {
      trustProxy: true,
      rateLimit: {
        now: () => clock,
        limits: {
          mcpIpBurst: { capacity: 3, windowMs: 1_000 },
        },
      },
    });
    const floodIp = "198.51.100.190";
    const querySpy = vi.spyOn(db, "query");

    try {
      for (let i = 0; i < 3; i++) {
        const res = await app.request("/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${DEV_MCP_TOKEN}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "X-Real-IP": floodIp,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list", params: {} }),
        });
        expect(res.status).toBe(200);
      }

      // 4th request exceeds mcpIpBurst and must be rejected BEFORE any token/user DB query
      querySpy.mockClear();
      const blocked = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "X-Real-IP": floodIp,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} }),
      });
      expect(blocked.status).toBe(429);
      const authQueries = querySpy.mock.calls.filter(([sql]) =>
        /api_tokens|FROM users/i.test(String(sql)),
      );
      expect(authQueries).toHaveLength(0);
    } finally {
      querySpy.mockRestore();
    }
  });
});
