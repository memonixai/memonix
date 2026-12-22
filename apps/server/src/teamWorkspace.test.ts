import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { hashPassword } from "./lib/auth.js";
import { createPersonalTenant, type PersonalTenant } from "./services/workspaces.js";
import { isCommunityEdition } from "./edition.js";

// Checks hosted-cloud behaviour (plans, billing, marketing routes); skipped in the open-source core.
const cloudIt = it.skipIf(isCommunityEdition());

const PASSWORD = "Team-Ws-Test-Password-1";

/**
 * The Workspace plan lives on a separate team workspace; Personal keeps its own Free / Pro
 * plan, memories and keys. The dashboard switches between them with X-Memonix-Workspace.
 */
describe("Team workspaces next to Personal", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let dana: PersonalTenant;
  let session: string;

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    app = createApp(db, { rateLimit: { enabled: false } });
    dana = await createPersonalTenant(db, {
      name: "Dana",
      email: "dana@team.test",
      passwordHash: hashPassword(PASSWORD),
      emailVerified: true,
    });
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "dana@team.test", password: PASSWORD }),
    });
    session = ((await res.json()) as { token: string }).token;
  });

  afterAll(async () => {
    await db.close();
  });

  let teamId = "";

  cloudIt("refuses the Workspace trial on a solo Personal workspace", async () => {
    const res = await call("POST", "/billing/trial", { workspaceId: dana.workspaceId });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/shared workspace/i);
  });

  it("creates a team workspace in its own organization, owned by the caller", async () => {
    const res = await call("POST", "/billing/workspaces", { name: "Acme Labs" });
    expect(res.status).toBe(201);
    teamId = res.json.workspace.id;
    expect(res.json.workspace.role).toBe("owner");
    expect(res.json.workspace.orgId).not.toBe(dana.orgId);

    const me = await call("GET", "/me");
    expect(me.json.workspaces.map((w: { id: string }) => w.id).sort()).toEqual(
      [dana.workspaceId, teamId].sort(),
    );
  });

  cloudIt("allows only one team workspace without a plan at a time", async () => {
    const res = await call("POST", "/billing/workspaces", { name: "Second Co" });
    expect(res.status).toBe(403);
    expect(res.json.error).toMatch(/Acme Labs/);
  });

  cloudIt("trials the team workspace; /me shows each workspace's own plan", async () => {
    const trial = await call("POST", "/billing/trial", { workspaceId: teamId });
    expect(trial.status).toBe(200);

    const inTeam = await call("GET", "/me", undefined, { "X-Memonix-Workspace": teamId });
    expect(inTeam.json.plan.planId).toBe("workspace");
    const inPersonal = await call("GET", "/me", undefined, { "X-Memonix-Workspace": dana.workspaceId });
    expect(inPersonal.json.plan.planId).toBe("free");

    // With the first one on a plan, another team workspace may be created.
    const next = await call("POST", "/billing/workspaces", { name: "Second Co" });
    expect(next.status).toBe(201);
  });

  it("keeps Personal and team memories apart", async () => {
    await call("POST", "/memories", { content: "personal note", scope: "private" }, {
      "X-Memonix-Workspace": dana.workspaceId,
    });
    await call("POST", "/memories", { content: "team note", scope: "private" }, {
      "X-Memonix-Workspace": teamId,
    });
    const texts = async (ws: string) =>
      ((await call("GET", "/memories", undefined, { "X-Memonix-Workspace": ws })).json.memories as Array<{
        content: string;
      }>).map((m) => m.content);
    expect(await texts(teamId)).toEqual(["team note"]);
    expect(await texts(dana.workspaceId)).toEqual(["personal note"]);
  });

  it("binds a key to the team workspace", async () => {
    const res = await call("POST", "/tokens", { name: "Team laptop", workspace: teamId });
    expect(res.status).toBe(201);
    const list = await call("GET", "/tokens");
    const tok = (list.json.tokens as Array<{ name: string; workspaceId: string | null }>).find(
      (t) => t.name === "Team laptop",
    );
    expect(tok?.workspaceId).toBe(teamId);
  });
});
