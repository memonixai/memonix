import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD, ensureSeedData } from "./db/seed.js";
import { hashPassword } from "./lib/auth.js";
import { createPersonalTenant } from "./services/workspaces.js";

const WS_ID = "ws_org_engram";

describe("Workspace admin dashboard endpoints & enforcement (MNX-027)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let ownerSession: string;
  let adminSession: string;
  let memberSession: string;
  let viewerSession: string;
  let outsiderSession: string;
  let memberUserId: string;

  async function login(email: string, password: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  }

  async function call(token: string, method: string, path: string, body?: unknown) {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });

    ownerSession = await login(DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD);
    memberUserId = "usr_sara_eng";
    memberSession = await login("sara@mymem.dev", DEV_DEMO_PASSWORD);

    const pwHash = hashPassword(DEV_DEMO_PASSWORD);
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash) VALUES
         ('usr_mnx27_admin', 'org_engram', 'ws-admin27@mymem.dev', 'WS Admin 27', 'member', $1),
         ('usr_mnx27_viewer', 'org_engram', 'ws-viewer27@mymem.dev', 'WS Viewer 27', 'member', $1)
       ON CONFLICT DO NOTHING`,
      [pwHash],
    );
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
         ($1, 'usr_mnx27_admin', 'admin'),
         ($1, 'usr_mnx27_viewer', 'viewer')
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [WS_ID],
    );
    adminSession = await login("ws-admin27@mymem.dev", DEV_DEMO_PASSWORD);
    viewerSession = await login("ws-viewer27@mymem.dev", DEV_DEMO_PASSWORD);

    // Outsider in a separate organization (workspace must be invisible: 404)
    await createPersonalTenant(db, {
      name: "Outsider User",
      email: "outsider27@other.example",
      passwordHash: pwHash,
      emailVerified: true,
    });
    outsiderSession = await login("outsider27@other.example", DEV_DEMO_PASSWORD);
  });

  afterAll(async () => {
    await db.close();
  });

  it("enforces owner/admin access (403 for member/viewer, 404 for outsider) across all admin endpoints", async () => {
    const adminPaths = [
      `/workspaces/${WS_ID}/tokens`,
      `/workspaces/${WS_ID}/tools`,
      `/workspaces/${WS_ID}/content`,
      `/workspaces/${WS_ID}/audit-log`,
      `/workspaces/${WS_ID}/stats`,
      `/workspaces/${WS_ID}/sessions`,
      `/workspaces/${WS_ID}/retention`,
      `/workspaces/${WS_ID}/invites`,
    ];

    for (const p of adminPaths) {
      const ownerRes = await call(ownerSession, "GET", p);
      expect(ownerRes.status, `owner GET ${p}`).toBe(200);

      const adminRes = await call(adminSession, "GET", p);
      expect(adminRes.status, `admin GET ${p}`).toBe(200);

      const memberRes = await call(memberSession, "GET", p);
      expect(memberRes.status, `member GET ${p}`).toBe(403);

      const viewerRes = await call(viewerSession, "GET", p);
      expect(viewerRes.status, `viewer GET ${p}`).toBe(403);

      const outsiderRes = await call(outsiderSession, "GET", p);
      expect(outsiderRes.status, `outsider GET ${p}`).toBe(404);
    }

    // Invite policy writes are owner/admin-only (403 for member/viewer, 404 for outsider)
    expect((await call(memberSession, "PATCH", `/workspaces/${WS_ID}/invite-policy`, { requireApproval: true })).status).toBe(403);
    expect((await call(viewerSession, "PATCH", `/workspaces/${WS_ID}/invite-policy`, { requireApproval: true })).status).toBe(403);
    expect((await call(outsiderSession, "PATCH", `/workspaces/${WS_ID}/invite-policy`, { requireApproval: true })).status).toBe(404);
  });

  it("lets admins list and revoke a member's workspace API token and logs audit event", async () => {
    // Member creates a token for the workspace
    const created = await call(memberSession, "POST", "/tokens", {
      name: "Sara Cursor Agent",
      workspace: WS_ID,
    });
    expect(created.status).toBe(201);
    const tokenId: string = created.json.id;

    // Admin sees the member's token
    const listRes = await call(adminSession, "GET", `/workspaces/${WS_ID}/tokens`);
    expect(listRes.status).toBe(200);
    const found = listRes.json.tokens.find((t: any) => t.id === tokenId);
    expect(found).toBeDefined();
    expect(found.ownerUserId).toBe(memberUserId);
    expect(found.tokenHash).toBeUndefined();

    // Member cannot revoke via workspace admin endpoint
    const forbidden = await call(memberSession, "DELETE", `/workspaces/${WS_ID}/tokens/${tokenId}`);
    expect(forbidden.status).toBe(403);

    // Admin revokes the member's token
    const revoked = await call(adminSession, "DELETE", `/workspaces/${WS_ID}/tokens/${tokenId}`);
    expect(revoked.status).toBe(200);

    // Token is gone
    const listAfter = await call(adminSession, "GET", `/workspaces/${WS_ID}/tokens`);
    expect(listAfter.json.tokens.find((t: any) => t.id === tokenId)).toBeUndefined();

    // Audit log recorded admin revocation
    const audit = await call(
      ownerSession,
      "GET",
      `/workspaces/${WS_ID}/audit-log?action=token.revoked`,
    );
    expect(audit.status).toBe(200);
    const ev = audit.json.events.find((e: any) => e.targetId === tokenId);
    expect(ev).toBeDefined();
    expect(ev.metadata.revokedByAdmin).toBe(true);
  });

  it("supports script tool approval, resets approval on script edit, and hides private tools", async () => {
    // Member creates a private script tool (must NOT appear in workspace governance)
    const privTool = await call(memberSession, "POST", "/tools", {
      name: "Private Helper Script",
      scope: "private",
      transport: "stdio",
      scriptFilename: "helper.py",
      scriptContent: "print('private')",
    });
    expect(privTool.status).toBe(201);

    // Owner creates a workspace-scoped script tool
    const wsTool = await call(ownerSession, "POST", "/tools", {
      name: "Jira Script Tool",
      scope: "workspace",
      workspace: WS_ID,
      transport: "stdio",
      scriptFilename: "jira.py",
      scriptContent: "print('hello jira')",
    });
    expect(wsTool.status).toBe(201);
    const toolId: string = wsTool.json.tool.id;

    // Governance list includes workspace tool but NOT private tool
    const listRes = await call(adminSession, "GET", `/workspaces/${WS_ID}/tools`);
    expect(listRes.status).toBe(200);
    expect(listRes.json.tools.find((t: any) => t.id === privTool.json.tool.id)).toBeUndefined();
    const listed = listRes.json.tools.find((t: any) => t.id === toolId);
    expect(listed).toBeDefined();
    expect(listed.hasScript).toBe(true);
    expect(listed.approvedAt).toBeNull();

    // Member cannot approve
    const memberApprove = await call(
      memberSession,
      "POST",
      `/workspaces/${WS_ID}/tools/${toolId}/approve`,
    );
    expect(memberApprove.status).toBe(403);

    // Admin approves the script tool
    const approved = await call(
      adminSession,
      "POST",
      `/workspaces/${WS_ID}/tools/${toolId}/approve`,
    );
    expect(approved.status).toBe(200);
    expect(approved.json.tool.approvedAt).toBeTruthy();
    expect(approved.json.tool.approvedBy).toBe("usr_mnx27_admin");

    // Editing script content resets approval
    const edited = await call(ownerSession, "PATCH", `/tools/${toolId}`, {
      scriptContent: "print('modified jira')",
    });
    expect(edited.status).toBe(200);
    expect(edited.json.tool.approvedAt).toBeNull();
    expect(edited.json.tool.approvedBy).toBeNull();

    // Re-approve and then revoke approval
    await call(ownerSession, "POST", `/workspaces/${WS_ID}/tools/${toolId}/approve`);
    const revoked = await call(
      adminSession,
      "POST",
      `/workspaces/${WS_ID}/tools/${toolId}/revoke-approval`,
    );
    expect(revoked.status).toBe(200);
    expect(revoked.json.tool.approvedAt).toBeNull();
  });

  it("governs workspace memories & docs (excludes private, supports retract & delete)", async () => {
    // Seed one private memory (must stay invisible) and two workspace memories
    await db.query(
      `INSERT INTO memories (id, org_id, workspace_id, owner_id, scope, kind, content) VALUES
         ('mem_priv_27', 'org_engram', $1, $2, 'private', 'fact', 'Secret private note'),
         ('mem_ws_retract_27', 'org_engram', $1, $2, 'workspace', 'decision', 'Use Postgres 16'),
         ('mem_ws_delete_27', 'org_engram', $1, $2, 'workspace', 'gotcha', 'Obsolete note')`,
      [WS_ID, memberUserId],
    );
    await db.query(
      `INSERT INTO documents (id, org_id, workspace_id, owner_id, scope, title, tier, mime_type, content_hash, chunk_count)
       VALUES ('doc_ws_27', 'org_engram', $1, $2, 'workspace', 'Workspace Runbook', 'runbook', 'text/markdown', 'hash27', 1)`,
      [WS_ID, memberUserId],
    );
    await db.query(
      `INSERT INTO document_chunks (id, document_id, org_id, workspace_id, owner_id, scope, chunk_index, content)
       VALUES ('chk_ws_27', 'doc_ws_27', 'org_engram', $1, $2, 'workspace', 0, 'Runbook body')`,
      [WS_ID, memberUserId],
    );

    const content = await call(adminSession, "GET", `/workspaces/${WS_ID}/content`);
    expect(content.status).toBe(200);
    expect(content.json.memories.find((m: any) => m.id === "mem_priv_27")).toBeUndefined();
    const mem = content.json.memories.find((m: any) => m.id === "mem_ws_retract_27");
    expect(mem).toBeDefined();
    expect(mem.ownerEmail).toBe("sara@mymem.dev");
    expect(content.json.docs.find((d: any) => d.id === "doc_ws_27")).toBeDefined();

    // Member cannot retract or delete
    expect(
      (await call(memberSession, "POST", `/workspaces/${WS_ID}/content/memory/mem_ws_retract_27/retract`)).status,
    ).toBe(403);

    // Admin retracts memory -> becomes private
    const retractMem = await call(
      adminSession,
      "POST",
      `/workspaces/${WS_ID}/content/memory/mem_ws_retract_27/retract`,
    );
    expect(retractMem.status).toBe(200);
    const memRow = await db.query<{ scope: string }>(
      `SELECT scope FROM memories WHERE id = 'mem_ws_retract_27'`,
    );
    expect(memRow.rows[0]?.scope).toBe("private");

    // Admin retracts doc -> both document and document_chunks become private
    const retractDoc = await call(
      adminSession,
      "POST",
      `/workspaces/${WS_ID}/content/doc/doc_ws_27/retract`,
    );
    expect(retractDoc.status).toBe(200);
    const chunkRow = await db.query<{ scope: string }>(
      `SELECT scope FROM document_chunks WHERE id = 'chk_ws_27'`,
    );
    expect(chunkRow.rows[0]?.scope).toBe("private");

    // Admin deletes workspace memory
    const delMem = await call(
      adminSession,
      "DELETE",
      `/workspaces/${WS_ID}/content/memory/mem_ws_delete_27`,
    );
    expect(delMem.status).toBe(200);
    const deletedCheck = await db.query(`SELECT id FROM memories WHERE id = 'mem_ws_delete_27'`);
    expect(deletedCheck.rows.length).toBe(0);
  });

  it("lets admins update workspace settings (name, slug, defaultRole) and blocks non-admins", async () => {
    const memberPatch = await call(memberSession, "PATCH", `/workspaces/${WS_ID}`, {
      defaultRole: "viewer",
    });
    expect(memberPatch.status).toBe(403);

    const updated = await call(adminSession, "PATCH", `/workspaces/${WS_ID}`, {
      name: "Engram HQ Updated",
      slug: "engram-hq-27",
      defaultRole: "viewer",
    });
    expect(updated.status).toBe(200);
    expect(updated.json.workspace.name).toBe("Engram HQ Updated");
    expect(updated.json.workspace.slug).toBe("engram-hq-27");
    expect(updated.json.workspace.defaultRole).toBe("viewer");

    // Outsider still gets 404
    const outsiderPatch = await call(outsiderSession, "PATCH", `/workspaces/${WS_ID}`, {
      name: "Hijack",
    });
    expect(outsiderPatch.status).toBe(404);
  });
});
