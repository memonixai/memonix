import {
  computeEffectivePlan,
  type EffectivePlan,
  type PlanId,
  type SubscriptionRecord,
  type SubscriptionSource,
  type SubscriptionStatus,
  type SubscriptionSubjectType,
  type UserPrincipal,
} from "@memonix/shared";
import { config } from "../config.js";
import type { DbClient } from "../db/client.js";
import { type AuditContext, recordAuditEvent } from "./auditLog.js";
import { effectivePlan } from "../edition.js";
import { AccessError } from "./scope.js";
import { requireAdministeredWorkspace } from "./workspaces.js";

export const MIN_SESSION_RETENTION_DAYS = 1;
export const MAX_SESSION_RETENTION_DAYS = 3650;
export const SESSION_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const SESSION_RETENTION_INITIAL_DELAY_MS = 90 * 1000;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface SessionRetentionLogger {
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface SessionRetentionRunOptions {
  now?: Date;
  selfHosted?: boolean;
  logger?: SessionRetentionLogger;
}

export interface SessionRetentionRunResult {
  ranAt: string;
  durationMs: number;
  scannedGroups: number;
  indefiniteGroups: number;
  deletedCount: number;
  deletedByPlan: Record<PlanId, number>;
}

export interface WorkspaceRetentionSettings {
  workspaceId: string;
  planId: PlanId;
  adminConfigurable: boolean;
  /** Admin-configured retention in days, or null for indefinite. */
  configuredDays: number | null;
  /** Effective retention in days enforced by the daily job, or null for indefinite. */
  effectiveDays: number | null;
}

interface SubscriptionRow {
  id: string;
  subject_type: SubscriptionSubjectType;
  subject_id: string;
  plan: PlanId;
  status: SubscriptionStatus;
  source: SubscriptionSource;
  seats: number;
  paddle_subscription_id: string | null;
  paddle_customer_id: string | null;
  paddle_price_id: string | null;
  coupon_id: string | null;
  period_start: string | Date | null;
  period_end: string | Date | null;
  trial_end: string | Date | null;
  canceled_at: string | Date | null;
  past_due_since: string | Date | null;
  metadata: Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function toIso(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapSubscriptionRow(row: SubscriptionRow): SubscriptionRecord {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    plan: row.plan,
    status: row.status,
    source: row.source,
    seats: Number(row.seats),
    paddleSubscriptionId: row.paddle_subscription_id,
    paddleCustomerId: row.paddle_customer_id,
    paddlePriceId: row.paddle_price_id,
    couponId: row.coupon_id,
    periodStart: toIso(row.period_start),
    periodEnd: toIso(row.period_end),
    trialEnd: toIso(row.trial_end),
    canceledAt: toIso(row.canceled_at),
    pastDueSince: toIso(row.past_due_since),
    metadata: row.metadata ?? {},
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

/**
 * Determine the session retention window (in days) for an effective plan and
 * optional workspace admin retention setting.
 *
 * - Free: 30 days
 * - Pro: 365 days
 * - Workspace / Self-Hosted: admin-configured `workspaceRetentionDays` (null = keep indefinitely)
 * - Past-due dunning downgraded to read-only: never delete data (§2)
 */
export function resolveSessionRetentionDays(
  effective: EffectivePlan,
  workspaceRetentionDays: number | null,
): number | null {
  if (effective.isPastDue && effective.readOnlyOverLimit) {
    return null;
  }
  if (effective.features.adminConfiguredRetention) {
    return workspaceRetentionDays;
  }
  return effective.limits.sessionRetentionDays;
}

export async function getWorkspaceRetentionSettings(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
): Promise<WorkspaceRetentionSettings> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const [wsRes, plan] = await Promise.all([
    db.query<{ session_retention_days: number | null }>(
      `SELECT session_retention_days FROM workspaces WHERE id = $1`,
      [workspaceId],
    ),
    effectivePlan(db, { userId: principal.userId, workspaceId }),
  ]);

  const configuredDays =
    wsRes.rows[0]?.session_retention_days !== null && wsRes.rows[0]?.session_retention_days !== undefined
      ? Number(wsRes.rows[0].session_retention_days)
      : null;

  return {
    workspaceId,
    planId: plan.planId,
    adminConfigurable: plan.features.adminConfiguredRetention,
    configuredDays,
    effectiveDays: resolveSessionRetentionDays(plan, configuredDays),
  };
}

export async function updateWorkspaceRetentionSettings(
  db: DbClient,
  principal: UserPrincipal,
  workspaceRef: string,
  sessionRetentionDays: number | null,
  audit?: AuditContext,
): Promise<WorkspaceRetentionSettings> {
  const workspaceId = await requireAdministeredWorkspace(db, principal, workspaceRef);
  const plan = await effectivePlan(db, { userId: principal.userId, workspaceId });

  if (!plan.features.adminConfiguredRetention) {
    throw new AccessError("Custom session retention requires a Workspace or Self-Hosted plan", 403);
  }

  if (
    sessionRetentionDays !== null &&
    (!Number.isInteger(sessionRetentionDays) ||
      sessionRetentionDays < MIN_SESSION_RETENTION_DAYS ||
      sessionRetentionDays > MAX_SESSION_RETENTION_DAYS)
  ) {
    throw new AccessError(
      `sessionRetentionDays must be null (indefinite) or an integer between ${MIN_SESSION_RETENTION_DAYS} and ${MAX_SESSION_RETENTION_DAYS}`,
      400,
    );
  }

  await db.query(`UPDATE workspaces SET session_retention_days = $2 WHERE id = $1`, [
    workspaceId,
    sessionRetentionDays,
  ]);

  await recordAuditEvent(db, {
    orgId: principal.orgId,
    workspaceId,
    actorUserId: principal.userId,
    actorEmail: principal.email,
    action: "workspace.retention_updated",
    targetType: "workspace",
    targetId: workspaceId,
    ip: audit?.ip,
    metadata: { sessionRetentionDays },
  });

  return {
    workspaceId,
    planId: plan.planId,
    adminConfigurable: true,
    configuredDays: sessionRetentionDays,
    effectiveDays: resolveSessionRetentionDays(plan, sessionRetentionDays),
  };
}

function emptyDeletedByPlan(): Record<PlanId, number> {
  return {
    free: 0,
    pro: 0,
    workspace: 0,
    selfhost_community: 0,
    selfhost_business: 0,
  };
}

/**
 * Deletes sessions (`conversations`) older than each owner/workspace's effective
 * plan retention period (Free 30d, Pro 365d, Workspace/Self-Hosted admin setting
 * or indefinite when unset). Logs a summary line on every run.
 */
export async function runSessionRetentionJob(
  db: DbClient,
  options: SessionRetentionRunOptions = {},
): Promise<SessionRetentionRunResult> {
  const startedAt = Date.now();
  const now = options.now ?? new Date();
  const selfHosted = options.selfHosted ?? config.selfHosted;
  const logger = options.logger ?? console;
  const deletedByPlan = emptyDeletedByPlan();

  const groupsRes = await db.query<{ owner_id: string; workspace_id: string | null }>(
    `SELECT DISTINCT owner_id, workspace_id FROM conversations`,
  );
  const groups = groupsRes.rows;

  if (groups.length === 0) {
    const result: SessionRetentionRunResult = {
      ranAt: now.toISOString(),
      durationMs: Date.now() - startedAt,
      scannedGroups: 0,
      indefiniteGroups: 0,
      deletedCount: 0,
      deletedByPlan,
    };
    logger.info(
      `[session-retention] run completed: deleted=0 scannedGroups=0 indefiniteGroups=0 durationMs=${result.durationMs}`,
    );
    return result;
  }

  const ownerIds = Array.from(new Set(groups.map((g) => g.owner_id)));
  const workspaceIds = Array.from(
    new Set(groups.map((g) => g.workspace_id).filter((id): id is string => Boolean(id))),
  );

  const [userSubsRes, wsSubsRes, wsSettingsRes] = await Promise.all([
    db.query<SubscriptionRow>(
      `SELECT * FROM subscriptions
       WHERE subject_type = 'user' AND subject_id = ANY($1::text[])
       ORDER BY updated_at DESC, created_at DESC`,
      [ownerIds],
    ),
    workspaceIds.length > 0
      ? db.query<SubscriptionRow>(
          `SELECT * FROM subscriptions
           WHERE subject_type = 'workspace' AND subject_id = ANY($1::text[])
           ORDER BY updated_at DESC, created_at DESC`,
          [workspaceIds],
        )
      : Promise.resolve({ rows: [] as SubscriptionRow[] }),
    workspaceIds.length > 0
      ? db.query<{ id: string; session_retention_days: number | null }>(
          `SELECT id, session_retention_days FROM workspaces WHERE id = ANY($1::text[])`,
          [workspaceIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; session_retention_days: number | null }> }),
  ]);

  const userSubsById = new Map<string, SubscriptionRecord[]>();
  for (const row of userSubsRes.rows) {
    const list = userSubsById.get(row.subject_id) ?? [];
    list.push(mapSubscriptionRow(row));
    userSubsById.set(row.subject_id, list);
  }

  const wsSubsById = new Map<string, SubscriptionRecord[]>();
  for (const row of wsSubsRes.rows) {
    const list = wsSubsById.get(row.subject_id) ?? [];
    list.push(mapSubscriptionRow(row));
    wsSubsById.set(row.subject_id, list);
  }

  const wsRetentionById = new Map<string, number | null>();
  for (const row of wsSettingsRes.rows) {
    wsRetentionById.set(
      row.id,
      row.session_retention_days !== null && row.session_retention_days !== undefined
        ? Number(row.session_retention_days)
        : null,
    );
  }

  let deletedCount = 0;
  let indefiniteGroups = 0;

  for (const group of groups) {
    const subs: SubscriptionRecord[] = [
      ...(userSubsById.get(group.owner_id) ?? []),
      ...(group.workspace_id ? wsSubsById.get(group.workspace_id) ?? [] : []),
    ];

    const effective = computeEffectivePlan(subs, { now, selfHosted });
    const workspaceRetentionDays = group.workspace_id ? wsRetentionById.get(group.workspace_id) ?? null : null;
    const retentionDays = resolveSessionRetentionDays(effective, workspaceRetentionDays);

    if (retentionDays === null) {
      indefiniteGroups++;
      continue;
    }

    const cutoffIso = new Date(now.getTime() - retentionDays * MS_PER_DAY).toISOString();
    const delRes = await db.query(
      `DELETE FROM conversations
       WHERE owner_id = $1
         AND workspace_id IS NOT DISTINCT FROM $2
         AND updated_at < $3`,
      [group.owner_id, group.workspace_id, cutoffIso],
    );
    const removed = delRes.rowCount ?? 0;
    if (removed > 0) {
      deletedCount += removed;
      deletedByPlan[effective.planId] += removed;
    }
  }

  const durationMs = Date.now() - startedAt;
  const result: SessionRetentionRunResult = {
    ranAt: now.toISOString(),
    durationMs,
    scannedGroups: groups.length,
    indefiniteGroups,
    deletedCount,
    deletedByPlan,
  };

  logger.info(
    `[session-retention] run completed: deleted=${deletedCount} scannedGroups=${groups.length} indefiniteGroups=${indefiniteGroups} byPlan=${JSON.stringify(deletedByPlan)} durationMs=${durationMs}`,
  );

  return result;
}

export interface SessionRetentionSchedulerHandle {
  stop: () => void;
  triggerNow: () => Promise<SessionRetentionRunResult | null>;
}

export interface SessionRetentionSchedulerOptions {
  initialDelayMs?: number;
  intervalMs?: number;
  selfHosted?: boolean;
  logger?: SessionRetentionLogger;
}

/**
 * Starts the daily session-retention background job (MNX-021).
 * Runs once shortly after server startup and then every 24 hours.
 */
export function startSessionRetentionScheduler(
  db: DbClient,
  options: SessionRetentionSchedulerOptions = {},
): SessionRetentionSchedulerHandle {
  const initialDelayMs = options.initialDelayMs ?? SESSION_RETENTION_INITIAL_DELAY_MS;
  const intervalMs = options.intervalMs ?? SESSION_RETENTION_INTERVAL_MS;
  const logger = options.logger ?? console;
  let inFlight = false;

  const triggerNow = async (): Promise<SessionRetentionRunResult | null> => {
    if (inFlight) {
      logger.info("[session-retention] skipping run: previous run still in progress");
      return null;
    }
    inFlight = true;
    try {
      return await runSessionRetentionJob(db, {
        selfHosted: options.selfHosted,
        logger,
      });
    } catch (err) {
      logger.error("[session-retention] job failed:", err);
      return null;
    } finally {
      inFlight = false;
    }
  };

  const initialTimer = setTimeout(() => {
    void triggerNow();
  }, initialDelayMs);
  initialTimer.unref?.();

  const recurringTimer = setInterval(() => {
    void triggerNow();
  }, intervalMs);
  recurringTimer.unref?.();

  logger.info(
    `[session-retention] scheduler started (initialDelayMs=${initialDelayMs}, intervalMs=${intervalMs})`,
  );

  return {
    stop: () => {
      clearTimeout(initialTimer);
      clearInterval(recurringTimer);
    },
    triggerNow,
  };
}
