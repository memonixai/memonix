import type { DbClient } from "./client.js";
import { getDb } from "./client.js";
import { runMigrations } from "./schema.js";
import { hashApiToken, hashPassword, loadPrincipalByUserId } from "../lib/auth.js";
import { logConversation, saveMemory } from "../services/memory.js";
import { ingestDocument } from "../services/rag.js";
import { upsertSkill } from "../services/skills.js";
import { createTool } from "../services/tools.js";

export const DEV_DEMO_EMAIL = "demo@mymem.dev";
export const DEV_DEMO_PASSWORD = "mymem-dev";
export const DEV_MCP_TOKEN = "mymem_dev_token_local_0000000000000001";

export async function ensureSeedData(db: DbClient): Promise<void> {
  const orgCheck = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM organizations`);
  if (Number(orgCheck.rows[0]?.count ?? 0) > 0) {
    return;
  }

  const orgId = "org_engram";
  const teamId = "team_platform";
  const projCoreId = "prj_mymem_core";
  const projBillingId = "prj_billing_api";
  const adminId = "usr_demo_admin";
  const teammateId = "usr_sara_eng";
  const workspaceId = "ws_org_engram";

  await db.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3)`, [
    orgId,
    "memonix",
    "Memonix AI",
  ]);

  await db.query(`INSERT INTO teams (id, org_id, slug, name) VALUES ($1, $2, $3, $4)`, [
    teamId,
    orgId,
    "platform",
    "Platform Engineering",
  ]);

  await db.query(
    `INSERT INTO projects (id, org_id, team_id, slug, name, repo_url, description) VALUES
     ($1, $2, $3, 'mymem-core', 'Memonix Core', 'https://github.com/memonix-ai/memonix', 'Unified MCP gateway, hybrid search, and team skills hub'),
     ($4, $2, $3, 'billing-api', 'Billing API', 'https://github.com/memonix-ai/billing-api', 'Stripe webhook ingestion, usage metering, and seat billing')`,
    [projCoreId, orgId, teamId, projBillingId],
  );

  await db.query(
    `INSERT INTO users (id, org_id, email, name, role, password_hash) VALUES
     ($1, $2, $3, 'Alex Rivera', 'admin', $4),
     ($5, $2, 'sara@mymem.dev', 'Sara Chen', 'member', $6)`,
    [
      adminId,
      orgId,
      DEV_DEMO_EMAIL,
      hashPassword(DEV_DEMO_PASSWORD),
      teammateId,
      hashPassword(DEV_DEMO_PASSWORD),
    ],
  );

  await db.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES
     ($1, $2, 'admin'),
     ($1, $3, 'member')`,
    [teamId, adminId, teammateId],
  );

  await db.query(`UPDATE teams SET created_by = $1 WHERE id = $2`, [adminId, teamId]);

  await db.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES
     ($1, $3, 'admin'),
     ($1, $4, 'member'),
     ($2, $3, 'admin')`,
    [projCoreId, projBillingId, adminId, teammateId],
  );

  await db.query(
    `INSERT INTO workspaces (id, org_id, slug, name, description, created_by)
     VALUES ($1, $2, 'general', 'Memonix AI', 'Default company workspace', $3)
     ON CONFLICT DO NOTHING`,
    [workspaceId, orgId, adminId],
  );

  await db.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
     ($1, $2, 'owner'),
     ($1, $3, 'member')
     ON CONFLICT DO NOTHING`,
    [workspaceId, adminId, teammateId],
  );

  await db.query(
    `INSERT INTO subscriptions (id, subject_type, subject_id, plan, status, source, seats)
     VALUES ('sub_seed_workspace', 'workspace', $1, 'workspace', 'active', 'manual', 25)
     ON CONFLICT (id) DO NOTHING`,
    [workspaceId],
  );

  await db.query(
    `INSERT INTO api_tokens (id, user_id, org_id, team_id, project_id, workspace_id, name, token_hash, token_prefix)
     VALUES ('tok_dev_local', $1, $2, $3, $4, $5, 'Local Dev Harness Token', $6, $7)`,
    [adminId, orgId, teamId, projCoreId, workspaceId, hashApiToken(DEV_MCP_TOKEN), DEV_MCP_TOKEN.slice(0, 14)],
  );

  const principal = await loadPrincipalByUserId(db, adminId);
  if (!principal) return;

  // 1. Seed Verbatim Skills
  await upsertSkill(db, principal, {
    name: "postgres-safe-migrations",
    description: "Zero-downtime PostgreSQL migration checklist for production schema changes.",
    scope: "team",
    harnessTags: ["claude-code", "cursor", "codex", "antigravity", "gemini-cli"],
    tags: ["postgres", "migrations", "production"],
    content: `# Zero-Downtime PostgreSQL Migrations

