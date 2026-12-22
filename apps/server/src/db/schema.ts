import type { DbClient } from "./client.js";
import { edition } from "../edition.js";

export const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(org_id, slug)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  repo_url TEXT,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(org_id, slug)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (team_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['mcp:read', 'mcp:write'],
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Procedural Memory: Skills (exact verbatim instructions + version history)
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'team' CHECK (scope IN ('private', 'project', 'team', 'org')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL,
  content TEXT NOT NULL,
  harness_tags TEXT[] NOT NULL DEFAULT ARRAY['claude-code', 'cursor', 'codex', 'gemini-cli', 'antigravity'],
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  version INTEGER NOT NULL DEFAULT 1,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'C')
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(org_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_skills_org_scope ON skills(org_id, scope);
CREATE INDEX IF NOT EXISTS idx_skills_fts ON skills USING GIN(search_vector);

CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  changelog TEXT,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(skill_id, version)
);

CREATE TABLE IF NOT EXISTS skill_files (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(skill_id, path)
);

CREATE INDEX IF NOT EXISTS idx_skill_files_skill ON skill_files(skill_id);

-- 2. Semantic Memory: RAG Documents & Chunks (FTS + pgvector hybrid search)
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('private', 'project', 'team', 'org')),
  title TEXT NOT NULL,
  source_uri TEXT,
  tier TEXT NOT NULL DEFAULT 'reference' CHECK (tier IN ('core', 'spec', 'code', 'runbook', 'reference')),
  mime_type TEXT NOT NULL DEFAULT 'text/markdown',
  content_hash TEXT NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_org_project ON documents(org_id, project_id, tier);

CREATE TABLE IF NOT EXISTS document_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('private', 'project', 'team', 'org')),
  chunk_index INTEGER NOT NULL,
  heading TEXT,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  embedding VECTOR(384),
  search_vector TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(heading, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'B')
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON document_chunks(document_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_doc_chunks_fts ON document_chunks USING GIN(search_vector);

-- 3. Episodic Memory: Sessions (raw searchable transcripts) & Distilled Memories
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'private' CHECK (scope IN ('private', 'project', 'team', 'org')),
  session_id TEXT NOT NULL,
  harness TEXT NOT NULL DEFAULT 'other',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  redacted BOOLEAN NOT NULL DEFAULT FALSE,
  distilled_at TIMESTAMPTZ,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(transcript, '')), 'C')
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(org_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_conversations_org_owner ON conversations(org_id, owner_id, scope);
CREATE INDEX IF NOT EXISTS idx_conversations_fts ON conversations USING GIN(search_vector);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'private' CHECK (scope IN ('private', 'project', 'team', 'org')),
  kind TEXT NOT NULL DEFAULT 'fact' CHECK (kind IN ('fact', 'decision', 'gotcha', 'preference')),
  harness TEXT,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  redacted BOOLEAN NOT NULL DEFAULT FALSE,
  embedding VECTOR(384),
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(content, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE memories ADD COLUMN IF NOT EXISTS harness TEXT;

CREATE INDEX IF NOT EXISTS idx_memories_org_scope ON memories(org_id, scope, project_id);
CREATE INDEX IF NOT EXISTS idx_memories_harness ON memories(org_id, harness);
CREATE INDEX IF NOT EXISTS idx_memories_fts ON memories USING GIN(search_vector);

-- 4. Tools & Integrations (MCP servers and future external tool integrations)
CREATE TABLE IF NOT EXISTS tools (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('private', 'project', 'team', 'org')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'mcp_server' CHECK (kind IN ('mcp_server', 'integration')),
  transport TEXT NOT NULL DEFAULT 'http' CHECK (transport IN ('http', 'sse', 'stdio', 'webhook', 'custom')),
  endpoint TEXT,
  command TEXT,
  args TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  headers JSONB NOT NULL DEFAULT '{}'::JSONB,
  env JSONB NOT NULL DEFAULT '{}'::JSONB,
  config JSONB NOT NULL DEFAULT '{}'::JSONB,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  redacted BOOLEAN NOT NULL DEFAULT FALSE,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(endpoint, '')), 'C')
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tools_org_scope ON tools(org_id, scope, project_id, team_id);
CREATE INDEX IF NOT EXISTS idx_tools_fts ON tools USING GIN(search_vector);

-- Backfill project_members for any existing projects that have no explicit members yet
INSERT INTO project_members (project_id, user_id, role)
SELECT p.id, u.id, 'admin'
FROM projects p
JOIN users u ON u.org_id = p.org_id AND u.role = 'admin'
WHERE NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id)
ON CONFLICT DO NOTHING;

