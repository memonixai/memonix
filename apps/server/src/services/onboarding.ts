import type { DbClient } from "../db/client.js";
import { recordPageEvent } from "./pageEvents.js";

export interface OnboardingFirstCall {
  detected: boolean;
  at: string | null;
  method: string | null;
  tool: string | null;
  userAgent: string | null;
}

export interface OnboardingStatus {
  emailVerified: boolean;
  completed: boolean;
  completedAt: string | null;
  hasToken: boolean;
  firstMcpCall: OnboardingFirstCall;
  shouldShow: boolean;
}

export const ONBOARDING_EVENT_TYPES = [
  "onboarding_started",
  "onboarding_workspace_chosen",
  "onboarding_token_created",
  "onboarding_config_copied",
  "onboarding_first_call_detected",
  "onboarding_completed",
  "onboarding_skipped",
  "first_mcp_call",
  "token_created",
] as const;

export type OnboardingEventType = (typeof ONBOARDING_EVENT_TYPES)[number];

function toIsoOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function getOnboardingStatus(db: DbClient, userId: string): Promise<OnboardingStatus> {
  const [userRes, tokenRes, mcpRes] = await Promise.all([
    db.query<{
      email_verified_at: string | Date | null;
      onboarding_completed_at: string | Date | null;
    }>(
      `SELECT email_verified_at, onboarding_completed_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    ),
    db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM api_tokens
       WHERE user_id = $1`,
      [userId],
    ),
    db.query<{
      created_at: string | Date;
      mcp_method: string | null;
      mcp_tool: string | null;
      user_agent: string | null;
    }>(
      `SELECT created_at, mcp_method, mcp_tool, user_agent
       FROM request_logs
       WHERE user_id = $1 AND route_group = 'mcp'
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId],
    ),
  ]);

  const user = userRes.rows[0];
  const emailVerified = Boolean(user?.email_verified_at);
  const completedAt = toIsoOrNull(user?.onboarding_completed_at);
  const completed = Boolean(completedAt);
  const hasToken = Number(tokenRes.rows[0]?.count ?? 0) > 0;
  const latestCall = mcpRes.rows[0];

  const firstMcpCall: OnboardingFirstCall = latestCall
    ? {
        detected: true,
        at: toIsoOrNull(latestCall.created_at),
        method: latestCall.mcp_method,
        tool: latestCall.mcp_tool,
        userAgent: latestCall.user_agent,
      }
    : {
        detected: false,
        at: null,
        method: null,
        tool: null,
        userAgent: null,
      };

  return {
    emailVerified,
    completed,
    completedAt,
    hasToken,
    firstMcpCall,
    shouldShow: !completed && !firstMcpCall.detected,
  };
}

export async function recordFirstMcpCallEventOnce(
  db: DbClient,
  userId: string,
  meta: {
    method: string | null;
    tool: string | null;
    userAgent: string | null;
    country?: string | null;
  },
): Promise<boolean> {
  const existing = await db.query<{ id: string }>(
    `SELECT id FROM page_events
     WHERE user_id = $1 AND event_type = 'first_mcp_call'
     LIMIT 1`,
    [userId],
  );
  if (existing.rows.length > 0) return false;

  await recordPageEvent(db, {
    eventType: "first_mcp_call",
    path: "/app",
    userId,
    userAgent: meta.userAgent,
    country: meta.country ?? null,
    metadata: {
      mcpMethod: meta.method,
      mcpTool: meta.tool,
      source: "onboarding_poll",
    },
  });
  return true;
}

export async function completeOnboarding(
  db: DbClient,
  userId: string,
  options: {
    skipped?: boolean;
    harness?: string | null;
    workspaceType?: "personal" | "team" | null;
    userAgent?: string | null;
    country?: string | null;
  } = {},
): Promise<OnboardingStatus> {
  await db.query(
    `UPDATE users
     SET onboarding_completed_at = COALESCE(onboarding_completed_at, NOW())
     WHERE id = $1`,
    [userId],
  );

  await recordPageEvent(db, {
    eventType: options.skipped ? "onboarding_skipped" : "onboarding_completed",
    path: "/app",
    userId,
    userAgent: options.userAgent ?? null,
    country: options.country ?? null,
    metadata: {
      skipped: Boolean(options.skipped),
      ...(options.harness ? { harness: options.harness } : {}),
      ...(options.workspaceType ? { workspaceType: options.workspaceType } : {}),
    },
  }).catch(() => {});

  return getOnboardingStatus(db, userId);
}
