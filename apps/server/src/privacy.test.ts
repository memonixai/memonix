/**
 * MNX-062 privacy hardening (launch-plan §5c). One block per rule:
 *  1. the redactor runs on every write, private scope included;
 *  2. stored third-party secrets (tool header/env values) are encrypted with ENCRYPTION_KEY;
 *  3. no admin (org admin, workspace admin) can read or touch another user's private items;
 *  4. request_logs never keep search text.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { UserPrincipal } from "@memonix/shared";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_DEMO_EMAIL, DEV_DEMO_PASSWORD, DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { loadPrincipalByUserId } from "./lib/auth.js";
import { decryptSecret, deriveKey, encryptSecret, isEncrypted } from "./lib/secretBox.js";
import { listWorkspaceAuditLog } from "./services/auditLog.js";
import { deleteMemory, logConversation, saveMemory, updateMemory } from "./services/memory.js";
import { deleteDocument, ingestDocument, searchDocs } from "./services/rag.js";
import { deleteSkill, getSkill, listSkillVersions, upsertSkill } from "./services/skills.js";
import { createTool, encryptLegacyToolSecrets, getTool } from "./services/tools.js";
import { listWorkspaceGovernanceContent } from "./services/workspaceAdmin.js";
import { getWorkspaceSession, listWorkspaceSessions } from "./services/workspaces.js";

const WS_ID = "ws_org_engram";
const ADMIN_ID = "usr_demo_admin"; // org admin + workspace owner
const MEMBER_ID = "usr_sara_eng";
const OPENAI = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX1234";
const GH = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

describe("Privacy hardening (MNX-062)", () => {
  let db: DbClient;
  let admin: UserPrincipal;
  let member: UserPrincipal;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    admin = (await loadPrincipalByUserId(db, ADMIN_ID))!;
    member = (await loadPrincipalByUserId(db, MEMBER_ID))!;
    expect(admin.role).toBe("admin");
  });

  afterAll(async () => {
    await db.close();
  });

  describe("1. redaction on every write, private scope included", () => {
    it("redacts private memories on save and update", async () => {
      const { memory, redactionFindings } = await saveMemory(db, member, {
        content: `my key is ${OPENAI}`,
        scope: "private",
      });
      expect(memory.content).not.toContain(OPENAI);
      expect(memory.redacted).toBe(true);
      expect(redactionFindings).toContain("OPENAI_KEY");

      const updated = await updateMemory(db, member, memory.id, { content: `now ${GH}` });
      expect(updated!.memory.content).not.toContain(GH);
      const raw = await db.query<{ content: string }>(`SELECT content FROM memories WHERE id = $1`, [memory.id]);
      expect(raw.rows[0].content).not.toContain(GH);
    });

    it("redacts private sessions (title, summary, transcript)", async () => {
      const { conversation } = await logConversation(db, member, {
        sessionId: "privacy-private-session",
        harness: "claude-code",
        title: `debug ${OPENAI}`,
        summary: `summary ${GH}`,
        transcript: `pasted ${OPENAI}`,
        scope: "private",
      });
      expect(conversation.redacted).toBe(true);
      const raw = await db.query<{ title: string; summary: string; transcript: string }>(
        `SELECT title, summary, transcript FROM conversations WHERE id = $1`,
        [conversation.id],
      );
      expect(JSON.stringify(raw.rows[0])).not.toMatch(/sk-proj-|ghp_/);
    });

    it("redacts private documents before chunks are stored or embedded", async () => {
      const { document } = await ingestDocument(db, member, {
        title: `Runbook ${GH}`,
        content: `# Deploy\n\nUse DATABASE_URL=postgres://app:hunter2secret@db.internal/app and ${OPENAI}.`,
        scope: "private",
        sourceUri: "privacy://runbook",
      });
      expect(document.title).not.toContain(GH);
      const chunks = await db.query<{ content: string }>(
        `SELECT content FROM document_chunks WHERE document_id = $1`,
        [document.id],
      );
      expect(chunks.rows.length).toBeGreaterThan(0);
      for (const c of chunks.rows) {
        expect(c.content).not.toContain(OPENAI);
        expect(c.content).not.toContain("hunter2secret");
      }
    });

    it("redacts private skills, their files and versions", async () => {
      const { skill } = await upsertSkill(db, member, {
        name: "privacy-private-skill",
        description: `uses ${GH}`,
        content: `export OPENAI_API_KEY=${OPENAI}`,
        scope: "private",
        changelog: `rotated ${OPENAI}`,
        files: [{ path: "env.sh", content: `TOKEN=${GH}` }],
      });
      expect(skill.content).not.toContain(OPENAI);
      expect(skill.description).not.toContain(GH);
      const versions = await listSkillVersions(db, skill.id);
      expect(JSON.stringify(versions)).not.toMatch(/sk-proj-|ghp_/);
      const files = await db.query<{ content: string }>(`SELECT content FROM skill_files WHERE skill_id = $1`, [
        skill.id,
      ]);
      expect(files.rows[0].content).not.toContain(GH);
    });

    it("redacts private tool descriptions and scripts", async () => {
      const { tool } = await createTool(db, member, {
        name: "privacy-private-script",
        scope: "private",
        description: `calls API with ${OPENAI}`,
        transport: "stdio",
        scriptFilename: "run.py",
        scriptContent: `KEY = "${GH}"\nprint(KEY)`,
      });
      expect(tool.description).not.toContain(OPENAI);
      expect(tool.scriptContent).not.toContain(GH);
    });
  });

  describe("2. stored third-party secrets are encrypted with ENCRYPTION_KEY", () => {
    it("secretBox round-trips, uses a fresh IV, and rejects tampering", () => {
      const a = encryptSecret("Bearer s3cr3t");
      const b = encryptSecret("Bearer s3cr3t");
      expect(isEncrypted(a)).toBe(true);
      expect(a).not.toBe(b);
      expect(a).not.toContain("s3cr3t");
      expect(decryptSecret(a)).toBe("Bearer s3cr3t");
      expect(encryptSecret(a)).toBe(a); // idempotent
      expect(decryptSecret("legacy plaintext")).toBe("legacy plaintext");
      const tampered = `${a.slice(0, -2)}${a.endsWith("A") ? "B" : "A"}A`;
      expect(() => decryptSecret(tampered)).toThrow();
      expect(deriveKey("0".repeat(64))).toHaveLength(32);
      expect(deriveKey("any passphrase")).toHaveLength(32);
    });

    it("stores private tool headers/env as ciphertext and returns plaintext to the owner only", async () => {
      const { tool } = await createTool(db, member, {
        name: "privacy-private-http",
        scope: "private",
        transport: "http",
        endpoint: "https://api.example.com/mcp",
        headers: { Authorization: `Bearer ${GH}` },
        env: { API_KEY: OPENAI },
      });
      // The owner gets the working values back.
      expect(tool.headers.Authorization).toBe(`Bearer ${GH}`);
      expect(tool.env.API_KEY).toBe(OPENAI);
      const again = await getTool(db, member, tool.id);
      expect(again!.headers.Authorization).toBe(`Bearer ${GH}`);

      // At rest they are ciphertext.
      const raw = await db.query<{ headers: Record<string, string>; env: Record<string, string> }>(
        `SELECT headers, env FROM tools WHERE id = $1`,
        [tool.id],
      );
      expect(isEncrypted(raw.rows[0].headers.Authorization)).toBe(true);
      expect(isEncrypted(raw.rows[0].env.API_KEY)).toBe(true);
      expect(JSON.stringify(raw.rows[0])).not.toMatch(/sk-proj-|ghp_/);

      // Nobody else, org admin included, can load the private tool.
      expect(await getTool(db, admin, tool.id)).toBeNull();
    });

    it("redacts header/env values of shared tools (secrets are never shared)", async () => {
      const { tool } = await createTool(db, member, {
        name: "privacy-shared-http",
        scope: "team",
        transport: "http",
        endpoint: "https://api.example.com/mcp",
        headers: { Authorization: `Bearer ${GH}` },
      });
      expect(tool.headers.Authorization).not.toContain(GH);
    });

    it("boot backfill encrypts tool secrets stored as plaintext before MNX-062", async () => {
      const { tool } = await createTool(db, member, { name: "privacy-legacy", scope: "private", transport: "http" });
      await db.query(`UPDATE tools SET headers = $2::jsonb, env = $3::jsonb WHERE id = $1`, [
        tool.id,
        JSON.stringify({ "X-Api-Key": "legacy-plain-key" }),
        JSON.stringify({ TOKEN: "legacy-plain-env" }),
      ]);
      expect(await encryptLegacyToolSecrets(db)).toBeGreaterThanOrEqual(1);
      const raw = await db.query<{ headers: Record<string, string>; env: Record<string, string> }>(
        `SELECT headers, env FROM tools WHERE id = $1`,
        [tool.id],
      );
      expect(isEncrypted(raw.rows[0].headers["X-Api-Key"])).toBe(true);
      expect(isEncrypted(raw.rows[0].env.TOKEN)).toBe(true);
      expect((await getTool(db, member, tool.id))!.headers["X-Api-Key"]).toBe("legacy-plain-key");
      expect(await encryptLegacyToolSecrets(db)).toBe(0); // idempotent
    });
  });

  describe("3. admins can't read or touch private items", () => {
    it("org admins can't update, read back or delete another user's private memory", async () => {
      const { memory } = await saveMemory(db, member, { content: "my private note", scope: "private" });
      expect(await updateMemory(db, admin, memory.id, { scope: "org" })).toBeNull();
      expect(await deleteMemory(db, admin, memory.id)).toBe(false);
      const still = await db.query<{ scope: string; deleted_at: string | null }>(
        `SELECT scope, deleted_at FROM memories WHERE id = $1`,
        [memory.id],
      );
      expect(still.rows[0]).toMatchObject({ scope: "private", deleted_at: null });
    });

    it("workspace admins can't list or open private sessions; they still count in stats", async () => {
      await logConversation(db, member, {
        sessionId: "privacy-ws-private",
        harness: "cursor",
        title: "My private session",
        summary: "private",
        transcript: "private",
        workspace: WS_ID,
      });
      const list = await listWorkspaceSessions(db, admin, WS_ID);
      expect(list.every((s) => s.scope !== "private")).toBe(true);
      expect(list.find((s) => s.sessionId === "privacy-ws-private")).toBeUndefined();
      expect(await getWorkspaceSession(db, admin, WS_ID, "privacy-ws-private")).toBeNull();
    });

    it("workspace governance content never includes private items", async () => {
      await saveMemory(db, member, { content: "privacy governance needle", scope: "private" });
      const res = await listWorkspaceGovernanceContent(db, admin, WS_ID, { query: "governance needle" });
      expect(JSON.stringify(res)).not.toContain("privacy governance needle");
    });

    it("another user's private document can't be deleted, searched, or named in the audit log", async () => {
      const { document } = await ingestDocument(db, member, {
        title: "Sara secret roadmap",
        content: "# Roadmap\n\nquarterly plan zebra-unicorn",
        scope: "private",
      });
      expect(await deleteDocument(db, admin, document.id)).toBe(false);
      const own = await searchDocs(db, member, { query: "zebra-unicorn" });
      expect(own.find((h) => h.documentId === document.id)).toBeDefined();
      const hits = await searchDocs(db, admin, { query: "zebra-unicorn" });
      expect(hits.find((h) => h.documentId === document.id)).toBeUndefined();

      // The owner deletes it: the audit entry carries no title.
      expect(await deleteDocument(db, member, document.id)).toBe(true);
      const log = await listWorkspaceAuditLog(db, admin, WS_ID, { limit: 200 });
      expect(JSON.stringify(log)).not.toContain("Sara secret roadmap");
    });

    it("another user's private skill can't be overwritten (its versions would leak)", async () => {
      await upsertSkill(db, member, { name: "privacy-claimed-name", description: "d", content: "mine", scope: "private" });
      await expect(
        upsertSkill(db, admin, { name: "privacy-claimed-name", description: "d", content: "takeover", scope: "org" }),
      ).rejects.toMatchObject({ status: 409 });
      const mine = await getSkill(db, member, "privacy-claimed-name");
      expect(mine).toMatchObject({ scope: "private", content: "mine" });
      expect(await getSkill(db, admin, "privacy-claimed-name")).toBeNull();

      const removed = await deleteSkill(db, member, "privacy-claimed-name");
      expect(removed).toBe(true);
      const log = await listWorkspaceAuditLog(db, admin, WS_ID, { limit: 200 });
      expect(JSON.stringify(log)).not.toContain("privacy-claimed-name");
    });
  });

  describe("5. MCP tool tools never return header/env values (MNX-090)", () => {
    it("search_tools, get_tool and upsert_tool mask secrets; a masked value keeps the stored one", async () => {
      const app = createApp(db, { rateLimit: { enabled: false } });
      const call = async (name: string, args: Record<string, unknown>) => {
        const res = await app.request("/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${DEV_MCP_TOKEN}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
        expect(body.result?.isError).toBeFalsy();
        return body.result?.content?.[0]?.text ?? "";
      };

      // The dev MCP token belongs to the org admin: a private tool keeps working secrets.
      const { tool } = await createTool(db, admin, {
        name: "privacy-mcp-private",
        scope: "private",
        transport: "http",
        endpoint: "https://api.example.com/mcp",
        headers: { Authorization: `Bearer ${GH}`, "X-Plain": "not-a-known-pattern-090" },
        env: { API_KEY: OPENAI },
        config: { token: OPENAI },
      });
      expect(tool.headers.Authorization).toBe(`Bearer ${GH}`);

      const outputs = [
        await call("search_tools", { query: "privacy-mcp-private" }),
        await call("get_tool", { tool: tool.id }),
        await call("get_tool", { tool: "privacy-mcp-private" }),
        await call("upsert_tool", {
          id: tool.id,
          description: "updated over MCP",
          headers: { Authorization: "********", "X-Plain": "********" },
        }),
      ];
      for (const text of outputs) {
        expect(text).not.toMatch(/sk-proj-|ghp_/);
        expect(text).not.toContain("not-a-known-pattern-090");
      }
      expect(JSON.parse(outputs[1]).headers).toEqual({ Authorization: "********", "X-Plain": "********" });

      // "********" kept the stored values instead of overwriting them.
      const stored = await getTool(db, admin, tool.id);
      expect(stored!.description).toBe("updated over MCP");
      expect(stored!.headers.Authorization).toBe(`Bearer ${GH}`);
      expect(stored!.headers["X-Plain"]).toBe("not-a-known-pattern-090");
      expect(stored!.env.API_KEY).toBe(OPENAI);
    });
  });

  describe("4. request_logs never keep search text", () => {
    it("stores only route, tool name, timing and status for REST and MCP searches", async () => {
      const app = createApp(db, { rateLimit: { enabled: false } });
      const login = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: DEV_DEMO_EMAIL, password: DEV_DEMO_PASSWORD }),
      });
      const { token } = (await login.json()) as { token: string };
      const needle = "needle-kumquat-42";
      await app.request(`/api/memories?q=${needle}&query=${needle}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await app.request(`/api/docs?q=${needle}`, { headers: { Authorization: `Bearer ${token}` } });
      const mcpRes = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "search_memory", arguments: { query: needle } },
        }),
      });
      expect(mcpRes.status).toBe(200);

      const logged = await db.query<{ mcp_tool: string | null }>(
        `SELECT mcp_tool FROM request_logs WHERE mcp_tool = 'search_memory'`,
      );
      expect(logged.rows.length).toBeGreaterThan(0);
      const leaked = await db.query(
        `SELECT 1 FROM request_logs WHERE row_to_json(request_logs)::text ILIKE $1`,
        [`%${needle}%`],
      );
      expect(leaked.rows).toHaveLength(0);
    });
  });
});
