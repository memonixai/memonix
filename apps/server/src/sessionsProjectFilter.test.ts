import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConversationRecord } from "@memonix/shared";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";

describe("GET /api/sessions project view with include_private", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  const headers = { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" };

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });

    const logRes = await app.request("/api/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        sessionId: "own-private-core",
        harness: "claude-code",
        title: "My private core session",
        project: "mymem-core",
      }),
    });
    expect(logRes.status).toBe(201);

    // A teammate's private session on the same project must never be returned.
    const proj = await db.query<{ id: string; org_id: string }>(
      `SELECT id, org_id FROM projects WHERE slug = 'mymem-core'`,
    );
    const mate = await db.query<{ id: string }>(`SELECT id FROM users WHERE email = 'sara@mymem.dev'`);
    await db.query(
      `INSERT INTO conversations (id, org_id, project_id, owner_id, scope, session_id, harness, title, summary, transcript)
       VALUES ('ses_mate_priv', $1, $2, $3, 'private', 'mate-private-core', 'cursor', 'Teammate private', '', '')`,
      [proj.rows[0].org_id, proj.rows[0].id, mate.rows[0].id],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  async function list(qs: string): Promise<string[]> {
    const res = await app.request(`/api/sessions?${qs}`, { headers });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { sessions: ConversationRecord[] };
    return json.sessions.map((s) => s.sessionId);
  }

  it("hides private sessions from the project view by default", async () => {
    const ids = await list("scope=project&project=mymem-core");
    expect(ids).not.toContain("own-private-core");
    expect(ids).not.toContain("mate-private-core");
  });

  it("shows only the caller's own private sessions when include_private=1", async () => {
    const ids = await list("scope=project&project=mymem-core&include_private=1");
    expect(ids).toContain("own-private-core");
    expect(ids).not.toContain("mate-private-core");
  });

  it("does not leak the session into another project", async () => {
    const ids = await list("scope=project&project=billing-api&include_private=1");
    expect(ids).not.toContain("own-private-core");
  });
});
