# Memonix — Architecture, Schema & MCP Contracts

## Overview

**Memonix** is a harness-agnostic Team Memory & Skills Hub accessed by AI coding agents (Claude Code, Cursor, Codex, Gemini CLI, Antigravity, etc.) via a single **Streamable HTTP MCP** endpoint (`/mcp`), paired with a lightweight Web UI for humans to browse and manage context across **Project**, **Team**, **Personal**, **Harness Skills**, **Sessions**, and **RAG**.

## Why Three Distinct Memory Stores

| Store | Type | Storage & Retrieval | Guarantee |
| :--- | :--- | :--- | :--- |
| **Skills** | Procedural Memory | Postgres table + version history + FTS | **Verbatim retrieval** — never summarized or mangled |
| **RAG Docs** | Semantic Memory | Chunked docs + Postgres `tsvector` FTS + `pgvector` RRF hybrid search | Citations (`source_uri`, `heading`, `chunk_index`) + metadata filters (`project`, `tier`) |
| **Sessions & Memories** | Episodic Memory | Raw session transcripts (`conversations`) + distilled `memories` (facts/decisions/gotchas) | Private by default, secret/PII redaction before sharing |

## Multi-Tenant Auth & Scoping Model

- **Principal Resolution**: Every `/mcp` request carries `Authorization: Bearer mnx_<token>` (legacy `mymem_<token>` still accepted) (or OAuth 2.1 JWT in production). The server hashes the token with SHA-256 and resolves `{ userId, orgId, teamIds, defaultTeamId, defaultProjectId, role }`. The LLM can **never** spoof `user_id` or `org_id`.
- **Scopes**: `private` | `project` | `team` | `org`.
- **Read Merging (`scope="all"`)**: Returns rows where `org_id = principal.orgId` AND:
  - `scope = 'private' AND owner_id = principal.userId`, OR
  - `scope = 'project' AND (project_id = requestedProject OR team_id IN principal.teamIds)`, OR
  - `scope = 'team' AND team_id IN principal.teamIds`, OR
  - `scope = 'org'`.
- **Redaction**: Any `memory` or `conversation` written to a shared scope (`project`, `team`, `org`) automatically passes through the secret/PII redaction pipeline (API keys, Bearer tokens, AWS keys, PEM private keys, connection strings).

## Database Schema (PostgreSQL + pgvector)

- `organizations`, `teams`, `projects`, `users`, `team_members`, `api_tokens`
- `skills`, `skill_versions`
- `documents`, `document_chunks` (with `embedding vector(384)` + `tsvector` FTS)
- `conversations` (raw harness session transcripts + summaries)
- `memories` (distilled facts, decisions, gotchas, preferences with `embedding vector(384)` + `tsvector` FTS)

> **Zero-cost local dev & scalable prod**: Uses `pg` + PostgreSQL (`pgvector`) in production (Neon, Supabase, Cloud Run, Fly.io, or self-hosted Docker Compose), and seamlessly falls back to embedded **PGlite** (`@electric-sql/pglite` with `vector` extension) when `DATABASE_URL` is not set.

## Core MCP Tool Surface (`/mcp` — Streamable HTTP)

| Tool | Category | Purpose |
| :--- | :--- | :--- |
| `list_projects` | Projects | List your projects (slug, name, repo URL) with skill/doc/memory counts |
| `create_project` | Projects | Create a project without a repo (viewer read-only, plan project cap, 409-style error on a taken slug or repo URL) |
| `search_skills` | Skills | Search skills by query/harness; returns names, descriptions, tags, versions |
| `get_skill` | Skills | Fetch exact verbatim `SKILL.md` / runbook content by name/slug |
| `upsert_skill` | Skills | Create or update a skill (automatically records a new row in `skill_versions`); optional `files` attach scripts/templates |
| `move_skill` | Skills | Move a skill between private / team / project / workspace scope (same checks as `PATCH /api/skills/:id/scope`; no content resend, no version bump) |
| `add_skill_file` / `delete_skill_file` | Skills | Attach (or replace by path) / remove a skill file; `get_skill` returns attached files |
| `search_tools` | Tools | Find the team's tool integrations (MCP servers, HTTP integrations, scripts) by query/kind/scope; header and env names only |
| `get_tool` | Tools | One tool by name/slug/ID with install config per harness (mcpServers JSON, `claude mcp add`, Codex TOML, VS Code) and the script for script tools; header/env values show as `********` and snippets read `${VAR}` from the local environment |
| `upsert_tool` / `delete_tool` | Tools | Create/update (by `id`, or same name + scope) / delete a tool with the same redaction, encryption and permissions as `POST`/`PATCH`/`DELETE /api/tools`; a `********` value keeps the stored secret |
| `search_docs` | RAG | Hybrid FTS + vector RRF search over ingested docs with citations |
| `ingest_document` | RAG | Chunk, embed, and index a markdown/text document, or fetch `url` server-side (SSRF-guarded: public http/https on 80/443 only, every resolved address checked, connects to the checked IP, redirects re-checked, size/time caps) and extract it like an upload |
| `upload_url` | RAG / Skills | One-time `mnxu_` token (SHA-256 stored in `upload_tokens`, 15 min default, one POST) for `/api/docs/upload` or `/api/skills/upload`, plus a curl command, so large files skip the model |
| `search_memory` | Memory | Hybrid search across distilled facts, decisions, gotchas, and preferences |
| `save_memory` | Memory | Persist a distilled fact/decision/gotcha with automatic secret redaction |
| `list_memories` | Memory | Page through memories (or the soft-deleted trash) with ids |
| `update_memory` | Memory | Edit a memory's content/kind/scope/tags by id (owner, workspace admin for workspace scope, or org admin) |
| `delete_memory` | Memory | Soft-delete a memory by id (restorable) |
| `restore_memory` | Memory | Restore a soft-deleted memory |
| `log_conversation` | Sessions | Log a harness session transcript + summary (private by default) |
| `get_conversation` | Sessions | Retrieve a full session transcript by `session_id` |
