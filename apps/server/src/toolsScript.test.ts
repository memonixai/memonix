import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { INPUT_LIMITS } from "./lib/inputLimits.js";

describe("Script-backed MCP server tools", () => {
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

  const authHeaders = {
    Authorization: `Bearer ${DEV_MCP_TOKEN}`,
    "Content-Type": "application/json",
  };

  it("creates a script-backed stdio MCP tool, sanitizes filename, defaults launch command, and serves raw download", async () => {
    const scriptBody = `from mcp.server.fastmcp import FastMCP\nmcp = FastMCP("jenkins")\n`;

    const createRes = await app.request("/api/tools", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Jenkins MCP",
        description: "Jenkins stdio MCP server",
        scope: "project",
        kind: "mcp_server",
        transport: "stdio",
        scriptFilename: "../../secrets/jenkins_mcp.py",
        scriptRuntime: "uv",
        scriptContent: scriptBody,
        env: { JENKINS_URL: "${JENKINS_URL}" },
      }),
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      tool: {
        id: string;
        slug: string;
        command: string | null;
        args: string[];
        scriptFilename: string | null;
        scriptRuntime: string | null;
        scriptContent: string | null;
      };
      redactionFindings: string[];
    };

    expect(created.tool.scriptFilename).toBe("jenkins_mcp.py");
    expect(created.tool.scriptRuntime).toBe("uv");
    expect(created.tool.scriptContent).toBe(scriptBody);
    expect(created.tool.command).toBe("uv");
    expect(created.tool.args).toEqual(["run", "~/.memonix/tools/jenkins-mcp/jenkins_mcp.py"]);
    expect(created.redactionFindings).toEqual([]);

    const downloadRes = await app.request(`/api/tools/${created.tool.id}/script`, {
      method: "GET",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toContain("text/plain");
    expect(downloadRes.headers.get("content-disposition")).toBe(
      'attachment; filename="jenkins_mcp.py"',
    );
    expect(downloadRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await downloadRes.text()).toBe(scriptBody);

    // Clearing the script via PATCH removes it and makes download return 404
    const patchRes = await app.request(`/api/tools/${created.tool.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ scriptContent: null }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      tool: { scriptContent: string | null; scriptFilename: string | null; scriptRuntime: string | null };
    };
    expect(patched.tool.scriptContent).toBeNull();
    expect(patched.tool.scriptFilename).toBeNull();
    expect(patched.tool.scriptRuntime).toBeNull();

    const missingRes = await app.request(`/api/tools/${created.tool.id}/script`, {
      method: "GET",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(missingRes.status).toBe(404);
  });

  it("redacts secrets in uploaded scripts for shared scopes", async () => {
    const fakeSecret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const createRes = await app.request("/api/tools", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Leaky Script MCP",
        scope: "project",
        kind: "mcp_server",
        transport: "stdio",
        scriptFilename: "leaky.py",
        scriptContent: `TOKEN = "${fakeSecret}"\n`,
      }),
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      tool: { scriptContent: string | null; redacted: boolean };
      redactionFindings: string[];
    };
    expect(created.tool.redacted).toBe(true);
    expect(created.redactionFindings.length).toBeGreaterThan(0);
    expect(created.tool.scriptContent).not.toContain(fakeSecret);
  });

  it("rejects scripts exceeding INPUT_LIMITS.toolScriptContent", async () => {
    const oversized = "x".repeat(INPUT_LIMITS.toolScriptContent + 1);
    const res = await app.request("/api/tools", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Huge Script",
        kind: "mcp_server",
        transport: "stdio",
        scriptFilename: "huge.py",
        scriptContent: oversized,
      }),
    });
    expect(res.status).toBe(400);
  });
});