-- 5. Admin Telemetry & Website Monitoring (API/MCP requests, AI crawlers, landing events)
CREATE TABLE IF NOT EXISTS request_logs (
  id TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  route_group TEXT NOT NULL DEFAULT 'api' CHECK (route_group IN ('mcp', 'api', 'public', 'health')),
  status_code INTEGER NOT NULL,
  duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  mcp_method TEXT,
  mcp_tool TEXT,
  user_agent TEXT,
  is_bot BOOLEAN NOT NULL DEFAULT FALSE,
  bot_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_request_logs_created ON request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_logs_group_created ON request_logs(route_group, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_logs_user ON request_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_logs_bot ON request_logs(is_bot, created_at DESC);

CREATE TABLE IF NOT EXISTS page_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '/',
  referrer TEXT,
  visitor_id TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_page_events_type_created ON page_events(event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS self_host_inquiries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT NOT NULL,
  team_size TEXT NOT NULL,
  deployment_target TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  notified_to TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'queued',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_self_host_inquiries_created ON self_host_inquiries(created_at DESC);

-- 6. Persistent Instance Administrators (platform-level admin access, separate from org roles)
CREATE TABLE IF NOT EXISTS instance_admins (
  email TEXT PRIMARY KEY,
  is_persistent BOOLEAN NOT NULL DEFAULT FALSE,
  added_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The persistent root admin (ROOT_ADMIN_EMAIL) is upserted at runtime, not here.

-- 7. Workspaces (Slack-style company spaces inside an organization)
-- A workspace groups members under workspace admins. Workspace-scoped content
-- (skills, memories, docs, tools) is managed by workspace admins only; members can
-- read it and toggle skills off for their own use, but never edit or remove it.
-- Sessions logged into a workspace are visible to its admins for oversight & stats.
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(org_id, slug)
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);

ALTER TABLE skills ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE memories ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE tools ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
-- Keys created for a joined workspace work on that workspace only (see lockPrincipalToWorkspace).
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS workspace_locked BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_skills_workspace ON skills(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memories_workspace ON memories(workspace_id);
CREATE INDEX IF NOT EXISTS idx_conversations_workspace ON conversations(workspace_id, updated_at DESC);

-- Widen scope CHECK constraints to include 'workspace'
ALTER TABLE skills DROP CONSTRAINT IF EXISTS skills_scope_check;
ALTER TABLE skills ADD CONSTRAINT skills_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_scope_check;
ALTER TABLE documents ADD CONSTRAINT documents_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));
ALTER TABLE document_chunks DROP CONSTRAINT IF EXISTS document_chunks_scope_check;
ALTER TABLE document_chunks ADD CONSTRAINT document_chunks_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_scope_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));
ALTER TABLE memories DROP CONSTRAINT IF EXISTS memories_scope_check;
ALTER TABLE memories ADD CONSTRAINT memories_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));
-- Soft delete (MNX-064): deleted memories leave search and limits but can be restored.
ALTER TABLE memories ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE memories ADD COLUMN IF NOT EXISTS deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_memories_deleted ON memories(org_id, deleted_at) WHERE deleted_at IS NOT NULL;
ALTER TABLE tools DROP CONSTRAINT IF EXISTS tools_scope_check;
ALTER TABLE tools ADD CONSTRAINT tools_scope_check CHECK (scope IN ('private', 'project', 'team', 'workspace', 'org'));

