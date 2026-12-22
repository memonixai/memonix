import type { DbClient } from "../db/client.js";
import { recordAuditEvent } from "./auditLog.js";

/**
 * Account self-service for GDPR (MNX-042): export every personal record as JSON, and delete
 * the account with everything only the user can reach.
 *
 * Deletion rules:
 * - A workspace where the user is the only member goes with the account (the personal one
 *   and any empty team workspace), and so does its organization once no user lives in it.
 * - A workspace with other members where the user is the only owner blocks deletion: the
 *   user must transfer ownership or delete the workspace first.
 * - A live Paddle subscription (not canceled, not scheduled to cancel) on the user or on a
 *   workspace that would be deleted blocks deletion: Paddle would keep charging.
 * - In workspaces that stay, the user's shared (non-private) skills, memories, documents and
 *   tools pass to the workspace owner; their private items and sessions are deleted.
 *
 * DbClient has no transactions, so every step is idempotent and the users row goes last:
 * a failed run leaves the account in place and can simply be retried.
 */

export type DeletionBlocker =
  | { kind: "sole_owner"; workspaceId: string; workspaceName: string; memberCount: number }
  | {
      kind: "active_subscription";
      subscriptionId: string;
      plan: string;
      subjectType: "user" | "workspace";
      workspaceName: string | null;
    };

export interface DeletionPlan {
  blockers: DeletionBlocker[];
  /** Workspaces deleted with the account (the user is their only member). */
  deletedWorkspaces: Array<{ id: string; name: string; slug: string }>;
  /** Shared workspaces the user leaves; their shared content passes to `newOwnerId`. */
  leftWorkspaces: Array<{ id: string; name: string; newOwnerId: string | null }>;
  /** Organizations deleted with the account (no other user lives in them). */
  deletedOrgIds: string[];
}

interface MembershipRow {
  workspace_id: string;
  org_id: string;
  name: string;
  slug: string;
  role: string;
  member_count: string;
  other_owner_count: string;
  successor_id: string | null;
}

export async function planAccountDeletion(db: DbClient, userId: string): Promise<DeletionPlan> {
  const user = await db.query<{ org_id: string }>(`SELECT org_id FROM users WHERE id = $1`, [userId]);
  if (!user.rows[0]) throw new Error("User not found");
  const homeOrgId = user.rows[0].org_id;

  const memberships = await db.query<MembershipRow>(
    `SELECT w.id AS workspace_id, w.org_id, w.name, w.slug, wm.role,
            (SELECT COUNT(*) FROM workspace_members x WHERE x.workspace_id = w.id)::text AS member_count,
            (SELECT COUNT(*) FROM workspace_members x
              WHERE x.workspace_id = w.id AND x.role = 'owner' AND x.user_id <> $1)::text AS other_owner_count,
            (SELECT x.user_id FROM workspace_members x
              WHERE x.workspace_id = w.id AND x.user_id <> $1
              ORDER BY CASE x.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END,
                       x.joined_at ASC, x.user_id ASC
              LIMIT 1) AS successor_id
     FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
     ORDER BY w.created_at ASC`,
    [userId],
  );

  const blockers: DeletionBlocker[] = [];
  const deletedWorkspaces: DeletionPlan["deletedWorkspaces"] = [];
  const leftWorkspaces: DeletionPlan["leftWorkspaces"] = [];
  for (const m of memberships.rows) {
    const members = Number(m.member_count);
    if (members <= 1) {
      deletedWorkspaces.push({ id: m.workspace_id, name: m.name, slug: m.slug });
      continue;
    }
    if (m.role === "owner" && Number(m.other_owner_count) === 0) {
      blockers.push({
        kind: "sole_owner",
        workspaceId: m.workspace_id,
        workspaceName: m.name,
        memberCount: members,
      });
    }
    leftWorkspaces.push({ id: m.workspace_id, name: m.name, newOwnerId: m.successor_id });
  }

  const deletedIds = deletedWorkspaces.map((w) => w.id);
  const subs = await db.query<{
    id: string;
    plan: string;
    subject_type: "user" | "workspace";
    subject_id: string;
  }>(
    `SELECT id, plan, subject_type, subject_id FROM subscriptions
     WHERE source = 'paddle'
       AND status NOT IN ('canceled', 'expired')
       AND COALESCE(metadata->'scheduledChange'->>'action', '') <> 'cancel'
       AND ((subject_type = 'user' AND subject_id = $1)
         OR (subject_type = 'workspace' AND subject_id = ANY($2::text[])))`,
    [userId, deletedIds],
  );
  for (const s of subs.rows) {
    blockers.push({
      kind: "active_subscription",
      subscriptionId: s.id,
      plan: s.plan,
      subjectType: s.subject_type,
      workspaceName:
        s.subject_type === "workspace"
          ? (deletedWorkspaces.find((w) => w.id === s.subject_id)?.name ?? null)
          : null,
    });
  }

  // Organizations that empty out: the user's home org and the orgs of deleted workspaces,
  // unless another user lives there or a surviving workspace remains in them.
  const candidateOrgs = [
    ...new Set([homeOrgId, ...memberships.rows.filter((m) => deletedIds.includes(m.workspace_id)).map((m) => m.org_id)]),
  ];
  const deletedOrgIds: string[] = [];
  for (const orgId of candidateOrgs) {
    const busy = await db.query<{ n: string }>(
      `SELECT (
         (SELECT COUNT(*) FROM users WHERE org_id = $1 AND id <> $2) +
         (SELECT COUNT(*) FROM workspaces WHERE org_id = $1 AND NOT (id = ANY($3::text[])))
       )::text AS n`,
      [orgId, userId, deletedIds],
    );
    if (Number(busy.rows[0]?.n ?? 0) === 0) deletedOrgIds.push(orgId);
  }

  return { blockers, deletedWorkspaces, leftWorkspaces, deletedOrgIds };
}

