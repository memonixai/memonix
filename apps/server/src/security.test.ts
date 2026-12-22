import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp, CONTENT_SECURITY_POLICY, resolveAllowedCorsOrigin } from "./app.js";
import { assertProductionConfig, DEFAULT_DEV_SESSION_SECRET } from "./config.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { ensureSeedData } from "./db/seed.js";
import { loadPrincipalByUserId } from "./lib/auth.js";
import { redactSecrets } from "./lib/redactor.js";
import { logConversation } from "./services/memory.js";
import { ingestDocument, listDocuments } from "./services/rag.js";
import { isCommunityEdition } from "./edition.js";

// Checks hosted-cloud behaviour (plans, billing, marketing routes); skipped in the open-source core.
const cloudIt = it.skipIf(isCommunityEdition());

describe("Security review pass (MNX-038)", () => {
  let db: DbClient;
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  afterAll(async () => {
    await db.close();
  });

  describe("CORS allowlist", () => {
    it("allows configured APP_ORIGIN and rejects arbitrary third-party origins", async () => {
      process.env.APP_ORIGIN = "https://memonix.dev";
      process.env.NODE_ENV = "production";
      const app = createApp(db, { rateLimit: { enabled: false } });

      const allowedRes = await app.request("/health", {
        headers: { Origin: "https://memonix.dev" },
      });
      expect(allowedRes.headers.get("Access-Control-Allow-Origin")).toBe("https://memonix.dev");

      const evilRes = await app.request("/health", {
        headers: { Origin: "https://evil.example" },
      });
      expect(evilRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

      const localhostInProd = await app.request("/health", {
        headers: { Origin: "http://localhost:5173" },
      });
      expect(localhostInProd.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    it("includes X-Memonix-Workspace (and legacy X-MyMem-Workspace) in preflight allowed headers", async () => {
      process.env.APP_ORIGIN = "https://memonix.dev";
      const app = createApp(db, { rateLimit: { enabled: false } });

      const preflight = await app.request("/api/me", {
        method: "OPTIONS",
        headers: {
          Origin: "https://memonix.dev",
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "Authorization, X-Memonix-Workspace",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("https://memonix.dev");
      expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("X-MyMem-Workspace");
      expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("X-Memonix-Workspace");
    });

    it("supports explicit CORS_ALLOWED_ORIGINS and dev localhost", () => {
      expect(
        resolveAllowedCorsOrigin("https://staging.memonix.dev", {
          NODE_ENV: "production",
          APP_ORIGIN: "https://memonix.dev",
          CORS_ALLOWED_ORIGINS: "https://staging.memonix.dev",
        }),
      ).toBe("https://staging.memonix.dev");

      expect(
        resolveAllowedCorsOrigin("http://localhost:5173", {
          NODE_ENV: "development",
          APP_ORIGIN: "http://localhost:8787",
        }),
      ).toBe("http://localhost:5173");

      expect(
        resolveAllowedCorsOrigin("https://evil.example", {
          NODE_ENV: "development",
          APP_ORIGIN: "http://localhost:5173",
        }),
      ).toBe("");
    });
  });

  describe("Security headers, CSP, and OAuth cookie flags", () => {
    it("sets CSP and hardening headers on responses", async () => {
      const app = createApp(db, { rateLimit: { enabled: false } });
      const res = await app.request("/health");

      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
      expect(res.headers.get("Content-Security-Policy")).toBe(CONTENT_SECURITY_POLICY);
      expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
      expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
      expect(CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    });

    it("sets Cache-Control: no-store on /api/auth/* and Secure on OAuth cookie for https APP_ORIGIN", async () => {
      process.env.APP_ORIGIN = "https://memonix.dev";
      process.env.GITHUB_CLIENT_ID = "gh-test-id";
      process.env.GITHUB_CLIENT_SECRET = "gh-test-secret";
      const app = createApp(db, { rateLimit: { enabled: false } });

      const res = await app.request("http://mymem:8787/api/auth/oauth/github/start");
      expect(res.status).toBe(302);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const setCookie = res.headers.get("Set-Cookie") ?? "";
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Secure");
    });
  });

  describe("/.well-known/security.txt", () => {
    cloudIt("serves RFC 9116 security.txt at /.well-known/security.txt and /security.txt", async () => {
      process.env.APP_ORIGIN = "https://memonix.dev";
      const app = createApp(db, { rateLimit: { enabled: false } });

      for (const path of ["/.well-known/security.txt", "/security.txt"]) {
        const res = await app.request(`https://memonix.dev${path}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("Content-Type")).toContain("text/plain");
        const body = await res.text();
        expect(body).toContain("Contact: mailto:security@memonix.dev");
        expect(body).toContain("Canonical: https://memonix.dev/.well-known/security.txt");
        expect(body).toContain("Policy: https://memonix.dev/security");
        expect(body).toContain("Preferred-Languages: en");
        const expiresMatch = body.match(/^Expires:\s*(\S+)$/m);
        expect(expiresMatch).toBeTruthy();
        expect(new Date(expiresMatch![1]).getTime()).toBeGreaterThan(Date.now());
      }
    });
  });

  describe("Production SESSION_SECRET guard", () => {
    it("refuses to start in production with missing, default, or short SESSION_SECRET", () => {
      expect(() => assertProductionConfig({ NODE_ENV: "production" })).toThrow(/SESSION_SECRET/);
      expect(() =>
        assertProductionConfig({
          NODE_ENV: "production",
          SESSION_SECRET: DEFAULT_DEV_SESSION_SECRET,
        }),
      ).toThrow(/SESSION_SECRET/);
      expect(() =>
        assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: "too-short-secret" }),
      ).toThrow(/at least 32/);
      expect(() =>
        assertProductionConfig({
          NODE_ENV: "production",
          SESSION_SECRET: "a".repeat(32),
          ENCRYPTION_KEY: "b".repeat(32),
        }),
      ).not.toThrow();
      // MNX-062: stored tool secrets are encrypted with ENCRYPTION_KEY, which must be set and distinct.
      expect(() =>
        assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: "a".repeat(32) }),
      ).toThrow(/ENCRYPTION_KEY/);
      expect(() =>
        assertProductionConfig({
          NODE_ENV: "production",
          SESSION_SECRET: "a".repeat(32),
          ENCRYPTION_KEY: "a".repeat(32),
        }),
      ).toThrow(/differ/);
      expect(() => assertProductionConfig({ NODE_ENV: "development" })).not.toThrow();
    });
  });

  describe("Secret redaction on shared scopes", () => {
    it("labels Anthropic keys distinctly and redacts modern provider tokens", () => {
      const anthropic = redactSecrets("key=sk-ant-api03-1234567890abcdefghij123456");
      expect(anthropic.redacted).toBe(true);
      expect(anthropic.findings).toEqual(["ANTHROPIC_KEY"]);
      expect(anthropic.text).toBe("key=[REDACTED:ANTHROPIC_KEY]");

      const samples = [
        ["git" + "hub_pat_11AAAAAA0123456789abcdef_ABCDEF1234567890", "GITHUB_TOKEN"],
        ["xox" + "b-123456789012-123456789012-abcdefghijklmnopqrstuvwx", "SLACK_TOKEN"],
        ["pdl" + "_live_apikey_0123456789abcdef0123456789", "PADDLE_KEY"],
        ["re_" + "1234567890abcdefghij123456", "RESEND_KEY"],
        ["AIz" + "aSyD-1234567890abcdefghijklmnopqrstuvw", "GOOGLE_API_KEY"],
      ] as const;

      for (const [token, expectedLabel] of samples) {
        const res = redactSecrets(`secret=${token}`);
        expect(res.redacted).toBe(true);
        expect(res.findings).toContain(expectedLabel);
        expect(res.text).not.toContain(token);
      }
    });

    it("redacts private sessions too, and keeps them redacted when promoted to a shared scope", async () => {
      const userRes = await db.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
      const principal = (await loadPrincipalByUserId(db, userRes.rows[0].id))!;
      const unattributedPrincipal = { ...principal, defaultWorkspaceId: null };

      const secret = "sk-ant-api03-1234567890abcdefghij123456";
      const first = await logConversation(db, unattributedPrincipal, {
        sessionId: "sess-promote-redaction-1",
        harness: "claude-code",
        title: `Debugging ${secret}`,
        summary: "Initial private summary",
        transcript: `User pasted ${secret} in private session`,
        scope: "private",
      });
      // MNX-062: private scope is redacted as well.
      expect(first.conversation.redacted).toBe(true);
      expect(first.conversation.title).not.toContain(secret);
      expect(first.conversation.transcript).not.toContain(secret);

      // Promote to team scope with empty transcript (keeps stored transcript, must redact it!)
      const promoted = await logConversation(db, unattributedPrincipal, {
        sessionId: "sess-promote-redaction-1",
        harness: "claude-code",
        title: `Debugging ${secret}`,
        summary: "Shared team summary",
        transcript: "",
        scope: "team",
      });
      expect(promoted.conversation.redacted).toBe(true);
      expect(promoted.conversation.title).not.toContain(secret);
      expect(promoted.conversation.transcript).not.toContain(secret);
      expect(promoted.conversation.transcript).toContain("[REDACTED:ANTHROPIC_KEY]");
    });
  });

  describe("RAG document isolation", () => {
    it("prevents another user in the same org from overwriting a private document by sourceUri", async () => {
      const users = await db.query<{ id: string }>(
        `SELECT id FROM users ORDER BY created_at ASC LIMIT 2`,
      );
      expect(users.rows.length).toBeGreaterThanOrEqual(2);
      const userA = (await loadPrincipalByUserId(db, users.rows[0].id))!;
      const userB = (await loadPrincipalByUserId(db, users.rows[1].id))!;

      await ingestDocument(db, userA, {
        title: "User A Private Notes",
        content: "Private secret plan for user A",
        sourceUri: "notes://personal/plan.md",
        scope: "private",
      });

      await ingestDocument(db, userB, {
        title: "User B Notes",
        content: "User B content with same URI",
        sourceUri: "notes://personal/plan.md",
        scope: "private",
      });

      const docsA = await listDocuments(db, userA, { scope: "private" });
      const matchingA = docsA.filter((d) => d.sourceUri === "notes://personal/plan.md");
      expect(matchingA).toHaveLength(1);
      expect(matchingA[0].title).toBe("User A Private Notes");
      expect(matchingA[0].ownerId).toBe(userA.userId);
    });
  });
});