## Mandatory Rules (Verbatim)
1. **Never** run \`ADD COLUMN ... NOT NULL\` without a volatile-free \`DEFAULT\`.
2. **Always** create indexes with \`CREATE INDEX CONCURRENTLY IF NOT EXISTS\`.
3. **Never** rename or drop a column in the same deploy that stops reading it — use expand-and-contract across two releases.
4. Set \`lock_timeout = '2s'\` and \`statement_timeout = '30s'\` at the top of every migration script.

## Verification
\`\`\`bash
npm run db:migrate -- --dry-run
\`\`\`
`,
  });

  await upsertSkill(db, principal, {
    name: "pr-review-security-gate",
    description: "Pre-merge security and multi-tenant isolation checklist for all backend PRs.",
    scope: "org",
    harnessTags: ["claude-code", "codex", "antigravity"],
    tags: ["security", "multi-tenant", "code-review"],
    content: `# PR Security & Multi-Tenant Gate

- Verify every SQL query scopes by \`org_id\` derived from the authenticated principal (never from request body or LLM tool args).
- Confirm shared scopes (\`project\`, \`team\`, \`org\`) pass through \`redactSecrets()\` before persistence.
- Ensure no API keys, JWTs, or DB credentials appear in logs or fixtures.
`,
  });

  await upsertSkill(db, principal, {
    name: "company-commit-conventions",
    description: "Company-wide commit message and branch naming conventions for every repository.",
    scope: "workspace",
    harnessTags: ["claude-code", "cursor", "codex", "antigravity", "gemini-cli"],
    tags: ["git", "conventions"],
    content: `# Commit & Branch Conventions

1. Use Conventional Commits: \`feat:\`, \`fix:\`, \`chore:\`, \`docs:\`, \`refactor:\`.
2. Branch names: \`<type>/<ticket>-<short-slug>\` (e.g. \`fix/ENG-142-webhook-retry\`).
3. Never force-push to \`main\`; open a PR and request at least one review.
`,
  });

  await upsertSkill(db, principal, {
    name: "mcp-tool-design",
    description: "Guidelines for keeping MCP tool surfaces lean, deterministic, and token-efficient.",
    scope: "project",
    project: "mymem-core",
    harnessTags: ["claude-code", "cursor", "gemini-cli", "antigravity"],
    tags: ["mcp", "architecture"],
    content: `# MCP Tool Surface Design

1. Keep total tool count under 10 per gateway to avoid diluting model tool selection.
2. Separate discovery (\`search_skills\`) from verbatim retrieval (\`get_skill\`) so idle context stays tiny.
3. Return structured JSON with explicit citations and never mutate verbatim procedural instructions.
`,
  });

  // 2. Seed RAG Documents
  await ingestDocument(db, principal, {
    title: "Memonix Architecture & Storage Specification",
    sourceUri: "docs/ARCHITECTURE.md",
    project: "mymem-core",
    tier: "core",
    scope: "project",
    content: `# Memonix Architecture Specification

## Three Distinct Memory Stores
Memonix separates procedural memory (Skills), semantic memory (RAG Docs), and episodic memory (Sessions & Distilled Memories) behind a single Streamable HTTP MCP endpoint.

## Hybrid Retrieval Pipeline
RAG queries combine PostgreSQL full-text search (ts_rank_cd) with pgvector cosine similarity using Reciprocal Rank Fusion (RRF, k=60) and a lightweight title/heading rerank boost.

## Cost & Scalability
Running Hono + PostgreSQL (pgvector) keeps unit economics under $1–$3 per user per month. Local dev uses zero-config embedded PGlite, while production connects to Neon, Supabase, or self-hosted Postgres via Docker Compose.
`,
  });

  await ingestDocument(db, principal, {
    title: "Stripe Webhook Idempotency Spec",
    sourceUri: "specs/billing-webhooks.md",
    project: "billing-api",
    tier: "spec",
    scope: "project",
    content: `# Stripe Webhook Idempotency Spec

## Replay Protection
Store every processed \`stripe_event_id\` in \`webhook_events\` with a unique constraint before applying seat or plan changes.

## Retry Behavior
Return HTTP 200 immediately for duplicate event IDs. Return HTTP 500 only for transient database errors so Stripe retries with exponential backoff.
`,
  });

  // 3. Seed Memories across Private, Project, and Team scopes
  await saveMemory(db, principal, {
    scope: "project",
    project: "mymem-core",
    kind: "decision",
    tags: ["architecture", "mcp", "postgres"],
    content:
      "We chose a single PostgreSQL database with pgvector + tsvector FTS instead of separate vector + graph stores so self-hosting is a one-command Docker Compose.",
  });

  await saveMemory(db, principal, {
    scope: "team",
    kind: "gotcha",
    tags: ["pglite", "pgvector", "dev"],
    content:
      "Gotcha: When using PGlite locally, pass `{ extensions: { vector } }` to the PGlite constructor before running `CREATE EXTENSION IF NOT EXISTS vector`.",
  });

  await saveMemory(db, principal, {
    scope: "private",
    kind: "preference",
    tags: ["workflow", "testing"],
    content:
      "Personal preference: Always run typecheck and vitest before pushing to main, and keep PR descriptions concise with verification commands.",
  });

  // 4. Seed Sessions
  await logConversation(db, principal, {
    sessionId: "sess_antigravity_001",
    harness: "antigravity",
    project: "mymem-core",
    scope: "team",
    title: "Designed unified MCP gateway & 3-store schema",
    summary:
      "Decided to use WebStandardStreamableHTTPServerTransport with Hono and Postgres/PGlite so the MVP runs at $0 locally and scales cleanly to Neon or Hetzner.",
    transcript: [
      "User: Let's pick a low-cost, scalable stack for Memonix.",
      "Assistant: Recommended TypeScript monorepo (Hono + React/Vite + Postgres/pgvector) with PGlite fallback for zero-Docker local dev.",
      "Decision: Keep MCP tool surface to 9 focused tools covering Skills, RAG, and Episodic Memory.",
      "Gotcha: Always redact secrets before persisting conversations or memories, in every scope.",
    ].join("\n"),
  });

  await logConversation(db, principal, {
    sessionId: "sess_claude_002",
    harness: "claude-code",
    project: "billing-api",
    scope: "private",
    title: "Debugged duplicate Stripe invoice.paid webhook",
    summary:
      "Tracked down race condition when two webhook deliveries arrived within 40ms; fixed by moving unique insert ahead of seat update transaction.",
    transcript: [
      "User: Why did org_42 get billed twice on upgrade?",
      "Assistant: Checked webhook_events table — the check-then-insert wasn't atomic. Switching to INSERT ... ON CONFLICT DO NOTHING resolves it.",
    ].join("\n"),
  });

  // 5. Seed Tools (MCP Servers & Integrations)
  await createTool(db, principal, {
    name: "GitHub MCP",
    description: "Official GitHub MCP server for pull requests, issues, and repository search.",
    scope: "team",
    kind: "mcp_server",
    transport: "http",
    endpoint: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: "Bearer ${GITHUB_TOKEN}" },
    tags: ["github", "prs", "code-review"],
  });

  await createTool(db, principal, {
    name: "Postgres Read-Only MCP",
    description: "Local stdio MCP server for inspecting Memonix Core database schemas and query plans.",
    scope: "project",
    project: "mymem-core",
    kind: "mcp_server",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-postgres", "${DATABASE_URL}"],
    env: { DATABASE_URL: "${DATABASE_URL}" },
    tags: ["postgres", "database"],
  });

  await createTool(db, principal, {
    name: "Linear Issue Sync",
    description: "Future integration for syncing project tasks, issue context, and status updates.",
    scope: "private",
    kind: "integration",
    transport: "webhook",
    endpoint: "https://api.linear.app/graphql",
    headers: { Authorization: "${LINEAR_API_KEY}" },
    tags: ["linear", "issues"],
  });

  // 6. Seed baseline telemetry so the Admin Dashboard is immediately populated in local dev
  const now = Date.now();
  const hourMs = 3600 * 1000;
  const seedLogs: Array<[string, string, string, number, number, string | null, string | null, string | null, string | null, boolean, string | null, number]> = [
    ["POST", "/mcp", "mcp", 200, 18.4, adminId, "tools/call", "search_skills", "ClaudeCode/1.0", false, null, 2],
    ["POST", "/mcp", "mcp", 200, 12.1, adminId, "tools/call", "get_skill", "ClaudeCode/1.0", false, null, 2],
    ["POST", "/mcp", "mcp", 200, 41.7, adminId, "tools/call", "search_docs", "Cursor/0.49", false, null, 5],
    ["POST", "/mcp", "mcp", 200, 29.3, teammateId, "tools/call", "search_memory", "Antigravity/2.0", false, null, 8],
    ["POST", "/mcp", "mcp", 200, 34.0, adminId, "tools/call", "save_memory", "Antigravity/2.0", false, null, 14],
    ["POST", "/mcp", "mcp", 200, 22.8, teammateId, "tools/call", "search_skills", "GeminiCLI/1.2", false, null, 20],
    ["POST", "/mcp", "mcp", 200, 52.5, adminId, "tools/call", "ingest_document", "ClaudeCode/1.0", false, null, 28],
    ["POST", "/mcp", "mcp", 200, 19.6, adminId, "tools/call", "log_conversation", "Codex/0.9", false, null, 36],
    ["POST", "/mcp", "mcp", 401, 3.2, null, "tools/list", null, "curl/8.7.1", false, null, 42],
    ["GET", "/api/me", "api", 200, 9.4, adminId, null, null, "Mozilla/5.0", false, null, 1],
    ["GET", "/api/skills", "api", 200, 14.2, adminId, null, null, "Mozilla/5.0", false, null, 3],
    ["GET", "/api/memories", "api", 200, 24.8, teammateId, null, null, "Mozilla/5.0", false, null, 9],
    ["POST", "/api/docs/search", "api", 200, 38.1, adminId, null, null, "Mozilla/5.0", false, null, 18],
    ["GET", "/api/conversations", "api", 200, 16.0, teammateId, null, null, "Mozilla/5.0", false, null, 30],
    ["GET", "/api/skills/:slug", "api", 404, 6.5, adminId, null, null, "Mozilla/5.0", false, null, 50],
    ["GET", "/llms.txt", "public", 200, 2.1, null, null, null, "GPTBot/1.2 (+https://openai.com/gptbot)", true, "GPTBot", 4],
    ["GET", "/llms-full.txt", "public", 200, 3.4, null, null, null, "ClaudeBot/1.0 (+https://anthropic.com)", true, "ClaudeBot", 7],
    ["GET", "/", "public", 200, 5.8, null, null, null, "Googlebot/2.1 (+http://www.google.com/bot.html)", true, "Googlebot", 11],
    ["GET", "/sitemap.xml", "public", 200, 1.9, null, null, null, "Google-Extended", true, "Google-Extended", 16],
    ["GET", "/llms.txt", "public", 200, 2.3, null, null, null, "PerplexityBot/1.0", true, "PerplexityBot", 25],
    ["POST", "/mcp", "mcp", 200, 27.9, adminId, "tools/call", "search_docs", "ClaudeCode/1.0", false, null, 72],
    ["POST", "/mcp", "mcp", 200, 15.2, teammateId, "tools/call", "get_skill", "Cursor/0.49", false, null, 96],
    ["GET", "/api/memories", "api", 200, 19.8, adminId, null, null, "Mozilla/5.0", false, null, 120],
  ];

  for (let i = 0; i < seedLogs.length; i++) {
    const [method, path, group, status, dur, uid, mcpMethod, mcpTool, ua, isBot, botName, hoursAgo] = seedLogs[i];
    const ts = new Date(now - hoursAgo * hourMs).toISOString();
    await db.query(
      `INSERT INTO request_logs (
        id, method, path, route_group, status_code, duration_ms,
        user_id, org_id, mcp_method, mcp_tool, user_agent, is_bot, bot_name, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [`req_seed_${i + 1}`, method, path, group, status, dur, uid, uid ? orgId : null, mcpMethod, mcpTool, ua, isBot, botName, ts],
    );
  }

  const seedEvents: Array<[string, string, number]> = [
    ["landing_view", "/", 1],
    ["landing_view", "/", 3],
    ["landing_view", "/", 6],
    ["landing_view", "/", 12],
    ["landing_view", "/", 20],
    ["landing_view", "/", 34],
    ["landing_view", "/", 48],
    ["landing_view", "/", 60],
    ["cta_get_started", "/", 2],
    ["cta_self_host", "/", 10],
    ["cta_get_started", "/", 24],
    ["cta_self_host", "/", 40],
  ];
  for (let i = 0; i < seedEvents.length; i++) {
    const [eventType, path, hoursAgo] = seedEvents[i];
    const ts = new Date(now - hoursAgo * hourMs).toISOString();
    await db.query(
      `INSERT INTO page_events (id, event_type, path, created_at) VALUES ($1, $2, $3, $4)`,
      [`evt_seed_${i + 1}`, eventType, path, ts],
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = await getDb();
  await runMigrations(db);
  await ensureSeedData(db);
  console.log("Seeded Memonix database.");
  console.log(`  Demo login: ${DEV_DEMO_EMAIL} / ${DEV_DEMO_PASSWORD}`);
  console.log(`  Dev MCP Bearer token: ${DEV_MCP_TOKEN}`);
  await db.close();
}
