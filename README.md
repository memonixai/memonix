# Memonix: shared memory for every AI coding agent

Memonix is one [MCP](https://modelcontextprotocol.io) server that gives every coding agent (Claude Code,
Cursor, Codex, Gemini CLI, Windsurf, Antigravity, or anything that speaks Streamable HTTP MCP) your
team's context:

- **Docs as context (RAG over MCP).** Upload runbooks, specs and ADRs. Heading-aware chunking and hybrid
  search (Postgres full-text + `pgvector`, merged with reciprocal rank fusion). `search_docs` returns the
  section and its source, so agents cite instead of guess.
- **Skills, verbatim.** Versioned `SKILL.md` runbooks returned exactly as written, never summarised.
- **Memories and sessions.** Decisions, gotchas and facts, plus searchable session transcripts, scoped
  `private`, `project`, `group` or `workspace` and shared with your team.

## Privacy by design

- No LLM processes your data, and nothing is used to train models.
- Secrets (API keys, tokens, private keys, database passwords, JWTs…) are redacted on **every write**,
  before storage and before embedding.
- Your `private` scope is visible only to you, not to workspace admins.
- With `EMBEDDING_PROVIDER=local` (the default here), nothing leaves your network. Set
  `EMBEDDING_PROVIDER=openai` and `OPENAI_API_KEY` for better semantic search on documents; then
  redacted document chunks and document search queries are sent to OpenAI's embeddings API.

## Run it

```bash
# Local development (embedded PGlite, no Docker needed)
npm install
npm run dev
# Web UI: http://localhost:5173   MCP: http://localhost:8787/mcp

# Self-host with Docker Compose (Postgres 17 + pgvector)
export ENCRYPTION_KEY=$(openssl rand -hex 32) SESSION_SECRET=$(openssl rand -hex 32)
docker compose up -d --build
```

Connect a harness:

```json
{
  "mcpServers": {
    "memonix": {
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer <token from Settings → Tokens>" }
    }
  }
}
```

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the schema, scoping model and MCP tools.

Checks before a pull request:

```bash
npm run typecheck && npm test && npm run build
```

## Community edition and extension points

This repository is the whole self-hostable product: MCP server and tools, memory, skills, docs/RAG,
sessions, tools registry, projects, groups and workspaces, the dashboard, and the harness integrations.
It runs with **no plan limits, no billing and no product analytics**, and nothing leaves your server
unless you turn on OpenAI embeddings.

The hosted service at memonix.dev adds billing, plan limits and its marketing site through small
extension points: `apps/server/src/edition.ts` (plan checks, usage metering, extra routes, startup
jobs) and `apps/web/src/edition.ts` (billing and marketing pages). Both fall back to the community
defaults when no plugin is registered, which is always the case in this repository.

## Hosted version

Don't want to run it? [memonix.dev](https://memonix.dev) has a free tier.

## License

Apache-2.0 for the core; the workspace-admin (`ee`) files are under a commercial licence.
See [LICENSING.md](./LICENSING.md).
