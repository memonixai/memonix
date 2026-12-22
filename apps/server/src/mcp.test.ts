import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "./lib/auth.js";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { ROOT_ADMIN_EMAIL } from "./config.js";


describe("MyMem MCP Streamable HTTP & Core Services", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  async function login(email: string, password: string): Promise<string> {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  }

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
  });

  afterAll(async () => {
    await db.close();
  });

  async function mcpCall(method: string, params?: Record<string, unknown>, id = 1, token = DEV_MCP_TOKEN) {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: params ?? {},
      }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      result?: {
        tools?: Array<{ name: string }>;
        content?: Array<{ type: string; text: string }>;
        isError?: boolean;
      };
      error?: unknown;
    };
  }

  it("rejects unauthenticated /mcp requests with 401", async () => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("registers all core MCP tools over Streamable HTTP", async () => {
    const res = await mcpCall("tools/list");
    const names = res.result?.tools?.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_skill_file",
      "create_project",
      "delete_memory",
      "delete_skill_file",
      "delete_tool",
      "get_conversation",
      "get_skill",
      "get_tool",
      "ingest_document",
      "list_memories",
      "list_projects",
      "log_conversation",
      "move_skill",
      "restore_memory",
      "save_memory",
      "search_conversations",
      "search_docs",
      "search_memory",
      "search_skills",
      "search_tools",
      "start_session",
      "update_memory",
      "upload_url",
      "upsert_skill",
      "upsert_tool",
    ]);
  });

  it("tool integrations: upsert_tool, search_tools, get_tool with install config, delete_tool (MNX-090)", async () => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpCall("tools/call", { name, arguments: args });
      return { isError: res.result?.isError, text: res.result?.content?.[0]?.text ?? "" };
    };

    // A team HTTP MCP server with an auth header.
    const created = await call("upsert_tool", {
      name: "Linear MCP 090",
      description: "Linear issues over MCP",
      transport: "http",
      endpoint: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer lin_api_plainvalue_090" },
      scope: "team",
    });
    expect(created.isError).toBeFalsy();
    const createdPayload = JSON.parse(created.text);
    expect(createdPayload.status).toBe("created");
    expect(createdPayload.tool.headers).toEqual({ Authorization: "********" });
    expect(created.text).not.toContain("lin_api_plainvalue_090");

    // Same name + scope again updates instead of duplicating.
    const again = await call("upsert_tool", { name: "Linear MCP 090", scope: "team", tags: ["issues"] });
    expect(JSON.parse(again.text).status).toBe("updated");
    expect(JSON.parse(again.text).tool.id).toBe(createdPayload.tool.id);

    // A stdio server backed by a script.
    const script = await call("upsert_tool", {
      name: "Repo Stats 090",
      transport: "stdio",
      script_filename: "repo_stats.py",
      script_content: "print('stats')\n",
      env: { STATS_TOKEN: "stats-plain-090" },
      scope: "project",
    });
    expect(script.isError).toBeFalsy();

    const found = await call("search_tools", { query: "Linear" });
    const foundPayload = JSON.parse(found.text);
    const hit = foundPayload.tools.find((t: { name: string }) => t.name === "Linear MCP 090");
    expect(hit).toMatchObject({ kind: "mcp_server", transport: "http", header_names: ["Authorization"] });
    expect(found.text).not.toContain("lin_api_plainvalue_090");

    const linear = JSON.parse((await call("get_tool", { tool: "linear-mcp-090" })).text);
    expect(linear.install.type).toBe("mcp_server");
    expect(linear.install.mcp_json.config.mcpServers["linear-mcp-090"]).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "${LINEAR_MCP_090_AUTHORIZATION}" },
    });
    expect(linear.install.claude_code).toBe(
      'claude mcp add --transport http linear-mcp-090 https://mcp.linear.app/mcp --header "Authorization: $LINEAR_MCP_090_AUTHORIZATION"',
    );
    expect(linear.install.codex.config).toContain("[mcp_servers.linear-mcp-090]");
    expect(linear.install.codex.config).toContain('env_http_headers = { Authorization = "LINEAR_MCP_090_AUTHORIZATION" }');
    expect(linear.install.variables[0].name).toBe("LINEAR_MCP_090_AUTHORIZATION");

    const stats = JSON.parse((await call("get_tool", { tool: "Repo Stats 090" })).text);
    expect(stats.script).toMatchObject({ filename: "repo_stats.py", runtime: "uv", content: "print('stats')\n" });
    expect(stats.install.mcp_json.config.mcpServers["repo-stats-090"]).toEqual({
      command: "uv",
      args: ["run", "~/.memonix/tools/repo-stats-090/repo_stats.py"],
      env: { STATS_TOKEN: "${STATS_TOKEN}" },
    });
    expect(stats.install.script.download).toContain(`/api/tools/${stats.id}/script`);
    expect(JSON.stringify(stats)).not.toContain("stats-plain-090");

    expect((await call("get_tool", { tool: "no-such-tool-090" })).isError).toBe(true);

    const removed = await call("delete_tool", { tool: "Repo Stats 090" });
    expect(JSON.parse(removed.text).status).toBe("deleted");
    expect((await call("get_tool", { tool: "Repo Stats 090" })).isError).toBe(true);
    expect((await call("delete_tool", { tool: linear.id })).isError).toBeFalsy();
  });

  it("tells every harness to bootstrap with start_session on initialize", async () => {
    const res = (await mcpCall("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "any-harness", version: "1.0.0" },
    })) as { result?: { instructions?: string } };
    expect(res.result?.instructions).toContain("start_session");
    expect(res.result?.instructions).toContain("log_conversation");
  });

  it("start_session opens a visible session that log_conversation updates without data loss", async () => {
    const started = await mcpCall("tools/call", {
      name: "start_session",
      arguments: { harness: "cursor", task: "Fix flaky login test" },
    });
    expect(started.result?.isError).toBeFalsy();
    const payload = JSON.parse(started.result?.content?.[0]?.text ?? "{}");
    expect(payload.session_id).toMatch(/^cursor-/);
    expect(Array.isArray(payload.skills)).toBe(true);
    expect(Array.isArray(payload.memories)).toBe(true);

    const found = await mcpCall("tools/call", {
      name: "search_conversations",
      arguments: { query: "flaky login" },
    });
    const sessions = JSON.parse(found.result?.content?.[0]?.text ?? "{}").sessions;
    expect(sessions.map((s: { sessionId: string }) => s.sessionId)).toContain(payload.session_id);

    // A hook uploads the transcript; the agent later sends only a summary.
    await mcpCall("tools/call", {
      name: "log_conversation",
      arguments: { session_id: payload.session_id, harness: "cursor", title: "Fix flaky login test", transcript: "## User\nfix it" },
    });
    await mcpCall("tools/call", {
      name: "log_conversation",
      arguments: { session_id: payload.session_id, harness: "cursor", title: "Fixed flaky login test", summary: "Added retry" },
    });
    const conv = await mcpCall("tools/call", {
      name: "get_conversation",
      arguments: { session_id: payload.session_id },
    });
    const record = JSON.parse(conv.result?.content?.[0]?.text ?? "{}");
    expect(record.transcript).toBe("## User\nfix it");
    expect(record.summary).toBe("Added retry");
    expect(record.title).toBe("Fixed flaky login test");
  });

  it("create_project makes a project without a repo, list_projects shows it with counts, and a duplicate slug is refused (MNX-088)", async () => {
    const created = await mcpCall("tools/call", {
      name: "create_project",
      arguments: { name: "Billing Service", description: "Invoices and dunning" },
    });
    expect(created.result?.isError).toBeFalsy();
    const payload = JSON.parse(created.result?.content?.[0]?.text ?? "{}");
    expect(payload.created).toBe(true);
    expect(payload.project).toMatchObject({ slug: "billing-service", name: "Billing Service", repo_url: null });

    // File a memory under it, then the list counts it
    const saved = await mcpCall("tools/call", {
      name: "save_memory",
      arguments: { content: "Billing retries run nightly at 02:00 UTC", scope: "project", project: "billing-service" },
    });
    expect(saved.result?.isError).toBeFalsy();

    const listed = await mcpCall("tools/call", { name: "list_projects", arguments: {} });
    expect(listed.result?.isError).toBeFalsy();
    const list = JSON.parse(listed.result?.content?.[0]?.text ?? "{}");
    const billing = list.projects.find((p: { slug: string }) => p.slug === "billing-service");
    expect(billing).toMatchObject({ name: "Billing Service", description: "Invoices and dunning" });
    expect(billing.counts).toEqual({ skills: 0, docs: 0, memories: 1 });

    // Same name → same slug → refused, and an explicit taken slug is refused too
    const dupName = await mcpCall("tools/call", { name: "create_project", arguments: { name: "Billing Service" } });
    expect(dupName.result?.isError).toBe(true);
    expect(dupName.result?.content?.[0]?.text).toMatch(/already exists/);
    const dupSlug = await mcpCall("tools/call", {
      name: "create_project",
      arguments: { name: "Another Billing", slug: "billing-service" },
    });
    expect(dupSlug.result?.isError).toBe(true);

    // Explicit slug and repo URL; the same repo again is refused
    const withRepo = await mcpCall("tools/call", {
      name: "create_project",
      arguments: { name: "Ledger", slug: "ledger-core", repo_url: "https://gitlab.example.com/acme/ledger" },
    });
    expect(JSON.parse(withRepo.result?.content?.[0]?.text ?? "{}").project.slug).toBe("ledger-core");
    const dupRepo = await mcpCall("tools/call", {
      name: "create_project",
      arguments: { name: "Ledger Two", repo_url: "https://gitlab.example.com/acme/ledger.git" },
    });
    expect(dupRepo.result?.isError).toBe(true);
    expect(dupRepo.result?.content?.[0]?.text).toMatch(/repository/);

    // Bad slug is rejected by the schema
    const badSlug = await mcpCall("tools/call", {
      name: "create_project",
      arguments: { name: "Bad Slug", slug: "Not A Slug" },
    });
    expect(badSlug.result?.isError ?? Boolean(badSlug.error)).toBe(true);
  });

  it("stores and retrieves skills verbatim without mangling", async () => {
    const exactBody = "# Deploy Runbook\n\n1. Run `kubectl rollout status deploy/api`\n2. Never skip canary.";
    await mcpCall("tools/call", {
      name: "upsert_skill",
      arguments: {
        name: "canary-deploy",
        description: "Exact canary rollout procedure",
        content: exactBody,
        scope: "team",
      },
    });

    const getRes = await mcpCall("tools/call", {
      name: "get_skill",
      arguments: { name: "canary-deploy" },
    });
    const text = getRes.result?.content?.[0]?.text ?? "";
    expect(text).toContain(exactBody);
  });

  it("ingests and retrieves RAG docs via hybrid FTS + vector search with citations", async () => {
    await mcpCall("tools/call", {
      name: "ingest_document",
      arguments: {
        title: "OAuth 2.1 Gateway Spec",
        source_uri: "specs/oauth21.md",
        tier: "spec",
        scope: "project",
        content:
          "# PKCE Requirement\n\nAll MCP OAuth 2.1 clients must enforce S256 PKCE code challenges.",
      },
    });

    const searchRes = await mcpCall("tools/call", {
      name: "search_docs",
      arguments: { query: "PKCE OAuth 2.1", tier: "spec", top_k: 3 },
    });
    const parsed = JSON.parse(searchRes.result?.content?.[0]?.text ?? "{}") as {
      count: number;
      results: Array<{ citation: string; content: string }>;
    };
    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.results[0].citation).toContain("OAuth 2.1 Gateway Spec");
    expect(parsed.results[0].content).toContain("S256 PKCE");
  });

  it("redacts secrets automatically when saving shared team memories", async () => {
    const saveRes = await mcpCall("tools/call", {
      name: "save_memory",
      arguments: {
        content: "Use token sk-proj-abcdefghijklmnopqrstuvwxyz123456 for staging only",
        scope: "team",
        kind: "gotcha",
      },
    });
    const saved = JSON.parse(saveRes.result?.content?.[0]?.text ?? "{}") as {
      redacted: boolean;
      redactionFindings: string[];
    };
    expect(saved.redacted).toBe(true);
    expect(saved.redactionFindings).toContain("OPENAI_KEY");

    const searchRes = await mcpCall("tools/call", {
      name: "search_memory",
      arguments: { query: "staging only", scope: "team" },
    });
    const found = JSON.parse(searchRes.result?.content?.[0]?.text ?? "{}") as {
      memories: Array<{ content: string }>;
    };
    expect(found.memories[0].content).toContain("[REDACTED:OPENAI_KEY]");
    expect(found.memories[0].content).not.toContain("sk-proj-");
  });

  it("logs and retrieves conversations", async () => {
    await mcpCall("tools/call", {
      name: "log_conversation",
      arguments: {
        session_id: "sess_test_cursor_99",
        harness: "cursor",
        title: "Investigated vector index latency",
        summary: "Added HNSW notes and verified RRF fusion",
        transcript: "User: Check latency\nAssistant: Verified under 12ms.",
      },
    });

    const getRes = await mcpCall("tools/call", {
      name: "get_conversation",
      arguments: { session_id: "sess_test_cursor_99" },
    });
    const conv = JSON.parse(getRes.result?.content?.[0]?.text ?? "{}") as {
      sessionId: string;
      harness: string;
      scope: string;
    };
    expect(conv.sessionId).toBe("sess_test_cursor_99");
    expect(conv.harness).toBe("cursor");
    expect(conv.scope).toBe("private");
  });

  it("auto-creates a project when a GitHub repo URL is seen and stays idempotent", async () => {
    const saveRes = await mcpCall("tools/call", {
      name: "save_memory",
      arguments: {
        content: "Adopted Biome formatter in https://github.com/acme/payments-gateway/pull/18",
        scope: "project",
        kind: "decision",
      },
    });
    const saved = JSON.parse(saveRes.result?.content?.[0]?.text ?? "{}") as {
      projectId: string | null;
      autoCreatedProjects: Array<{ id: string; name: string; repoUrl: string }>;
    };
    expect(saved.autoCreatedProjects).toHaveLength(1);
    expect(saved.autoCreatedProjects[0].name).toBe("acme/payments-gateway");
    expect(saved.autoCreatedProjects[0].repoUrl).toBe("https://github.com/acme/payments-gateway");
    expect(saved.projectId).toBe(saved.autoCreatedProjects[0].id);

    // Seeing the same repo in SSH format in a session should reuse the project (no duplicate)
    const logRes = await mcpCall("tools/call", {
      name: "log_conversation",
      arguments: {
        session_id: "sess_gh_reuse_01",
        harness: "antigravity",
        title: "Configured CI for payments-gateway",
        summary: "Updated workflow in git@github.com:acme/payments-gateway.git",
        scope: "project",
      },
    });
    const logged = JSON.parse(logRes.result?.content?.[0]?.text ?? "{}") as {
      projectId: string | null;
      autoCreatedProjects: Array<{ id: string }>;
    };
    expect(logged.autoCreatedProjects).toHaveLength(0);
    expect(logged.projectId).toBe(saved.projectId);
  });

  it("supports harness-scoped decisions, skills, and sessions", async () => {
    await mcpCall("tools/call", {
      name: "save_memory",
      arguments: {
        content: "Always run vitest in watch=false mode for Codex agents.",
        scope: "team",
        kind: "decision",
        harness: "codex",
      },
    });

    const res = await mcpCall("tools/call", {
      name: "search_memory",
      arguments: { harness: "codex", scope: "all" },
    });
    const parsed = JSON.parse(res.result?.content?.[0]?.text ?? "{}") as {
      memories: Array<{ content: string; harness: string | null }>;
    };
    expect(parsed.memories.some((m) => m.harness === "codex" && m.content.includes("vitest"))).toBe(
      true,
    );

    // Personal skill creation via REST API
    const skillRes = await app.request("/api/skills", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "personal-commit-style",
        description: "Personal conventional commits checklist",
        content: "# Commit Style\n\nAlways use conventional commit prefixes.",
        scope: "private",
      }),
    });
    expect(skillRes.status).toBe(201);

    const listPersonal = await app.request("/api/skills?scope=private", {
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(listPersonal.status).toBe(200);
    const listData = (await listPersonal.json()) as {
      skills: Array<{ slug: string; scope: string }>;
    };
    expect(listData.skills.some((s) => s.slug === "personal-commit-style" && s.scope === "private")).toBe(
      true,
    );
  });

  it("enforces project-only vs specific-team skill access and supports multiple teams", async () => {
    // 1. Create a second team ("Frontend Team")
    const createTeamRes = await app.request("/api/teams", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Frontend Team" }),
    });
    expect(createTeamRes.status).toBe(201);
    const frontendTeam = (await createTeamRes.json()) as { id: string; slug: string };

    // 2. Create a team skill in Frontend Team
    const teamSkillRes = await app.request("/api/skills", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "frontend-a11y-rules",
        description: "Accessibility rules for Frontend Team",
        content: "# A11y Rules\n\nAlways include aria-labels on icon buttons.",
        scope: "team",
        team: frontendTeam.id,
      }),
    });
    expect(teamSkillRes.status).toBe(201);

    // 3. Seed an existing org member and add them to billing-api project only (NOT in any team)
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash)
       VALUES ('usr_pat_contractor', 'org_engram', 'contractor@acme.dev', 'Pat Contractor', 'member', $1)`,
      [hashPassword("mymem-dev")],
    );
    const addProjMemberRes = await app.request("/api/projects/prj_billing_api/members", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "contractor@acme.dev" }),
    });
    expect(addProjMemberRes.status).toBe(201);

    // Create a skill in billing-api project
    const billingSkillRes = await app.request("/api/skills", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "billing-retry-policy",
        description: "Stripe retry rules for billing-api",
        content: "# Billing Retries\n\nUse idempotency keys on every charge.",
        scope: "project",
        project: "prj_billing_api",
      }),
    });
    expect(billingSkillRes.status).toBe(201);

    // Log in as contractor (project-only user)
    const contractorLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "contractor@acme.dev", password: "mymem-dev" }),
    });
    expect(contractorLogin.status).toBe(200);
    const { token: contractorToken } = (await contractorLogin.json()) as { token: string };

    // Contractor should see billing-retry-policy, NOT mcp-tool-design (other project), NOT team skills
    const contractorSkillsRes = await app.request("/api/skills?scope=all", {
      headers: { Authorization: `Bearer ${contractorToken}` },
    });
    const contractorSkills = ((await contractorSkillsRes.json()) as {
      skills: Array<{ slug: string }>;
    }).skills.map((s) => s.slug);

    expect(contractorSkills).toContain("billing-retry-policy");
    expect(contractorSkills).not.toContain("mcp-tool-design");
    expect(contractorSkills).not.toContain("postgres-safe-migrations");
    expect(contractorSkills).not.toContain("frontend-a11y-rules");

    // 4. Seed a Frontend-Team-only person and add them to Frontend Team
    await db.query(
      `INSERT INTO users (id, org_id, email, name, role, password_hash)
       VALUES ('usr_uma_ui', 'org_engram', 'ui@acme.dev', 'Uma UI', 'member', $1)`,
      [hashPassword("mymem-dev")],
    );
    const addTeamMemberRes = await app.request(`/api/teams/${frontendTeam.id}/members`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "ui@acme.dev" }),
    });
    expect(addTeamMemberRes.status).toBe(201);

    const uiLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ui@acme.dev", password: "mymem-dev" }),
    });
    const { token: uiToken } = (await uiLogin.json()) as { token: string };

    const uiSkillsRes = await app.request("/api/skills?scope=all", {
      headers: { Authorization: `Bearer ${uiToken}` },
    });
    const uiSkills = ((await uiSkillsRes.json()) as {
      skills: Array<{ slug: string }>;
    }).skills.map((s) => s.slug);

    expect(uiSkills).toContain("frontend-a11y-rules");
    expect(uiSkills).not.toContain("postgres-safe-migrations");
    expect(uiSkills).not.toContain("billing-retry-policy");
  });

  it("supports adding, listing, retrieving via MCP, and deleting skill files", async () => {
    const addFileRes = await app.request("/api/skills/canary-deploy/files", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        path: "scripts/verify-canary.sh",
        content: "#!/usr/bin/env bash\nkubectl rollout status deploy/api\n",
      }),
    });
    expect(addFileRes.status).toBe(201);
    const { file } = (await addFileRes.json()) as { file: { id: string; path: string } };
    expect(file.path).toBe("scripts/verify-canary.sh");

    // REST GET skill returns attached files
    const detailRes = await app.request("/api/skills/canary-deploy", {
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { files: Array<{ id: string; path: string }> };
    expect(detail.files.some((f) => f.path === "scripts/verify-canary.sh")).toBe(true);

    // MCP get_skill includes attached skill files
    const mcpRes = await mcpCall("tools/call", {
      name: "get_skill",
      arguments: { name: "canary-deploy" },
    });
    const text = mcpRes.result?.content?.[0]?.text ?? "";
    expect(text).toContain("scripts/verify-canary.sh");
    expect(text).toContain("kubectl rollout status deploy/api");

    // Delete file
    const delRes = await app.request(`/api/skills/canary-deploy/files/${file.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(delRes.status).toBe(200);
  });

  it("moves a skill from personal (private) to project and team scopes with membership checks", async () => {
    // 1. Create a personal skill as the seeded admin
    const createRes = await app.request("/api/skills", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "personal-debug-checklist",
        description: "My personal debugging runbook",
        content: "# Debug Checklist\n1. Check logs first.",
        scope: "private",
      }),
    });
    expect(createRes.status).toBe(201);
    const { skill: created } = (await createRes.json()) as {
      skill: { id: string; scope: string; projectId: string | null; teamId: string | null };
    };
    expect(created.scope).toBe("private");

    // 2. Fetch available projects and teams
    const meRes = await app.request("/api/me", {
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    const me = (await meRes.json()) as {
      projects: Array<{ id: string }>;
      teams: Array<{ id: string }>;
    };
    const targetProjectId = me.projects[0].id;
    const targetTeamId = me.teams[0].id;

    // 3. Move personal skill -> project
    const moveToProjRes = await app.request(`/api/skills/${created.id}/scope`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ scope: "project", project: targetProjectId }),
    });
    expect(moveToProjRes.status).toBe(200);
    const { skill: movedToProj } = (await moveToProjRes.json()) as {
      skill: { id: string; scope: string; projectId: string | null };
    };
    expect(movedToProj.scope).toBe("project");
    expect(movedToProj.projectId).toBe(targetProjectId);

    // 4. Move project skill -> team
    const moveToTeamRes = await app.request(`/api/skills/${created.id}/scope`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ scope: "team", team: targetTeamId }),
    });
    expect(moveToTeamRes.status).toBe(200);
    const { skill: movedToTeam } = (await moveToTeamRes.json()) as {
      skill: { id: string; scope: string; projectId: string | null; teamId: string | null };
    };
    expect(movedToTeam.scope).toBe("team");
    expect(movedToTeam.teamId).toBe(targetTeamId);
    expect(movedToTeam.projectId).toBeNull();

    // 5. Non-member cannot move their personal skill into a project they don't belong to
    const uiLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ui@acme.dev", password: "mymem-dev" }),
    });
    const { token: uiToken } = (await uiLogin.json()) as { token: string };

    const uiPrivateSkillRes = await app.request("/api/skills", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${uiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "uma-personal-notes",
        description: "Personal CSS notes",
        content: "# CSS Notes\nUse logical properties.",
        scope: "private",
      }),
    });
    expect(uiPrivateSkillRes.status).toBe(201);
    const { skill: uiSkill } = (await uiPrivateSkillRes.json()) as { skill: { id: string } };

    const forbiddenMove = await app.request(`/api/skills/${uiSkill.id}/scope`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${uiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ scope: "project", project: targetProjectId }),
    });
    expect(forbiddenMove.status).toBe(403);
  });

  it("move_skill moves a skill private → project → workspace → private over MCP without a version bump, and skill files round-trip (MNX-089)", async () => {
    const parse = (r: Awaited<ReturnType<typeof mcpCall>>) => JSON.parse(r.result?.content?.[0]?.text ?? "{}");

    // upsert_skill with files
    const created = await mcpCall("tools/call", {
      name: "upsert_skill",
      arguments: {
        name: "mcp-move-runbook",
        description: "Runbook moved between scopes over MCP",
        content: "# Move Runbook\n\nRun scripts/check.sh before merging.",
        scope: "private",
        files: [{ path: "scripts/check.sh", content: "#!/usr/bin/env bash\necho checked\n" }],
      },
    });
    expect(created.result?.isError).toBeFalsy();
    const saved = parse(created);
    expect(saved).toMatchObject({ scope: "private", version: 1, files: ["scripts/check.sh"] });

    const fetched = await mcpCall("tools/call", { name: "get_skill", arguments: { name: "mcp-move-runbook" } });
    expect(fetched.result?.content?.[0]?.text).toContain("### scripts/check.sh");
    expect(fetched.result?.content?.[0]?.text).toContain("echo checked");

    // private → project
    const toProject = await mcpCall("tools/call", {
      name: "move_skill",
      arguments: { name: "mcp-move-runbook", scope: "project", project: "prj_billing_api" },
    });
    expect(toProject.result?.isError).toBeFalsy();
    expect(parse(toProject)).toMatchObject({ status: "moved", scope: "project", projectId: "prj_billing_api", version: 1 });

    // project → workspace (seeded admin is a workspace admin)
    const toWorkspace = await mcpCall("tools/call", {
      name: "move_skill",
      arguments: { name: "mcp-move-runbook", scope: "workspace" },
    });
    expect(toWorkspace.result?.isError).toBeFalsy();
    const inWorkspace = parse(toWorkspace);
    expect(inWorkspace).toMatchObject({ scope: "workspace", projectId: null, version: 1 });
    expect(inWorkspace.workspaceId).toBeTruthy();

    // A non-admin workspace member can neither move nor attach files to a workspace skill
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, 'usr_uma_ui', 'member')
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'member'`,
      [inWorkspace.workspaceId],
    );
    const uiToken = await login("ui@acme.dev", "mymem-dev");
    const uiMove = await mcpCall(
      "tools/call",
      { name: "move_skill", arguments: { name: "mcp-move-runbook", scope: "private" } },
      1,
      uiToken,
    );
    expect(uiMove.result?.isError).toBe(true);
    expect(uiMove.result?.content?.[0]?.text).toMatch(/workspace admins/i);
    const uiFile = await mcpCall(
      "tools/call",
      { name: "add_skill_file", arguments: { skill: "mcp-move-runbook", path: "evil.sh", content: "rm -rf /" } },
      1,
      uiToken,
    );
    expect(uiFile.result?.isError).toBe(true);
    expect(uiFile.result?.content?.[0]?.text).toMatch(/workspace admins/i);

    // ...nor move their own skill into a project they don't belong to
    await mcpCall(
      "tools/call",
      {
        name: "upsert_skill",
        arguments: { name: "uma-mcp-notes", description: "Uma's notes", content: "# Notes\nUse logical CSS.", scope: "private" },
      },
      1,
      uiToken,
    );
    const uiIntoProject = await mcpCall(
      "tools/call",
      { name: "move_skill", arguments: { name: "uma-mcp-notes", scope: "project", project: "prj_billing_api" } },
      1,
      uiToken,
    );
    expect(uiIntoProject.result?.isError).toBe(true);
    expect(uiIntoProject.result?.content?.[0]?.text).toMatch(/not a member/);

    // workspace → back to private, still v1, files kept
    const back = await mcpCall("tools/call", {
      name: "move_skill",
      arguments: { name: "mcp-move-runbook", scope: "private" },
    });
    expect(parse(back)).toMatchObject({ scope: "private", projectId: null, teamId: null, workspaceId: null, version: 1 });

    // add_skill_file then delete_skill_file by path
    const added = await mcpCall("tools/call", {
      name: "add_skill_file",
      arguments: { skill: "mcp-move-runbook", path: "/templates/pr.md", content: "## PR checklist", mime_type: "text/markdown" },
    });
    expect(added.result?.isError).toBeFalsy();
    expect(parse(added)).toMatchObject({ status: "saved", path: "templates/pr.md", mimeType: "text/markdown" });

    let text = (await mcpCall("tools/call", { name: "get_skill", arguments: { name: "mcp-move-runbook" } })).result
      ?.content?.[0]?.text;
    expect(text).toContain("### templates/pr.md");
    expect(text).toContain("### scripts/check.sh");
    expect(text).toContain("(v1)");

    const removed = await mcpCall("tools/call", {
      name: "delete_skill_file",
      arguments: { skill: "mcp-move-runbook", path: "templates/pr.md" },
    });
    expect(parse(removed)).toMatchObject({ status: "deleted", path: "templates/pr.md" });
    const missing = await mcpCall("tools/call", {
      name: "delete_skill_file",
      arguments: { skill: "mcp-move-runbook", path: "templates/pr.md" },
    });
    expect(missing.result?.isError).toBe(true);

    text = (await mcpCall("tools/call", { name: "get_skill", arguments: { name: "mcp-move-runbook" } })).result?.content?.[0]
      ?.text;
    expect(text).not.toContain("templates/pr.md");
    expect(text).toContain("scripts/check.sh");
  });

  it("manages MCP server & integration tools across personal, project, and team scopes with isolation and redaction", async () => {
    // 1. Seeded tools should be visible in respective scopes
    const teamToolsRes = await app.request("/api/tools?scope=team", {
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(teamToolsRes.status).toBe(200);
    const teamTools = ((await teamToolsRes.json()) as {
      tools: Array<{ slug: string; kind: string; scope: string }>;
    }).tools;
    expect(teamTools.some((t) => t.slug === "github-mcp" && t.kind === "mcp_server")).toBe(true);

    // 2. Create a shared project MCP server with a raw secret header -> should auto-redact
    const createProjToolRes = await app.request("/api/tools", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Stripe Billing MCP",
        description: "MCP server for inspecting Stripe invoices",
        scope: "project",
        project: "prj_billing_api",
        kind: "mcp_server",
        transport: "http",
        endpoint: "https://mcp.stripe.com/",
        headers: { Authorization: "Bearer sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
        tags: ["stripe", "billing"],
      }),
    });
    expect(createProjToolRes.status).toBe(201);
    const createdProjTool = (await createProjToolRes.json()) as {
      tool: { id: string; slug: string; enabled: boolean; redacted: boolean; headers: Record<string, string> };
      redactionFindings: string[];
    };
    expect(createdProjTool.tool.slug).toBe("stripe-billing-mcp");
    expect(createdProjTool.tool.redacted).toBe(true);
    expect(createdProjTool.redactionFindings).toContain("OPENAI_KEY");
    expect(createdProjTool.tool.headers.Authorization).not.toContain("sk-proj-");

    // 3. Toggle enabled -> false via PATCH
    const patchRes = await app.request(`/api/tools/${createdProjTool.tool.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { tool: { enabled: boolean } };
    expect(patched.tool.enabled).toBe(false);

    // 4. Create a personal (private) integration tool
    const createPrivateRes = await app.request("/api/tools", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEV_MCP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Local Filesystem MCP",
        description: "Personal stdio MCP server",
        scope: "private",
        kind: "mcp_server",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      }),
    });
    expect(createPrivateRes.status).toBe(201);
    const createdPrivate = (await createPrivateRes.json()) as { tool: { id: string; slug: string } };

    // 5. Contractor (member of prj_billing_api only) should see stripe-billing-mcp, NOT personal or team tools
    const contractorLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "contractor@acme.dev", password: "mymem-dev" }),
    });
    const { token: contractorToken } = (await contractorLogin.json()) as { token: string };

    const contractorToolsRes = await app.request("/api/tools?scope=all", {
      headers: { Authorization: `Bearer ${contractorToken}` },
    });
    const contractorSlugs = ((await contractorToolsRes.json()) as {
      tools: Array<{ slug: string }>;
    }).tools.map((t) => t.slug);

    expect(contractorSlugs).toContain("stripe-billing-mcp");
    expect(contractorSlugs).not.toContain("local-filesystem-mcp");
    expect(contractorSlugs).not.toContain("github-mcp");
    expect(contractorSlugs).not.toContain("postgres-read-only-mcp");

    // 6. Delete the private tool
    const delRes = await app.request(`/api/tools/${createdPrivate.tool.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
    });
    expect(delRes.status).toBe(200);
  });

  it("blocks public registration of reserved admin emails", async () => {
    const res = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Imposter", email: ROOT_ADMIN_EMAIL.toUpperCase(), password: "hunter22" }),
    });
    expect([403, 409]).toContain(res.status);
  });

  describe("memory CRUD over MCP (MNX-064)", () => {
    async function mcpAs(token: string, name: string, args: Record<string, unknown>) {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result?: { content?: Array<{ text: string }>; isError?: boolean } };
      const text = body.result?.content?.[0]?.text ?? "";
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text);
      } catch {
        /* plain-text error */
      }
      return { isError: !!body.result?.isError, text, json };
    }

    async function saveOrgMemory(content: string): Promise<string> {
      const saved = await mcpAs(DEV_MCP_TOKEN, "save_memory", { content, scope: "org", kind: "fact" });
      expect(saved.isError).toBe(false);
      return saved.json.id as string;
    }

    async function searchIds(token: string, query: string): Promise<string[]> {
      const found = await mcpAs(token, "search_memory", { query });
      return ((found.json.memories as Array<{ id: string }>) ?? []).map((m) => m.id);
    }

    it("updates, soft-deletes, lists the trash and restores a memory, logging actor, harness and session", async () => {
      const id = await saveOrgMemory("Zebracache TTL is 30 seconds for the pricing API.");

      const updated = await mcpAs(DEV_MCP_TOKEN, "update_memory", {
        id,
        content: "Zebracache TTL is 90 seconds for the pricing API (raised in Dec).",
        kind: "decision",
        harness: "codex",
        session_id: "codex-sess-064",
      });
      expect(updated.isError).toBe(false);
      expect(updated.json).toMatchObject({ status: "updated", id, kind: "decision", scope: "org" });
      expect(updated.json.content).toContain("90 seconds");

      const listed = await mcpAs(DEV_MCP_TOKEN, "list_memories", { kind: "decision", limit: 50 });
      expect((listed.json.memories as Array<{ id: string }>).map((m) => m.id)).toContain(id);

      const deleted = await mcpAs(DEV_MCP_TOKEN, "delete_memory", { id, harness: "codex", session_id: "codex-sess-064" });
      expect(deleted.json).toMatchObject({ status: "deleted", restorable: true });
      expect(await searchIds(DEV_MCP_TOKEN, "Zebracache")).not.toContain(id);

      const trash = await mcpAs(DEV_MCP_TOKEN, "list_memories", { deleted: true });
      const trashed = (trash.json.memories as Array<{ id: string; deletedAt?: string }>).find((m) => m.id === id);
      expect(trashed?.deletedAt).toBeTruthy();

      // Deleting twice or updating a deleted memory reports not found.
      expect((await mcpAs(DEV_MCP_TOKEN, "delete_memory", { id })).isError).toBe(true);
      expect((await mcpAs(DEV_MCP_TOKEN, "update_memory", { id, kind: "fact" })).isError).toBe(true);

      // Restore from the web UI endpoint.
      const restore = await app.request(`/api/memories/${id}/restore`, {
        method: "POST",
        headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
      });
      expect(restore.status).toBe(200);
      expect(await searchIds(DEV_MCP_TOKEN, "Zebracache")).toContain(id);

      const audit = await db.query<{ action: string; actor_user_id: string; metadata: Record<string, unknown> }>(
        `SELECT action, actor_user_id, metadata FROM audit_log WHERE target_id = $1 ORDER BY created_at`,
        [id],
      );
      expect(audit.rows.map((r) => r.action)).toEqual(["memory.updated", "memory.deleted", "memory.restored"]);
      expect(audit.rows[0].actor_user_id).toBeTruthy();
      expect(audit.rows[0].metadata).toMatchObject({ via: "mcp", harness: "codex", sessionId: "codex-sess-064" });
      expect(audit.rows[2].metadata).toMatchObject({ via: "web" });
    });

    it("refuses a member changing someone else's shared memory", async () => {
      const id = await saveOrgMemory("Quokka queue retries five times before dead-lettering.");
      const contractorToken = await login("contractor@acme.dev", "mymem-dev");

      const upd = await mcpAs(contractorToken, "update_memory", { id, content: "Quokka queue never retries." });
      expect(upd.isError).toBe(true);
      expect(upd.text).toMatch(/author or an org admin/);
      const del = await mcpAs(contractorToken, "delete_memory", { id });
      expect(del.isError).toBe(true);
      expect(await searchIds(DEV_MCP_TOKEN, "Quokka")).toContain(id);

      // A member can still edit and delete their own memory.
      const own = await mcpAs(contractorToken, "save_memory", { content: "Contractor note: use the staging VPN." });
      const ownId = own.json.id as string;
      expect((await mcpAs(contractorToken, "update_memory", { id: ownId, kind: "gotcha" })).json.kind).toBe("gotcha");
      expect((await mcpAs(contractorToken, "delete_memory", { id: ownId })).isError).toBe(false);
      expect((await mcpAs(contractorToken, "restore_memory", { id: ownId })).json.status).toBe("restored");
    });

    it("refuses a memory id from another tenant as not found", async () => {
      const id = await saveOrgMemory("Narwhal service owns the invoice PDFs.");
      const password = "OtherTenant#2026";
      const reg = await app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Other Tenant", email: "other-tenant@example.test", password }),
      });
      expect(reg.status).toBe(202);
      await db.query(`UPDATE users SET email_verified_at = NOW() WHERE lower(email) = 'other-tenant@example.test'`);
      const otherToken = await login("other-tenant@example.test", password);

      for (const tool of ["update_memory", "delete_memory", "restore_memory"]) {
        const res = await mcpAs(otherToken, tool, { id, content: "hijacked content here" });
        expect(res.isError).toBe(true);
        expect(res.text).toMatch(/not found/i);
      }
      const rest = await app.request(`/api/memories/${id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${otherToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ content: "hijacked via REST" }),
      });
      expect(rest.status).toBe(404);
      expect(await searchIds(DEV_MCP_TOKEN, "Narwhal")).toContain(id);
    });
  });

  describe("capabilities catalog, resources and prompts (MNX-091)", () => {
    async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { result?: Record<string, any>; error?: { code: number; message: string } };
    }
    async function tool(token: string, name: string, args: Record<string, unknown>) {
      const body = await rpc(token, "tools/call", { name, arguments: args });
      const text = body.result?.content?.[0]?.text ?? "";
      let json: Record<string, any> = {};
      try {
        json = JSON.parse(text);
      } catch {
        /* plain-text error */
      }
      return { isError: !!body.result?.isError, text, json };
    }

    let contractorToken: string;
    let docId: string;
    let toolId: string;

    beforeAll(async () => {
      contractorToken = await login("contractor@acme.dev", "mymem-dev");
      // Shared (org) items everyone in the org sees, and private ones only the demo user sees.
      await tool(DEV_MCP_TOKEN, "upsert_skill", {
        name: "pelican-release",
        description: "Ship a Pelican release. Tags, changelog and the canary.",
        content: "# Pelican release\n\n1. Tag the build.\n2. Watch the canary.",
        scope: "org",
      });
      await tool(DEV_MCP_TOKEN, "upsert_skill", {
        name: "secret-walrus-notes",
        description: "Private walrus runbook",
        content: "# Walrus\n\nOnly for me.",
        scope: "private",
      });
      const ingested = await tool(DEV_MCP_TOKEN, "ingest_document", {
        title: "Pelican Architecture",
        content: "# Pelican ingestion\n\nPelican batches uploads through the albatross queue before indexing.",
        tier: "spec",
        scope: "org",
      });
      docId = ingested.json.documentId;
      const created = await app.request("/api/tools", {
        method: "POST",
        headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Pelican Tracker",
          description: "Pelican issue tracker MCP server.",
          scope: "org",
          endpoint: "https://tracker.example.test/mcp",
          transport: "http",
          headers: { "X-Api-Key": "pelican-header-secret-value" },
        }),
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { id?: string; tool?: { id: string } };
      toolId = (createdBody.tool?.id ?? createdBody.id) as string;

      // An older session about the task (a handoff with a Next: line), then newer unrelated ones.
      await tool(DEV_MCP_TOKEN, "log_conversation", {
        session_id: "sess-pelican-old",
        harness: "codex",
        title: "Pelican albatross queue backpressure",
        summary: "Investigated backpressure in the albatross queue.\nNext: add a dead-letter topic for oversized uploads",
        transcript: "User: why does MNX-777 stall?\nAssistant: the file apps/server/src/pelican/queue.ts holds a lock.\nUser: ok",
        scope: "org",
      });
      for (let i = 0; i < 6; i++) {
        await tool(DEV_MCP_TOKEN, "log_conversation", {
          session_id: `sess-filler-${i}`,
          harness: "cursor",
          title: `Unrelated chore ${i}`,
          summary: "Bumped dependencies",
          scope: "org",
        });
      }
      await tool(DEV_MCP_TOKEN, "log_conversation", {
        session_id: "sess-private-walrus",
        harness: "claude-code",
        title: "Private walrus work",
        summary: "MNX-777 private notes",
        transcript: "walrus MNX-777 secret",
        scope: "private",
      });
    });

    it("start_session returns the catalog with docs, tools and task matches, and the old matching session with its Next: line", async () => {
      const started = await tool(DEV_MCP_TOKEN, "start_session", {
        harness: "claude-code",
        task: "Fix pelican albatross queue backpressure",
      });
      expect(started.isError).toBe(false);
      const p = started.json;
      expect(p.counts.skills).toBeGreaterThan(0);
      expect(p.counts.docs).toBeGreaterThan(0);
      expect(p.counts.tools).toBeGreaterThan(0);
      expect(p.skills.map((s: { slug: string }) => s.slug)).toContain("pelican-release");
      expect(Object.values(p.docs).flatMap((t: any) => Object.values(t).flat())).toContain("Pelican Architecture");
      expect(p.tools.map((t: { name: string }) => t.name)).toContain("Pelican Tracker");
      expect(JSON.stringify({ projects: p.projects, skills: p.skills, docs: p.docs, tools: p.tools }).length).toBeLessThan(4096);

      expect(p.matched.docs.map((d: { citation: string }) => d.citation).join(" ")).toContain("Pelican Architecture");
      expect(p.matched.tools.map((t: { name: string }) => t.name)).toContain("Pelican Tracker");

      const old = p.matched_sessions.find((s: { session_id: string }) => s.session_id === "sess-pelican-old");
      expect(old).toMatchObject({ match: "task", harness: "codex", next: "add a dead-letter topic for oversized uploads" });
      expect(old.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // The old session is not among the 5 newest, so only task matching finds it.
      const recentIds = p.recent_sessions.map((s: { session_id: string }) => s.session_id);
      expect(recentIds).not.toContain("sess-pelican-old");
      expect(p.recent_sessions.every((s: { match: string }) => s.match === "recent")).toBe(true);
      // No secret values anywhere in the payload.
      expect(started.text).not.toContain("pelican-header-secret-value");
    });

    it("start_session keywords and search_conversations keyword mode find exact identifiers with snippets", async () => {
      const started = await tool(DEV_MCP_TOKEN, "start_session", { harness: "claude-code", task: "something else", keywords: ["MNX-777"] });
      expect(started.json.matched_sessions.map((s: { session_id: string }) => s.session_id)).toContain("sess-pelican-old");

      const found = await tool(DEV_MCP_TOKEN, "search_conversations", { keywords: ["apps/server/src/pelican/queue.ts"] });
      expect(found.isError).toBe(false);
      expect(found.json.mode).toBe("keywords");
      const hit = found.json.sessions.find((s: { session_id: string }) => s.session_id === "sess-pelican-old");
      expect(hit.matched_keywords).toEqual(["apps/server/src/pelican/queue.ts"]);
      expect(hit.snippets[0]).toMatchObject({ field: "transcript", line: 2 });
      expect(hit.snippets[0].text).toContain("why does MNX-777 stall?"); // the line before, as context
      expect(hit.next).toBe("add a dead-letter topic for oversized uploads");

      const all = await tool(DEV_MCP_TOKEN, "search_conversations", { keywords: ["MNX-777", "nonexistent-zzz"], match: "all" });
      expect(all.json.count).toBe(0);
      // LIKE wildcards are matched literally.
      const wild = await tool(DEV_MCP_TOKEN, "search_conversations", { keywords: ["%"] });
      expect(wild.json.sessions.map((s: { session_id: string }) => s.session_id)).not.toContain("sess-filler-0");
      const rx = await tool(DEV_MCP_TOKEN, "search_conversations", { keywords: ["MNX-7{3}"], regex: true });
      expect(rx.json.sessions.map((s: { session_id: string }) => s.session_id)).toContain("sess-pelican-old");
      const bad = await tool(DEV_MCP_TOKEN, "search_conversations", { keywords: ["(unclosed"], regex: true });
      expect(bad.isError).toBe(true);

      // Private sessions stay with their owner.
      const contractor = await tool(contractorToken, "search_conversations", { keywords: ["MNX-777"] });
      const ids = contractor.json.sessions.map((s: { session_id: string }) => s.session_id);
      expect(ids).toContain("sess-pelican-old");
      expect(ids).not.toContain("sess-private-walrus");
    });

    it("initialize instructions carry a live summary", async () => {
      const res = await rpc(DEV_MCP_TOKEN, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "inspector", version: "1.0.0" },
      });
      expect(res.result?.capabilities?.resources).toBeTruthy();
      expect(res.result?.capabilities?.prompts).toBeTruthy();
      expect(res.result?.instructions).toContain("start_session");
      expect(res.result?.instructions).toMatch(/This workspace holds \d+ skills, \d+ docs/);
      expect(res.result?.instructions).toContain("memonix://catalog");
    });

    it("lists and reads resources, scoped to the caller and without tool secrets", async () => {
      const listed = await rpc(DEV_MCP_TOKEN, "resources/list");
      const uris = (listed.result?.resources ?? []).map((r: { uri: string }) => r.uri);
      expect(uris).toContain("memonix://catalog");
      expect(uris).toContain("memonix://skills/pelican-release");
      expect(uris).toContain("memonix://skills/secret-walrus-notes");
      expect(uris).toContain(`memonix://docs/${docId}`);
      expect(uris).toContain(`memonix://tools/${toolId}`);

      const templates = await rpc(DEV_MCP_TOKEN, "resources/templates/list");
      expect(templates.result?.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toEqual([
        "memonix://skills/{slug}",
        "memonix://docs/{id}",
        "memonix://tools/{id}",
      ]);

      const catalog = await rpc(DEV_MCP_TOKEN, "resources/read", { uri: "memonix://catalog" });
      expect(JSON.parse(catalog.result?.contents[0].text).skills.map((s: { slug: string }) => s.slug)).toContain("pelican-release");
      const skill = await rpc(DEV_MCP_TOKEN, "resources/read", { uri: "memonix://skills/pelican-release" });
      expect(skill.result?.contents[0].text).toContain("1. Tag the build.\n2. Watch the canary.");
      const doc = await rpc(DEV_MCP_TOKEN, "resources/read", { uri: `memonix://docs/${docId}` });
      expect(doc.result?.contents[0].text).toContain("albatross queue");
      const toolRes = await rpc(DEV_MCP_TOKEN, "resources/read", { uri: `memonix://tools/${toolId}` });
      const toolBody = JSON.parse(toolRes.result?.contents[0].text);
      expect(toolBody).toMatchObject({ name: "Pelican Tracker", header_names: ["X-Api-Key"] });
      expect(toolRes.result?.contents[0].text).not.toContain("pelican-header-secret-value");

      const missing = await rpc(DEV_MCP_TOKEN, "resources/read", { uri: "memonix://skills/nope-not-here" });
      expect(missing.error?.code).toBe(-32002);

      // Another member: shared items yes, the demo user's private skill no.
      const other = await rpc(contractorToken, "resources/list");
      const otherUris = (other.result?.resources ?? []).map((r: { uri: string }) => r.uri);
      expect(otherUris).toContain("memonix://skills/pelican-release");
      expect(otherUris).not.toContain("memonix://skills/secret-walrus-notes");
      const denied = await rpc(contractorToken, "resources/read", { uri: "memonix://skills/secret-walrus-notes" });
      expect(denied.error?.code).toBe(-32002);
    });

    it("exposes one prompt per skill, scoped to the caller", async () => {
      const listed = await rpc(DEV_MCP_TOKEN, "prompts/list");
      const names = (listed.result?.prompts ?? []).map((pr: { name: string }) => pr.name);
      expect(names).toContain("pelican-release");
      expect(names).toContain("secret-walrus-notes");
      expect(new Set(names).size).toBe(names.length);

      const got = await rpc(DEV_MCP_TOKEN, "prompts/get", { name: "pelican-release", arguments: { task: "release 2.4" } });
      const text = got.result?.messages[0].content.text as string;
      expect(text).toContain("Task: release 2.4");
      expect(text).toContain("1. Tag the build.\n2. Watch the canary.");

      const other = await rpc(contractorToken, "prompts/list");
      const otherNames = (other.result?.prompts ?? []).map((pr: { name: string }) => pr.name);
      expect(otherNames).toContain("pelican-release");
      expect(otherNames).not.toContain("secret-walrus-notes");
      const denied = await rpc(contractorToken, "prompts/get", { name: "secret-walrus-notes" });
      expect(denied.error).toBeTruthy();
    });
  });
});
