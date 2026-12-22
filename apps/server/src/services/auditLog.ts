import type { AuditAction, AuditLogListResponse, AuditLogRecord, UserPrincipal } from "@memonix/shared";
import type { DbClient } from "../db/client.js";
import { newId } from "../lib/auth.js";
import { requireAdministeredWorkspace } from "./workspaces.js";

export interface AuditContext {
  ip?: string | null;
}

export interface RecordAuditEventInput {
  orgId: string;
  workspaceId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  ip?: string | null;
  metadata?: Record<string, unknown>;
}

interface AuditLogRow {
  id: string;
  org_id: string;
  workspace_id: string | null;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  metadata: Record<string, unknown> | string | null;
  created_at: string;
}

function normalizeIp(ip?: string | null): string | null {
  const trimmed = ip?.trim();
  if (!trimmed || trimmed === "unknown") return null;
  return trimmed.slice(0, 128);
}

function toAuditLogRecord(row: AuditLogRow): AuditLogRecord {
  let metadata: Record<string, unknown> = {};
  if (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)) {
    metadata = row.metadata;
  } else if (typeof row.metadata === "string") {
    try {
      const parsed = JSON.parse(row.metadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
  }

  return {
    id: row.id,
    orgId: row.org_id,
    workspaceId: row.workspace_id ?? null,
    actorUserId: row.actor_user_id ?? null,
    actorEmail: row.actor_email ?? null,
    action: row.action,
    targetType: row.target_type ?? null,
    targetId: row.target_id ?? null,
    ip: row.ip ?? null,
    metadata,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Persists a single audit log entry.
 * Callers should never pass raw secrets or API tokens in metadata.
 */
export async function recordAuditEvent(
  db: DbClient,
  input: RecordAuditEventInput,
): Promise<AuditLogRecord> {
  const id = newId("aud");
  const ip = normalizeIp(input.ip);
  const metadata = input.metadata ?? {};

  const res = await db.query<AuditLogRow>(
    `INSERT INTO audit_log (
       id, org_id, workspace_id, actor_user_id, actor_email,
       action, target_type, target_id, ip, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     RETURNING id, org_id, workspace_id, actor_user_id, actor_email,
               action, target_type, target_id, ip, metadata, created_at`,
    [
      id,
      input.orgId,
      input.workspaceId ?? null,
      input.actorUserId ?? null,
      input.actorEmail ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      ip,
      JSON.stringify(metadata),
    ],
  );

  return toAuditLogRecord(res.rows[0]!);
}

export type BillingAuditAction =
  | "billing.subscription_created"
  | "billing.subscription_updated"
  | "billing.subscription_canceled"
  | "billing.plan_changed"
  | "billing.seats_changed"
  | "billing.payment_failed"
  | "billing.coupon_applied";

/**
 * Records a billing change (interactive owner action or Paddle webhook).
 */
export async function recordBillingAuditEvent(
  db: DbClient,
  input: {
    orgId: string;
    workspaceId?: string | null;
    actorUserId?: string | null;
    actorEmail?: string | null;
    action: BillingAuditAction;
    targetId?: string | null;
    ip?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<AuditLogRecord> {
  return recordAuditEvent(db, {
    orgId: input.orgId,
    workspaceId: input.workspaceId ?? null,
    actorUserId: input.actorUserId ?? null,
    actorEmail: input.actorEmail ?? null,
    action: input.action,
    targetType: "billing",
    targetId: input.targetId ?? null,
    ip: input.ip ?? null,
    metadata: input.metadata ?? {},
  });
}

export interface ListWorkspaceAuditLogOptions {
  action?: string;
  actor?: string;
  targetType?: string;
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
}

/**
 * Lists audit events scoped to a workspace. Restricted to workspace owners and admins.
 */
export async function listWorkspaceAuditLog(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  options: ListWorkspaceAuditLogOptions = {},
): Promise<AuditLogListResponse> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));

  const conditions: string[] = ["workspace_id = $1", "org_id = $2"];
  const params: unknown[] = [workspaceId, principal.orgId];

  if (options.action?.trim()) {
    params.push(options.action.trim());
    conditions.push(`action = $${params.length}`);
  }

  if (options.actor?.trim()) {
    params.push(options.actor.trim());
    const idx = params.length;
    conditions.push(`(actor_user_id = $${idx} OR lower(actor_email) = lower($${idx}))`);
  }

  if (options.targetType?.trim()) {
    params.push(options.targetType.trim());
    conditions.push(`target_type = $${params.length}`);
  }

  if (options.since?.trim()) {
    const parsedSince = new Date(options.since);
    if (!Number.isNaN(parsedSince.getTime())) {
      params.push(parsedSince.toISOString());
      conditions.push(`created_at >= $${params.length}`);
    }
  }

  if (options.until?.trim()) {
    const parsedUntil = new Date(options.until);
    if (!Number.isNaN(parsedUntil.getTime())) {
      params.push(parsedUntil.toISOString());
      conditions.push(`created_at <= $${params.length}`);
    }
  }

  const whereClause = conditions.join(" AND ");

  const countRes = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM audit_log WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.n ?? 0);

  const listParams = [...params, limit, offset];
  const rowsRes = await db.query<AuditLogRow>(
    `SELECT id, org_id, workspace_id, actor_user_id, actor_email,
            action, target_type, target_id, ip, metadata, created_at
     FROM audit_log
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    events: rowsRes.rows.map(toAuditLogRecord),
    total,
    limit,
    offset,
  };
}
