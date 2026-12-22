import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import {
  generateApiToken,
  hashApiToken,
  hashPassword,
  isValidApiTokenFormat,
  newId,
} from "./lib/auth.js";
import { redactSecrets } from "./lib/redactor.js";
import { createPersonalTenant, type PersonalTenant } from "./services/workspaces.js";

const PASSWORD = "Prefix-Test-Password-1";

/** MNX-054: new API tokens start with mnx_; tokens issued as mymem_ keep working. */
describe("API token prefix (mnx_, legacy mymem_)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let user: PersonalTenant;
  let session: string;

  async function me(token: string) {
    const res = await app.request("/api/me", { headers: { Authorization: `Bearer ${token}` } });
    return res.status;
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    user = await createPersonalTenant(db, {
      name: "Prefix",
      email: "prefix@token.test",
      passwordHash: hashPassword(PASSWORD),
      emailVerified: true,
    });
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "prefix@token.test", password: PASSWORD }),
    });
    session = ((await res.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await db.close?.();
  });

  it("issues mnx_ tokens and accepts both prefixes syntactically", () => {
    const { rawToken, tokenPrefix } = generateApiToken();
    expect(rawToken).toMatch(/^mnx_[A-Za-z0-9_-]{32}$/);
    expect(tokenPrefix).toBe(rawToken.slice(0, 12));
    expect(isValidApiTokenFormat(rawToken)).toBe(true);
    expect(isValidApiTokenFormat(`mymem_${"a".repeat(32)}`)).toBe(true);
    expect(isValidApiTokenFormat(`mnx_${"a".repeat(31)}`)).toBe(false);
    expect(isValidApiTokenFormat(`other_${"a".repeat(32)}`)).toBe(false);
  });

  it("authenticates a new mnx_ token created from the dashboard", async () => {
    const res = await app.request("/api/tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Laptop" }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { token: string; tokenPrefix: string };
    expect(created.token.startsWith("mnx_")).toBe(true);
    expect(created.tokenPrefix.startsWith("mnx_")).toBe(true);
    expect(await me(created.token)).toBe(200);
  });

  it("still authenticates a legacy mymem_ token", async () => {
    const legacy = `mymem_${"L".repeat(32)}`;
    await db.query(
      `INSERT INTO api_tokens (id, user_id, org_id, team_id, project_id, workspace_id, name, token_hash, token_prefix)
       VALUES ($1, $2, $3, $4, $5, $6, 'Old key', $7, $8)`,
      [newId("tok"), user.userId, user.orgId, user.teamId, user.projectId, user.workspaceId, hashApiToken(legacy), legacy.slice(0, 14)],
    );
    expect(await me(legacy)).toBe(200);
    expect(await me(`mymem_${"X".repeat(32)}`)).toBe(401);
    expect(await me(`mnx_${"X".repeat(32)}`)).toBe(401);
  });

  it("redacts both token prefixes", () => {
    const text = `new mnx_${"a".repeat(32)} old mymem_${"b".repeat(32)}`;
    const out = redactSecrets(text).text;
    expect(out).not.toContain("mnx_aaaa");
    expect(out).not.toContain("mymem_bbbb");
    expect(out).toContain("[REDACTED:MEMONIX_TOKEN]");
  });

  it("redirects the old hook URL to memonix-hook.mjs", async () => {
    const res = await app.request("/integrations/mymem-hook.mjs");
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe("/integrations/memonix-hook.mjs");
  });
});