-- Per-user enable/disable of skills (members can switch off workspace skills for their
-- own harnesses without being able to modify or delete them).
CREATE TABLE IF NOT EXISTS user_skill_preferences (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, skill_id)
);

-- Backfill: every existing organization gets a default workspace containing all of its users
INSERT INTO workspaces (id, org_id, slug, name, description)
SELECT 'ws_' || o.id, o.id, 'general', o.name, 'Default company workspace'
FROM organizations o
WHERE NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.org_id = o.id)
ON CONFLICT DO NOTHING;

INSERT INTO workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, CASE WHEN u.role = 'admin' THEN 'admin' ELSE 'member' END
FROM workspaces w
JOIN users u ON u.org_id = w.org_id
WHERE w.id = 'ws_' || w.org_id
  AND NOT EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id)
ON CONFLICT DO NOTHING;

-- 8. Email-code login (MNX-063)
-- email_verified_at defaults to NOW() so existing rows and admin/seed/invite-created users
-- count as verified; public sign-up inserts NULL explicitly until the emailed code is entered.
-- session_version is embedded in web session tokens; bumping it signs out every session.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS auth_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'login')),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  request_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_codes_user_created ON auth_codes(user_id, created_at DESC);

-- 9. Workspace & group invitations (MNX-011)
CREATE TABLE IF NOT EXISTS workspace_invites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL DEFAULT 'workspace' CHECK (target_type IN ('workspace', 'team')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (target_type = 'workspace' AND workspace_id IS NOT NULL AND team_id IS NULL) OR
    (target_type = 'team' AND team_id IS NOT NULL AND workspace_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_workspace_invites_ws_status ON workspace_invites(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_team_status ON workspace_invites(team_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_email ON workspace_invites(lower(email), status);

-- 10. Owner and viewer workspace roles (MNX-013)
ALTER TABLE workspace_members DROP CONSTRAINT IF EXISTS workspace_members_role_check;
ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_role_check CHECK (role IN ('owner', 'admin', 'member', 'viewer'));

ALTER TABLE workspace_invites DROP CONSTRAINT IF EXISTS workspace_invites_role_check;
ALTER TABLE workspace_invites ADD CONSTRAINT workspace_invites_role_check CHECK (role IN ('owner', 'admin', 'member', 'viewer'));

-- Backfill: ensure every existing workspace with members has at least one owner.
-- Prefer the workspace creator (if a member), otherwise the earliest admin, otherwise earliest member.
UPDATE workspace_members wm
SET role = 'owner'
FROM (
  SELECT DISTINCT ON (w.id) w.id AS workspace_id, m.user_id
  FROM workspaces w
  JOIN workspace_members m ON m.workspace_id = w.id
  WHERE NOT EXISTS (
    SELECT 1 FROM workspace_members ow WHERE ow.workspace_id = w.id AND ow.role = 'owner'
  )
  ORDER BY w.id,
    (m.user_id = w.created_by) DESC,
    (m.role = 'admin') DESC,
    m.joined_at ASC,
    m.user_id ASC
) promoted
WHERE wm.workspace_id = promoted.workspace_id
  AND wm.user_id = promoted.user_id;

-- 11. Audit log (MNX-014)
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  ip TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_workspace_created ON audit_log(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_org_created ON audit_log(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_user_id);

-- 12. Workspace invite policy & approval queue (MNX-057)
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS allowed_domains TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS allowed_emails TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS who_can_invite TEXT NOT NULL DEFAULT 'admins_only';
ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS workspaces_who_can_invite_check;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_who_can_invite_check CHECK (who_can_invite IN ('admins_only', 'members'));
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS require_invite_approval BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS auto_join_verified_domains BOOLEAN NOT NULL DEFAULT FALSE;

-- Link groups (teams) to a workspace so workspace invite policy governs group invites inside the workspace.
ALTER TABLE teams ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_teams_workspace ON teams(workspace_id);

UPDATE teams t
SET workspace_id = (
  SELECT w.id FROM workspaces w WHERE w.org_id = t.org_id ORDER BY w.created_at ASC, w.id ASC LIMIT 1
)
WHERE t.workspace_id IS NULL;

-- Expand workspace_invites statuses and approval metadata
ALTER TABLE workspace_invites DROP CONSTRAINT IF EXISTS workspace_invites_status_check;
ALTER TABLE workspace_invites ADD CONSTRAINT workspace_invites_status_check
  CHECK (status IN ('pending', 'pending_approval', 'accepted', 'revoked', 'rejected', 'expired'));
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS rejected_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

-- Update legacy seed branding on existing databases to Memonix AI
UPDATE organizations
SET slug = 'memonix', name = 'Memonix AI'
WHERE (id = 'org_acme' AND name = 'Acme Engineering')
   OR (id = 'org_engram' AND name = 'Engram');

UPDATE workspaces
SET name = 'Memonix AI'
WHERE slug = 'general' AND name IN ('Acme Engineering', 'Engram');

-- 13. OAuth accounts & one-time exchange codes (MNX-016)
CREATE TABLE IF NOT EXISTS oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google')),
  provider_account_id TEXT NOT NULL,
  provider_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_account_id)
);

CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user ON oauth_accounts(user_id);

CREATE TABLE IF NOT EXISTS oauth_exchange_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oauth_exchange_codes_expires ON oauth_exchange_codes(expires_at);

-- 14. Subscriptions (MNX-017)
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'workspace')),
  subject_id TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'pro', 'workspace', 'selfhost_community', 'selfhost_business')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'canceled', 'expired')),
  source TEXT NOT NULL DEFAULT 'paddle' CHECK (source IN ('paddle', 'grant', 'trial', 'license', 'manual')),
  seats INTEGER NOT NULL DEFAULT 1 CHECK (seats >= 1),
  paddle_subscription_id TEXT UNIQUE,
  paddle_customer_id TEXT,
  paddle_price_id TEXT,
  coupon_id TEXT,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  trial_end TIMESTAMPTZ,
  canceled_at TIMESTAMPTZ,
  past_due_since TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_subject ON subscriptions(subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_subject_status ON subscriptions(subject_type, subject_id, status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_paddle_customer ON subscriptions(paddle_customer_id) WHERE paddle_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscriptions_coupon ON subscriptions(coupon_id) WHERE coupon_id IS NOT NULL;

-- 15. Usage ledger (MNX-018)
CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  token_id TEXT REFERENCES api_tokens(id) ON DELETE SET NULL,
  op TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'mcp' CHECK (category IN ('mcp', 'llm', 'embedding', 'script', 'other')),
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  est_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
  duration_ms DOUBLE PRECISION,
  status TEXT NOT NULL DEFAULT 'ok',
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_workspace_created ON usage_ledger(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_user_created ON usage_ledger(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_org_created ON usage_ledger(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_category_created ON usage_ledger(category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_token_created ON usage_ledger(token_id, created_at DESC) WHERE token_id IS NOT NULL;

-- 16. Plan limit enforcement support (MNX-019)
-- Track group (team) creator so group member limits follow the group creator's plan (§1).
ALTER TABLE teams ADD COLUMN IF NOT EXISTS created_by TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_teams_created_by ON teams(created_by);

UPDATE teams t
SET created_by = COALESCE(
  (
    SELECT tm.user_id
    FROM team_members tm
    WHERE tm.team_id = t.id
    ORDER BY (tm.role = 'admin') DESC, tm.user_id ASC
    LIMIT 1
  ),
  (
    SELECT w.created_by
    FROM workspaces w
    WHERE w.id = t.workspace_id
    LIMIT 1
  )
)
WHERE t.created_by IS NULL;

-- 17. Usage limit notification dedup log (MNX-020)
-- Ensures 80% and 100% limit emails fire at most once per (scope, resource, threshold, period).
CREATE TABLE IF NOT EXISTS usage_limit_notifications (
  id TEXT PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('user', 'workspace')),
  scope_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
  period TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  used BIGINT NOT NULL,
  limit_value BIGINT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scope_type, scope_id, resource, threshold, period)
);

CREATE INDEX IF NOT EXISTS idx_usage_limit_notifications_scope_period
  ON usage_limit_notifications(scope_type, scope_id, period);

-- 18. Paddle webhook event ledger (MNX-023)
-- One row per Paddle event_id: dedupes retries and keeps the raw payload so a
-- failed event can be inspected and reprocessed (also feeds the MNX-033 billing log).
CREATE TABLE IF NOT EXISTS paddle_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  occurred_at TIMESTAMPTZ,
  notification_id TEXT,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_paddle_webhook_events_type_occurred
  ON paddle_webhook_events(event_type, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_paddle_webhook_events_status
  ON paddle_webhook_events(status) WHERE status <> 'processed';

-- 19. User suspension for Founder CRM (MNX-030)
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- 20. Founder CRM sales pipeline & notes (MNX-031)
-- Tracks self-host inquiries, "Contact sales" leads, and manually entered leads
-- across stages (new -> contacted -> demo -> proposal -> won/lost).
CREATE TABLE IF NOT EXISTS crm_leads (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('self_host_inquiry', 'contact_sales', 'manual')),
  inquiry_id TEXT UNIQUE REFERENCES self_host_inquiries(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  team_size TEXT NOT NULL DEFAULT '',
  deployment_target TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'contacted', 'demo', 'proposal', 'won', 'lost')),
  value_cents INTEGER NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
  next_step_date TEXT,
  next_step_text TEXT NOT NULL DEFAULT '',
  owner_email TEXT,
  summary TEXT NOT NULL DEFAULT '',
  lost_reason TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_leads_stage_updated
  ON crm_leads(stage, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_leads_next_step
  ON crm_leads(next_step_date) WHERE next_step_date IS NOT NULL;

INSERT INTO crm_leads (
  id, source, inquiry_id, name, email, company, team_size, deployment_target,
  stage, value_cents, summary, created_by, created_at, updated_at
)
SELECT
  'lead_' || i.id,
  'self_host_inquiry',
  i.id,
  i.name,
  i.email,
  i.company,
  i.team_size,
  i.deployment_target,
  'new',
  0,
  i.notes,
  'system',
  i.created_at,
  i.created_at
FROM self_host_inquiries i
WHERE NOT EXISTS (
  SELECT 1 FROM crm_leads l WHERE l.inquiry_id = i.id
)
ON CONFLICT (inquiry_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS crm_notes (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('user', 'workspace', 'lead')),
  entity_id TEXT NOT NULL,
  author_email TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_notes_entity
  ON crm_notes(entity_type, entity_id, created_at DESC);

-- 21. Support tickets & message threads (MNX-032)
-- Fed by the in-app Help form, inbound support@ email webhook, or admin entry.
CREATE SEQUENCE IF NOT EXISTS support_ticket_number_seq START WITH 1001;

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  ticket_number TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'in_app' CHECK (source IN ('in_app', 'email', 'admin')),
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  requester_name TEXT NOT NULL DEFAULT '',
  requester_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'bug', 'billing', 'account', 'feature', 'security')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'closed')),
  assigned_to TEXT,
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_reply_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_updated
  ON support_tickets(status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user
  ON support_tickets(user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_support_tickets_requester_email
  ON support_tickets(LOWER(requester_email), created_at DESC);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound', 'internal')),
  sender_name TEXT NOT NULL DEFAULT '',
  sender_email TEXT NOT NULL,
  body TEXT NOT NULL,
  email_delivery_status TEXT,
  email_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket
  ON support_ticket_messages(ticket_id, created_at ASC);

-- 22. Founder CRM live activity & countries
-- Country comes from Cloudflare's CF-IPCountry header (ISO alpha-2); NULL when unknown.
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE page_events ADD COLUMN IF NOT EXISTS country TEXT;
CREATE INDEX IF NOT EXISTS idx_page_events_created ON page_events(created_at DESC);

-- 23. Coupons: grant codes (100% off) and percentage discount codes (1-99% off via Paddle) (MNX-068, plan §4b).
-- 100% off writes a subscriptions row (source = 'grant', coupon_id, period_end), so plan
-- limits need no special case. <100% off syncs a Paddle percentage discount for checkout.
CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('pro', 'workspace')),
  discount_percent INTEGER NOT NULL DEFAULT 100 CHECK (discount_percent >= 1 AND discount_percent <= 100),
  paddle_discount_id TEXT,
  seats INTEGER NOT NULL DEFAULT 1 CHECK (seats >= 1),
  duration_months INTEGER CHECK (duration_months IS NULL OR (duration_months >= 1 AND duration_months <= 120)),
  max_redemptions INTEGER NOT NULL DEFAULT 1 CHECK (max_redemptions >= 1),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (redemption_count >= 0),
  expires_at TIMESTAMPTZ,
  restrict_email TEXT,
  restrict_domain TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by_email TEXT,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE coupons ADD COLUMN IF NOT EXISTS discount_percent INTEGER NOT NULL DEFAULT 100 CHECK (discount_percent >= 1 AND discount_percent <= 100);
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS paddle_discount_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_coupons_code ON coupons(UPPER(code));

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id TEXT PRIMARY KEY,
  coupon_id TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'workspace')),
  subject_id TEXT NOT NULL,
  subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  ending_reminder_sent_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (coupon_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon ON coupon_redemptions(coupon_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_subject ON coupon_redemptions(subject_type, subject_id);

-- 24. Script-backed MCP server tools (attached Python/Node/TS/Bash scripts)
ALTER TABLE tools ADD COLUMN IF NOT EXISTS script_filename TEXT;
ALTER TABLE tools ADD COLUMN IF NOT EXISTS script_runtime TEXT;
ALTER TABLE tools ADD COLUMN IF NOT EXISTS script_content TEXT;

-- 25. Session retention (MNX-021, plan §1): admin-configured retention on Workspace / Self-Hosted plans
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS session_retention_days INTEGER
  CHECK (session_retention_days IS NULL OR (session_retention_days >= 1 AND session_retention_days <= 3650));
CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at);

-- 26. Workspace admin dashboard (MNX-027): default member role & script tool approval
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS default_role TEXT NOT NULL DEFAULT 'member'
  CHECK (default_role IN ('member', 'viewer'));
ALTER TABLE tools ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE tools ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES users(id) ON DELETE SET NULL;

-- 27. Onboarding wizard state (MNX-041)
ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ;

-- 28. Plan overrides from the founder CRM (plans are edited in the CRM; code holds the defaults)
CREATE TABLE IF NOT EXISTS plan_overrides (
  plan_id TEXT PRIMARY KEY,
  overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 29. Activation funnel (MNX-044): the first time each user reaches each step.
-- One row per (user, event); later occurrences are ignored. Backfilled once from existing data.
CREATE TABLE IF NOT EXISTS activation_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (user_id, event)
);
CREATE INDEX IF NOT EXISTS idx_activation_events_event ON activation_events(event, occurred_at DESC);

-- 30. One-time upload tokens (MNX-092): the MCP upload_url tool hands an agent a short-lived
-- token for one POST to /api/docs/upload or /api/skills/upload, so the file is sent with curl
-- instead of through the model. Only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS upload_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (target IN ('docs', 'skills')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  workspace_locked BOOLEAN NOT NULL DEFAULT FALSE,
  defaults JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_upload_tokens_expires ON upload_tokens(expires_at);

-- 31. Prompt context lookup (MNX-094): the Claude Code UserPromptSubmit hook asks
-- POST /api/context/lookup for matching skills/memories/docs/tools. Per-user switch and budget.
ALTER TABLE users ADD COLUMN IF NOT EXISTS prompt_context_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS prompt_context_tokens INTEGER NOT NULL DEFAULT 300;
`;

export async function runMigrations(db: DbClient): Promise<void> {
  await db.exec(SCHEMA_SQL);
  for (const hook of edition().afterMigrations) await hook(db);
}