export class AccountDeletionBlockedError extends Error {
  constructor(readonly blockers: DeletionBlocker[]) {
    super(describeBlockers(blockers));
  }
}

function describeBlockers(blockers: DeletionBlocker[]): string {
  const owned = blockers.filter((b) => b.kind === "sole_owner");
  const subs = blockers.filter((b) => b.kind === "active_subscription");
  const parts: string[] = [];
  if (owned.length > 0) {
    parts.push(
      `You are the only owner of ${owned.map((b) => `"${b.workspaceName}"`).join(", ")}. Transfer ownership to another member or delete the workspace first.`,
    );
  }
  if (subs.length > 0) {
    parts.push("Cancel your paid subscription first (Settings → Billing → Manage billing).");
  }
  return parts.join(" ");
}

const CONTENT_TABLES = ["skills", "memories", "documents", "document_chunks", "tools"] as const;

/** Deletes the account. Throws AccountDeletionBlockedError while blockers remain. */
export async function deleteAccount(db: DbClient, userId: string): Promise<DeletionPlan> {
  const plan = await planAccountDeletion(db, userId);
  if (plan.blockers.length > 0) throw new AccountDeletionBlockedError(plan.blockers);

  // 1. Shared content in workspaces that stay passes to the workspace's next owner/admin.
  for (const ws of plan.leftWorkspaces) {
    if (!ws.newOwnerId) continue;
    for (const table of CONTENT_TABLES) {
      await db.query(
        `UPDATE ${table} SET owner_id = $3
         WHERE owner_id = $1 AND workspace_id = $2 AND scope <> 'private'`,
        [userId, ws.id, ws.newOwnerId],
      );
    }
  }
  // Version history of skills the user edited but no longer owns keeps its rows.
  await db.query(
    `UPDATE skill_versions v SET author_id = s.owner_id
     FROM skills s
     WHERE v.skill_id = s.id AND v.author_id = $1 AND s.owner_id <> $1`,
    [userId],
  );

  // 2. Workspaces only the user is in (their data goes with the org below, or here).
  for (const ws of plan.deletedWorkspaces) {
    await db.query(`DELETE FROM workspaces WHERE id = $1`, [ws.id]);
  }

  // 3. Rows keyed by user id or email without a foreign key.
  const user = await db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [userId]);
  const email = user.rows[0]?.email ?? "";
  await db.query(`DELETE FROM crm_notes WHERE entity_type = 'user' AND entity_id = $1`, [userId]);
  await db.query(
    `DELETE FROM usage_limit_notifications
     WHERE (scope_type = 'user' AND scope_id = $1) OR LOWER(recipient_email) = LOWER($2)`,
    [userId, email],
  );
  await db.query(
    `DELETE FROM workspace_invites WHERE LOWER(email) = LOWER($1) AND status IN ('pending', 'pending_approval')`,
    [email],
  );

  // 4. Note the departure in each workspace that stays (no personal data in the entry).
  for (const ws of plan.leftWorkspaces) {
    const org = await db.query<{ org_id: string }>(`SELECT org_id FROM workspaces WHERE id = $1`, [ws.id]);
    if (!org.rows[0]) continue;
    await recordAuditEvent(db, {
      orgId: org.rows[0].org_id,
      workspaceId: ws.id,
      actorUserId: null,
      actorEmail: null,
      action: "member.account_deleted",
      targetType: "user",
      targetId: userId,
      metadata: { contentTransferredTo: ws.newOwnerId },
    });
  }

  // 5. The user (cascades tokens, memberships, OAuth links, codes, private content), then
  //    the organizations nobody else lives in (cascades their groups, projects and content).
  await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
  for (const orgId of plan.deletedOrgIds) {
    await db.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
  return plan;
}

/** Tool header/env values are secrets: the export names the keys, never the values. */
function maskSecrets(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).map((k) => [k, "[not exported]"]));
}

