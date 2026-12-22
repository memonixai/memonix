import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { INPUT_LIMITS } from "./lib/inputLimits.js";

describe("Request body and tool input size caps (MNX-072)", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
  });

  afterAll(async () => {
    await db.close();
  });

  async function mcpCall(name: string, args: Record<string, unknown>) {
    const res = await app.request("/mcp", {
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
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
      error?: { code?: number; message?: string };
    };
    return { status: res.status, json };
  }

  function expectMcpValidationError(res: {
    status: number;
    json: {
      result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
      error?: { code?: number; message?: string };
    };
  }) {
    const hasRpcError = typeof res.json.error?.message === "string";
    const hasToolError = res.json.result?.isError === true;
    expect(hasRpcError || hasToolError).toBe(true);
  }

  describe("Hono bodyLimit middleware (413)", () => {
    it("rejects /mcp with 413 via Content-Length without reading the body stream", async () => {
      let chunksPulled = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            chunksPulled += 1;
            controller.enqueue(new Uint8Array(1024));
          },
        },
        { highWaterMark: 0 },
      );
      const req = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          "Content-Length": String(INPUT_LIMITS.maxRequestBodyBytes + 1),
        },
        body: stream,
        // @ts-expect-error duplex is required by Node fetch for streaming request bodies
        duplex: "half",
      });

      const res = await app.fetch(req);
      expect(res.status).toBe(413);
      expect(req.bodyUsed).toBe(false);
      expect(chunksPulled).toBe(0);
      const body = (await res.json()) as { jsonrpc: string; error: { code: number; message: string } };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.error.code).toBe(-32013);
      expect(body.error.message).toMatch(/too large/i);
    });

    it("rejects streaming /mcp body exceeding limit without buffering the entire stream", async () => {
      const smallLimitApp = createApp(db, {
        rateLimit: { enabled: false },
        maxBodyBytes: 4096,
      });
      let chunksPulled = 0;
      const totalChunks = 50; // 50 * 1024 = 50 KB >> 4 KB
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          if (chunksPulled > totalChunks) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(1024));
        },
      });
      const req = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: stream,
        // @ts-expect-error duplex is required by Node fetch for streaming request bodies
        duplex: "half",
      });

      const res = await smallLimitApp.fetch(req);
      expect(res.status).toBe(413);
      // Should abort right after exceeding 4 KB (~5 chunks), well before 50 chunks
      expect(chunksPulled).toBeLessThan(10);
    });

    it("rejects oversized /api/* request with 413 JSON", async () => {
      const req = new Request("http://localhost/api/memories", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
          "Content-Length": String(INPUT_LIMITS.maxRequestBodyBytes + 100),
        },
        body: "{}",
      });
      const res = await app.fetch(req);
      expect(res.status).toBe(413);
      const body = (await res.json()) as { error: string };
      expect(body.error).toMatch(/too large/i);
    });

    it("rejects oversized /webhooks/paddle request with 413 JSON", async () => {
      const req = new Request("http://localhost/webhooks/paddle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(INPUT_LIMITS.maxRequestBodyBytes + 100),
        },
        body: "{}",
      });
      const res = await app.fetch(req);
      expect(res.status).toBe(413);
    });
  });

  describe("MCP tool input caps", () => {
    it("caps save_memory.content at 20 KB", async () => {
      const res = await mcpCall("save_memory", {
        content: "x".repeat(INPUT_LIMITS.memoryContent + 1),
      });
      expectMcpValidationError(res);
    });

    it("caps upsert_skill.content at 200 KB", async () => {
      const res = await mcpCall("upsert_skill", {
        name: "oversized-skill",
        description: "Oversized skill test",
        content: "x".repeat(INPUT_LIMITS.skillContent + 1),
      });
      expectMcpValidationError(res);
    });

    it("caps ingest_document.content at 2 MB", async () => {
      const res = await mcpCall("ingest_document", {
        title: "Oversized Doc",
        content: "x".repeat(INPUT_LIMITS.documentContent + 1),
      });
      expectMcpValidationError(res);
    });

    it("caps log_conversation.transcript at 2 MB and summary at 50 KB", async () => {
      const resTranscript = await mcpCall("log_conversation", {
        session_id: "sess-oversized-transcript",
        title: "Oversized transcript",
        transcript: "x".repeat(INPUT_LIMITS.transcript + 1),
      });
      expectMcpValidationError(resTranscript);

      const resSummary = await mcpCall("log_conversation", {
        session_id: "sess-oversized-summary",
        title: "Oversized summary",
        summary: "x".repeat(INPUT_LIMITS.summary + 1),
      });
      expectMcpValidationError(resSummary);
    });

    it("caps start_session.task at 2 KB", async () => {
      const res = await mcpCall("start_session", {
        task: "x".repeat(INPUT_LIMITS.task + 1),
      });
      expectMcpValidationError(res);
    });

    it("caps search queries at 2 KB across all search tools", async () => {
      const oversizedQuery = "q".repeat(INPUT_LIMITS.query + 1);
      for (const tool of ["search_skills", "search_docs", "search_memory", "search_conversations"]) {
        const res = await mcpCall(tool, { query: oversizedQuery });
        expectMcpValidationError(res);
      }
    });

    it("caps get_skill.name and get_conversation.session_id", async () => {
      const resSkill = await mcpCall("get_skill", {
        name: "a".repeat(INPUT_LIMITS.identifier + 1),
      });
      expectMcpValidationError(resSkill);

      const resConv = await mcpCall("get_conversation", {
        session_id: "s".repeat(INPUT_LIMITS.sessionId + 1),
      });
      expectMcpValidationError(resConv);
    });
  });

  describe("REST route input caps", () => {
    it("rejects oversized memory, skill, doc, and session payloads with 400", async () => {
      const headers = {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      };

      const memRes = await app.request("/api/memories", {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "x".repeat(INPUT_LIMITS.memoryContent + 1) }),
      });
      expect(memRes.status).toBe(400);

      const skillRes = await app.request("/api/skills", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "too-big-skill",
          description: "Valid description",
          content: "x".repeat(INPUT_LIMITS.skillContent + 1),
        }),
      });
      expect(skillRes.status).toBe(400);

      const docRes = await app.request("/api/docs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Too big doc",
          content: "x".repeat(INPUT_LIMITS.documentContent + 1),
        }),
      });
      expect(docRes.status).toBe(400);

      const sessRes = await app.request("/api/sessions", {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: "rest-oversized-sess",
          title: "Too big session",
          transcript: "x".repeat(INPUT_LIMITS.transcript + 1),
        }),
      });
      expect(sessRes.status).toBe(400);

      const searchRes = await app.request("/api/docs/search", {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "q".repeat(INPUT_LIMITS.query + 1) }),
      });
      expect(searchRes.status).toBe(400);
    });

    it("rejects oversized GET ?q= search queries with 400", async () => {
      const oversizedQuery = "q".repeat(INPUT_LIMITS.query + 1);
      const headers = { Authorization: `Bearer ${DEV_MCP_TOKEN}` };
      for (const path of ["/api/skills", "/api/memories", "/api/sessions"]) {
        const res = await app.request(`${path}?q=${oversizedQuery}`, { headers });
        expect(res.status).toBe(400);
      }
    });
  });

  describe("ingest_document chunk cap", () => {
    it("rejects documents producing more than 500 chunks via MCP and REST without persisting", async () => {
      // 501 short headed sections -> 501 chunks (~11 KB, well under the 2 MB content cap)
      const manySections = Array.from(
        { length: INPUT_LIMITS.maxDocumentChunks + 1 },
        (_, i) => `## Section ${i + 1}\nShort body ${i + 1}.`,
      ).join("\n\n");

      const mcpRes = await mcpCall("ingest_document", {
        title: "Too Many Chunks MCP",
        content: manySections,
      });
      expect(mcpRes.json.result?.isError).toBe(true);
      expect(mcpRes.json.result?.content?.[0]?.text).toMatch(/500 chunks/i);

      const restRes = await app.request("/api/docs", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEV_MCP_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Too Many Chunks REST",
          content: manySections,
        }),
      });
      expect(restRes.status).toBe(413);
      const restBody = (await restRes.json()) as { error: string };
      expect(restBody.error).toMatch(/500 chunks/i);

      const persisted = await db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM documents WHERE title LIKE 'Too Many Chunks%'`,
      );
      expect(Number(persisted.rows[0]?.count ?? 0)).toBe(0);
    });
  });
});