/** Everything stored about the user, as one JSON document. */
export async function exportAccountData(db: DbClient, userId: string): Promise<Record<string, unknown>> {
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = [userId]) =>
    (await db.query<T>(sql, params)).rows;

  const [profile] = await q(
    `SELECT id, email, name, role, created_at, email_verified_at FROM users WHERE id = $1`,
  );
  if (!profile) throw new Error("User not found");

  const skills = await q<{ id: string }>(
    `SELECT id, org_id, workspace_id, team_id, project_id, scope, name, slug, description, content,
            harness_tags, tags, version, created_at, updated_at
     FROM skills WHERE owner_id = $1 ORDER BY created_at ASC`,
  );
  const skillIds = skills.map((s) => s.id);
  const documents = await q<{ id: string }>(
    `SELECT id, org_id, workspace_id, team_id, project_id, scope, title, source_uri, tier, mime_type,
            chunk_count, metadata, created_at, updated_at
     FROM documents WHERE owner_id = $1 ORDER BY created_at ASC`,
  );
  const chunks = await q<{ document_id: string; chunk_index: number; heading: string | null; content: string }>(
    `SELECT document_id, chunk_index, heading, content FROM document_chunks
     WHERE document_id = ANY($1::text[]) ORDER BY document_id, chunk_index`,
    [documents.map((d) => d.id)],
  );
  const tools = await q<{ headers: unknown; env: unknown }>(
    `SELECT id, org_id, workspace_id, team_id, project_id, scope, name, slug, description, kind, transport,
            endpoint, command, args, headers, env, config, enabled, tags, created_at, updated_at
     FROM tools WHERE owner_id = $1 ORDER BY created_at ASC`,
  );

  return {
    format: "memonix-account-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    profile,
    signInMethods: await q(
      `SELECT provider, provider_email, created_at FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at`,
    ),
    workspaces: await q(
      `SELECT w.id, w.name, w.slug, wm.role, wm.joined_at
       FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = $1 ORDER BY wm.joined_at`,
    ),
    groups: await q(
      `SELECT t.id, t.name, t.slug, t.workspace_id, tm.role
       FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = $1 ORDER BY t.name`,
    ),
    projects: await q(
      `SELECT p.id, p.name, p.slug, p.repo_url, pm.role
       FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.user_id = $1 ORDER BY p.name`,
    ),
    apiTokens: await q(
      `SELECT id, name, token_prefix, scopes, workspace_locked, last_used_at, expires_at, created_at
       FROM api_tokens WHERE user_id = $1 ORDER BY created_at`,
    ),
    memories: await q(
      `SELECT id, org_id, workspace_id, team_id, project_id, scope, kind, harness, content, tags,
              source_conversation_id, created_at, updated_at, deleted_at
       FROM memories WHERE owner_id = $1 ORDER BY created_at ASC`,
    ),
    skills,
    skillVersions: await q(
      `SELECT skill_id, version, content, changelog, created_at FROM skill_versions
       WHERE author_id = $1 OR skill_id = ANY($2::text[]) ORDER BY skill_id, version`,
      [userId, skillIds],
    ),
    skillFiles: await q(
      `SELECT skill_id, path, mime_type, content, updated_at FROM skill_files
       WHERE skill_id = ANY($1::text[]) ORDER BY skill_id, path`,
      [skillIds],
    ),
    skillPreferences: await q(
      `SELECT skill_id, enabled, updated_at FROM user_skill_preferences WHERE user_id = $1`,
    ),
    documents: documents.map((d) => ({
      ...d,
      chunks: chunks
        .filter((c) => c.document_id === d.id)
        .map(({ chunk_index, heading, content }) => ({ chunk_index, heading, content })),
    })),
    sessions: await q(
      `SELECT id, org_id, workspace_id, team_id, project_id, scope, session_id, harness, title, summary,
              transcript, created_at, updated_at
       FROM conversations WHERE owner_id = $1 ORDER BY created_at ASC`,
    ),
    tools: tools.map((t) => ({ ...t, headers: maskSecrets(t.headers), env: maskSecrets(t.env) })),
    subscriptions: await q(
      `SELECT id, subject_type, subject_id, plan, status, source, seats, period_start, period_end,
              trial_end, canceled_at, created_at
       FROM subscriptions
       WHERE (subject_type = 'user' AND subject_id = $1)
          OR (subject_type = 'workspace' AND subject_id IN (
                SELECT workspace_id FROM workspace_members WHERE user_id = $1 AND role = 'owner'))
       ORDER BY created_at`,
    ),
    couponRedemptions: await q(
      `SELECT c.code, r.subject_type, r.status, r.created_at
       FROM coupon_redemptions r JOIN coupons c ON c.id = r.coupon_id
       WHERE r.user_id = $1 ORDER BY r.created_at`,
    ),
    supportTickets: await q(
      `SELECT t.ticket_number, t.subject, t.category, t.status, t.created_at,
              COALESCE((SELECT json_agg(json_build_object(
                  'direction', m.direction, 'body', m.body, 'created_at', m.created_at)
                  ORDER BY m.created_at)
                FROM support_ticket_messages m
                WHERE m.ticket_id = t.id AND m.direction <> 'internal'), '[]'::json) AS messages
       FROM support_tickets t WHERE t.user_id = $1 ORDER BY t.created_at`,
    ),
    activity: await q(
      `SELECT action, target_type, target_id, workspace_id, ip, created_at FROM audit_log
       WHERE actor_user_id = $1 ORDER BY created_at DESC LIMIT 5000`,
    ),
  };
}
