import { z } from "zod";

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

/**
 * Canonical plan identifiers (plans/launch-plan.md §1, revised 2026-12-16).
 */
export const PlanIdValues = [
  "free",
  "pro",
  "workspace",
  "selfhost_community",
  "selfhost_business",
] as const;

export const PlanIdSchema = z.enum(PlanIdValues);
export type PlanId = z.infer<typeof PlanIdSchema>;

export const SubscriptionSubjectTypeSchema = z.enum(["user", "workspace"]);
export type SubscriptionSubjectType = z.infer<typeof SubscriptionSubjectTypeSchema>;

export const SubscriptionStatusSchema = z.enum([
  "trialing",
  "active",
  "past_due",
  "paused",
  "canceled",
  "expired",
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const SubscriptionSourceSchema = z.enum([
  "paddle",
  "grant",
  "trial",
  "license",
  "manual",
]);
export type SubscriptionSource = z.infer<typeof SubscriptionSourceSchema>;

export type WorkspaceAdminLayer = "none" | "basic" | "full";
export type BillingInterval = "none" | "annual" | "monthly_or_annual";

/**
 * Raw limit definition for a plan.
 * `null` means unlimited (or admin/disk-defined where applicable).
 */
export interface PlanLimits {
  /** Max groups (teams) a user on this plan can create. */
  groupsCreated: number | null;
  /** Max members per group (counted against the group creator's plan). */
  membersPerGroup: number | null;
  /** Max groups a user can join (always unlimited on every plan). */
  groupsJoined: number | null;
  /** Max projects. */
  projects: number | null;
  /** Max skills. */
  skills: number | null;
  /** Max synced GitHub skill repositories. */
  skillRepos: number | null;
  /** Max memories (pooled for Workspace). */
  memories: number | null;
  /** Max RAG document files (null = storage-capped or unlimited). */
  ragDocs: number | null;
  /** Base RAG storage allowance in bytes (null = unlimited / own disk). */
  ragStorageBytes: number | null;
  /** Additional RAG storage allowance in bytes per seat (Workspace: +2 GB/seat). */
  ragStorageBytesPerSeat: number;
  /** Max registered MCP servers and script tools. */
  scriptTools: number | null;
  /** Base script tool runs per month (null = unlimited). */
  scriptRunsPerMonth: number | null;
  /** Additional script tool runs per month per seat (Workspace: 50,000/seat). */
  scriptRunsPerMonthPerSeat: number;
  /** Base agent API tokens (null = unlimited). */
  agentTokens: number | null;
  /** Additional agent API tokens per seat (Workspace: 10/seat). */
  agentTokensPerSeat: number;
  /** Monthly MCP calls soft cap (null = effectively unlimited / fair use). */
  mcpCallsPerMonth: number | null;
  /** Session history retention in days (null = admin-configured). */
  sessionRetentionDays: number | null;
  /** Audit log retention in days (0 = not included, null = unlimited). */
  auditLogRetentionDays: number | null;
  /** Max workspaces (null = unlimited). */
  maxWorkspaces: number | null;
  /** Max users/seats (null = governed by purchased seats or unlimited). */
  maxUsers: number | null;
}

/**
 * Concrete limits after applying seat scaling for a specific seat count.
 */
export interface ResolvedPlanLimits {
  seats: number;
  groupsCreated: number | null;
  membersPerGroup: number | null;
  groupsJoined: number | null;
  projects: number | null;
  skills: number | null;
  skillRepos: number | null;
  memories: number | null;
  ragDocs: number | null;
  ragStorageBytes: number | null;
  scriptTools: number | null;
  scriptRunsPerMonth: number | null;
  agentTokens: number | null;
  mcpCallsPerMonth: number | null;
  sessionRetentionDays: number | null;
  auditLogRetentionDays: number | null;
  maxWorkspaces: number | null;
  maxUsers: number | null;
}

export interface PlanFeatures {
  workspaceAdminLayer: WorkspaceAdminLayer;
  auditLog: boolean;
  enforcedSkills: boolean;
  toolApproval: boolean;
  adminConfiguredRetention: boolean;
  ssoSaml: boolean;
}

export interface PlanPricing {
  billingInterval: BillingInterval;
  /** Monthly price per unit/seat in USD cents, or null if not billed monthly. */
  monthlyCents: number | null;
  /** Annual price per unit/seat in USD cents (total per year). */
  annualCents: number;
  /** True when pricing scales per seat (Workspace). */
  perSeat: boolean;
  /** Minimum purchasable seats (Workspace = 3). */
  minSeats: number;
  /** Seats included in flat annual license (Self-hosted Business = 25). */
  includedSeats?: number;
  /** Free trial length in days (Workspace = 14). */
  trialDays: number;
  /** Pro Founding offer annual price in USD cents ($9/yr). */
  foundingAnnualCents?: number;
  /** Cap on Founding offer buyers (500). */
  foundingCap?: number;
  /** Workspace founding promo code (FOUNDING50). */
  foundingPromoCode?: string;
  /** Workspace founding promo discount percent (50%). */
  foundingPromoDiscountPct?: number;
  /** Cap on Workspace founding promo teams (20). */
  foundingPromoCap?: number;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  /** Shown on the pricing page and offered at checkout. Unlisted plans keep working for existing subscribers. */
  listed: boolean;
  /** Paddle price IDs set from the founder CRM; they win over the PADDLE_PRICE_* env vars. */
  paddlePriceIds?: { monthly?: string | null; annual?: string | null };
  audience: string;
  support: string;
  isPaid: boolean;
  isSelfHosted: boolean;
  /** Tier rank used to pick the highest active plan when multiple subscriptions exist. */
  rank: number;
  pricing: PlanPricing;
  limits: PlanLimits;
  features: PlanFeatures;
}

/** Warning threshold ratio for soft-limit banners and emails (80%). */
export const SOFT_LIMIT_WARNING_RATIO = 0.8;

/** Grace period in days for past_due subscriptions before read-only downgrade (§2). */
export const PAST_DUE_GRACE_DAYS = 14;

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    listed: true,
    audience: "Solo developers, and anyone joining a teammate's group",
    support: "Community (GitHub/Discord)",
    isPaid: false,
    isSelfHosted: false,
    rank: 0,
    pricing: {
      billingInterval: "none",
      monthlyCents: 0,
      annualCents: 0,
      perSeat: false,
      minSeats: 1,
      trialDays: 0,
    },
    limits: {
      groupsCreated: 2,
      membersPerGroup: 5,
      groupsJoined: null,
      projects: 3,
      skills: 200,
      skillRepos: 1,
      memories: 2_000,
      ragDocs: 25,
      ragStorageBytes: 250 * MB,
      ragStorageBytesPerSeat: 0,
      scriptTools: 3,
      scriptRunsPerMonth: 500,
      scriptRunsPerMonthPerSeat: 0,
      agentTokens: 3,
      agentTokensPerSeat: 0,
      mcpCallsPerMonth: 25_000,
      sessionRetentionDays: 30,
      auditLogRetentionDays: 0,
      maxWorkspaces: 1,
      maxUsers: 1,
    },
    features: {
      workspaceAdminLayer: "none",
      auditLog: false,
      enforcedSkills: false,
      toolApproval: false,
      adminConfiguredRetention: false,
      ssoSaml: false,
    },
  },

  pro: {
    id: "pro",
    name: "Pro",
    // Not sold to new buyers since 2026-12-17; existing (Founding) Pro subscriptions stay honoured.
    // The founder CRM can list it again.
    listed: false,
    audience: "Solo developers and group creators",
    support: "Email, 48h",
    isPaid: true,
    isSelfHosted: false,
    rank: 20,
    pricing: {
      billingInterval: "annual",
      monthlyCents: null,
      annualCents: 2_900,
      perSeat: false,
      minSeats: 1,
      trialDays: 0,
      foundingAnnualCents: 900,
      foundingCap: 500,
    },
    limits: {
      groupsCreated: 10,
      membersPerGroup: 25,
      groupsJoined: null,
      projects: null,
      skills: 5_000,
      skillRepos: 10,
      memories: 50_000,
      ragDocs: 500,
      ragStorageBytes: 5 * GB,
      ragStorageBytesPerSeat: 0,
      scriptTools: 25,
      scriptRunsPerMonth: 10_000,
      scriptRunsPerMonthPerSeat: 0,
      agentTokens: 20,
      agentTokensPerSeat: 0,
      mcpCallsPerMonth: 250_000,
      sessionRetentionDays: 365,
      auditLogRetentionDays: 0,
      maxWorkspaces: 1,
      maxUsers: 1,
    },
    features: {
      workspaceAdminLayer: "none",
      auditLog: false,
      enforcedSkills: false,
      toolApproval: false,
      adminConfiguredRetention: false,
      ssoSaml: false,
    },
  },

  workspace: {
    id: "workspace",
    name: "Team",
    listed: true,
    audience: "Teams whose coding agents share runbooks, decisions and history",
    support: "Email, 24h",
    isPaid: true,
    isSelfHosted: false,
    rank: 30,
    pricing: {
      billingInterval: "monthly_or_annual",
      monthlyCents: 1_000,
      annualCents: 9_600,
      perSeat: true,
      minSeats: 3,
      trialDays: 14,
      foundingPromoCode: "FOUNDING50",
      foundingPromoDiscountPct: 50,
      foundingPromoCap: 20,
    },
    limits: {
      groupsCreated: null,
      membersPerGroup: null,
      groupsJoined: null,
      projects: null,
      skills: null,
      skillRepos: 50,
      memories: 250_000,
      ragDocs: null,
      ragStorageBytes: 10 * GB,
      ragStorageBytesPerSeat: 2 * GB,
      scriptTools: null,
      scriptRunsPerMonth: 0,
      scriptRunsPerMonthPerSeat: 50_000,
      agentTokens: 0,
      agentTokensPerSeat: 10,
      mcpCallsPerMonth: null,
      sessionRetentionDays: null,
      auditLogRetentionDays: 90,
      maxWorkspaces: null,
      maxUsers: null,
    },
    features: {
      workspaceAdminLayer: "full",
      auditLog: true,
      enforcedSkills: true,
      toolApproval: true,
      adminConfiguredRetention: true,
      ssoSaml: false,
    },
  },

  selfhost_community: {
    id: "selfhost_community",
    name: "Self-Hosted Community",
    listed: false,
    audience: "Self-hosted teams up to 10 users",
    support: "Community (GitHub/Discord)",
    isPaid: false,
    isSelfHosted: true,
    rank: 10,
    pricing: {
      billingInterval: "none",
      monthlyCents: 0,
      annualCents: 0,
      perSeat: false,
      minSeats: 1,
      trialDays: 0,
    },
    limits: {
      groupsCreated: null,
      membersPerGroup: null,
      groupsJoined: null,
      projects: null,
      skills: null,
      skillRepos: null,
      memories: null,
      ragDocs: null,
      ragStorageBytes: null,
      ragStorageBytesPerSeat: 0,
      scriptTools: null,
      scriptRunsPerMonth: null,
      scriptRunsPerMonthPerSeat: 0,
      agentTokens: null,
      agentTokensPerSeat: 0,
      mcpCallsPerMonth: null,
      sessionRetentionDays: null,
      auditLogRetentionDays: 0,
      maxWorkspaces: 1,
      maxUsers: 10,
    },
    features: {
      workspaceAdminLayer: "basic",
      auditLog: false,
      enforcedSkills: false,
      toolApproval: false,
      adminConfiguredRetention: true,
      ssoSaml: false,
    },
  },

  selfhost_business: {
    id: "selfhost_business",
    name: "Self-Hosted Business",
    listed: false,
    audience: "Companies running Memonix AI on their own infrastructure",
    support: "Email, 24h",
    isPaid: true,
    isSelfHosted: true,
    rank: 40,
    pricing: {
      billingInterval: "annual",
      monthlyCents: null,
      annualCents: 120_000,
      perSeat: false,
      minSeats: 1,
      includedSeats: 25,
      trialDays: 0,
    },
    limits: {
      groupsCreated: null,
      membersPerGroup: null,
      groupsJoined: null,
      projects: null,
      skills: null,
      skillRepos: null,
      memories: null,
      ragDocs: null,
      ragStorageBytes: null,
      ragStorageBytesPerSeat: 0,
      scriptTools: null,
      scriptRunsPerMonth: null,
      scriptRunsPerMonthPerSeat: 0,
      agentTokens: null,
      agentTokensPerSeat: 0,
      mcpCallsPerMonth: null,
      sessionRetentionDays: null,
      auditLogRetentionDays: null,
      maxWorkspaces: null,
      maxUsers: 25,
    },
    features: {
      workspaceAdminLayer: "full",
      auditLog: true,
      enforcedSkills: true,
      toolApproval: true,
      adminConfiguredRetention: true,
      ssoSaml: false,
    },
  },
};

export const PLAN_LIST: readonly PlanDefinition[] = PlanIdValues.map((id) => PLANS[id]);

// ── Plan overrides from the founder CRM ─────────────────────────────────────
// The code above holds the defaults. The CRM stores overrides (table plan_overrides);
// the server and the web app apply them here, in place, so every `PLANS.x` reader
// (including module-level references such as `const ws = PLANS.workspace`) sees them.

export interface PlanOverride {
  name?: string;
  audience?: string;
  support?: string;
  listed?: boolean;
  paddlePriceIds?: { monthly?: string | null; annual?: string | null };
  pricing?: Partial<Pick<PlanPricing, "monthlyCents" | "annualCents" | "minSeats" | "trialDays">>;
  limits?: Partial<PlanLimits>;
  features?: Partial<PlanFeatures>;
}

export type PlanOverrides = Partial<Record<PlanId, PlanOverride>>;

const nullableCount = z.number().int().min(0).max(1_000_000_000_000).nullable();

export const PlanOverrideSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    audience: z.string().trim().max(160).optional(),
    support: z.string().trim().max(80).optional(),
    listed: z.boolean().optional(),
    paddlePriceIds: z
      .object({
        monthly: z.string().trim().regex(/^pri_[a-z0-9_]+$/).nullable().optional(),
        annual: z.string().trim().regex(/^pri_[a-z0-9_]+$/).nullable().optional(),
      })
      .strict()
      .optional(),
    pricing: z
      .object({
        monthlyCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
        annualCents: z.number().int().min(0).max(100_000_000).optional(),
        minSeats: z.number().int().min(1).max(1000).optional(),
        trialDays: z.number().int().min(0).max(90).optional(),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        groupsCreated: nullableCount.optional(),
        membersPerGroup: nullableCount.optional(),
        projects: nullableCount.optional(),
        skills: nullableCount.optional(),
        skillRepos: nullableCount.optional(),
        memories: nullableCount.optional(),
        ragDocs: nullableCount.optional(),
        ragStorageBytes: nullableCount.optional(),
        ragStorageBytesPerSeat: z.number().int().min(0).optional(),
        scriptTools: nullableCount.optional(),
        scriptRunsPerMonth: nullableCount.optional(),
        agentTokens: nullableCount.optional(),
        mcpCallsPerMonth: nullableCount.optional(),
        sessionRetentionDays: nullableCount.optional(),
        auditLogRetentionDays: nullableCount.optional(),
      })
      .strict()
      .optional(),
    features: z
      .object({
        enforcedSkills: z.boolean().optional(),
        toolApproval: z.boolean().optional(),
        auditLog: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const DEFAULT_PLANS: Record<PlanId, PlanDefinition> = JSON.parse(JSON.stringify(PLANS));

/** Code defaults, untouched by overrides (for the CRM's "reset" and diff view). */
export function getDefaultPlan(planId: PlanId): PlanDefinition {
  return JSON.parse(JSON.stringify(DEFAULT_PLANS[planId]));
}

/** Merge one override onto a copy of a plan definition. */
export function mergePlanOverride(base: PlanDefinition, o: PlanOverride | undefined): PlanDefinition {
  const out: PlanDefinition = JSON.parse(JSON.stringify(base));
  if (!o) return out;
  if (o.name !== undefined) out.name = o.name;
  if (o.audience !== undefined) out.audience = o.audience;
  if (o.support !== undefined) out.support = o.support;
  if (o.listed !== undefined) out.listed = o.listed;
  if (o.paddlePriceIds) out.paddlePriceIds = { ...out.paddlePriceIds, ...o.paddlePriceIds };
  if (o.pricing) Object.assign(out.pricing, o.pricing);
  if (o.limits) Object.assign(out.limits, o.limits);
  if (o.features) Object.assign(out.features, o.features);
  return out;
}

/**
 * Reset every plan to its code default, then apply the overrides. Mutates the existing
 * PLANS entries in place so references held elsewhere stay valid.
 */
export function applyPlanOverrides(overrides: PlanOverrides): void {
  for (const id of PlanIdValues) {
    const merged = mergePlanOverride(DEFAULT_PLANS[id], overrides[id]);
    const target = PLANS[id] as unknown as Record<string, unknown>;
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, merged);
  }
}

export interface SubscriptionRecord {
  id: string;
  subjectType: SubscriptionSubjectType;
  subjectId: string;
  plan: PlanId;
  status: SubscriptionStatus;
  source: SubscriptionSource;
  seats: number;
  paddleSubscriptionId: string | null;
  paddleCustomerId: string | null;
  paddlePriceId: string | null;
  couponId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  trialEnd: string | null;
  canceledAt: string | null;
  pastDueSince: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface EffectivePlan {
  planId: PlanId;
  plan: PlanDefinition;
  seats: number;
  limits: ResolvedPlanLimits;
  features: PlanFeatures;
  subscription: SubscriptionRecord | null;
  status: SubscriptionStatus | "free";
  source: SubscriptionSource | "default";
  isTrial: boolean;
  isPastDue: boolean;
  /** True when a paid/grant subscription ended or exceeded past_due grace; writes over Free limits are blocked, reads stay allowed. */
  readOnlyOverLimit: boolean;
  /** True when the subscription is canceled but remains active until periodEnd. */
  cancelAtPeriodEnd: boolean;
  periodEnd: string | null;
  trialEnd: string | null;
}

export function getPlan(planId: PlanId): PlanDefinition {
  return PLANS[planId];
}

export function isUnlimited(limit: number | null): limit is null {
  return limit === null;
}

function resolveSeatedLimit(base: number | null, perSeat: number, seats: number): number | null {
  if (base === null) return null;
  return base + perSeat * seats;
}

/**
 * Compute concrete numeric limits for a plan given a seat count.
 */
export function resolvePlanLimits(planId: PlanId, requestedSeats = 1): ResolvedPlanLimits {
  const def = PLANS[planId];
  const minSeats = def.pricing.minSeats;
  const seats = Math.max(minSeats, Math.floor(Number.isFinite(requestedSeats) ? requestedSeats : minSeats));
  const l = def.limits;

  const maxUsers =
    planId === "workspace"
      ? seats
      : planId === "selfhost_business"
        ? Math.max(l.maxUsers ?? 25, seats)
        : l.maxUsers;

  return {
    seats,
    groupsCreated: l.groupsCreated,
    membersPerGroup: l.membersPerGroup,
    groupsJoined: l.groupsJoined,
    projects: l.projects,
    skills: l.skills,
    skillRepos: l.skillRepos,
    memories: l.memories,
    ragDocs: l.ragDocs,
    ragStorageBytes: resolveSeatedLimit(l.ragStorageBytes, l.ragStorageBytesPerSeat, seats),
    scriptTools: l.scriptTools,
    scriptRunsPerMonth: resolveSeatedLimit(l.scriptRunsPerMonth, l.scriptRunsPerMonthPerSeat, seats),
    agentTokens: resolveSeatedLimit(l.agentTokens, l.agentTokensPerSeat, seats),
    mcpCallsPerMonth: l.mcpCallsPerMonth,
    sessionRetentionDays: l.sessionRetentionDays,
    auditLogRetentionDays: l.auditLogRetentionDays,
    maxWorkspaces: l.maxWorkspaces,
    maxUsers,
  };
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function isPaidSource(source: SubscriptionSource): boolean {
  return source === "paddle" || source === "license";
}

interface EvaluatedSubscription {
  sub: SubscriptionRecord;
  active: boolean;
  isTrial: boolean;
  isPastDue: boolean;
  cancelAtPeriodEnd: boolean;
  downgradedReadOnly: boolean;
}

function evaluateSubscription(
  sub: SubscriptionRecord,
  nowMs: number,
  gracePeriodMs: number,
): EvaluatedSubscription {
  const periodEndMs = parseIsoMs(sub.periodEnd);
  const trialEndMs = parseIsoMs(sub.trialEnd);

  switch (sub.status) {
    case "active": {
      const withinPeriod = periodEndMs === null || periodEndMs > nowMs;
      return {
        sub,
        active: withinPeriod,
        isTrial: false,
        isPastDue: false,
        cancelAtPeriodEnd: false,
        downgradedReadOnly: !withinPeriod && PLANS[sub.plan].isPaid,
      };
    }

    case "trialing": {
      const effectiveEnd = trialEndMs ?? periodEndMs;
      const withinTrial = effectiveEnd === null || effectiveEnd > nowMs;
      return {
        sub,
        active: withinTrial,
        isTrial: withinTrial,
        isPastDue: false,
        cancelAtPeriodEnd: false,
        downgradedReadOnly: !withinTrial && PLANS[sub.plan].isPaid,
      };
    }

    case "past_due": {
      const pastDueStart =
        parseIsoMs(sub.pastDueSince) ??
        parseIsoMs(sub.periodEnd) ??
        parseIsoMs(sub.updatedAt) ??
        nowMs;
      const withinGrace = pastDueStart + gracePeriodMs > nowMs;
      return {
        sub,
        active: withinGrace,
        isTrial: false,
        isPastDue: true,
        cancelAtPeriodEnd: false,
        downgradedReadOnly: !withinGrace,
      };
    }

    case "canceled": {
      const withinPaidPeriod = periodEndMs !== null && periodEndMs > nowMs;
      return {
        sub,
        active: withinPaidPeriod,
        isTrial: false,
        isPastDue: false,
        cancelAtPeriodEnd: withinPaidPeriod,
        downgradedReadOnly: !withinPaidPeriod && PLANS[sub.plan].isPaid,
      };
    }

    case "paused":
    case "expired":
    default:
      return {
        sub,
        active: false,
        isTrial: false,
        isPastDue: false,
        cancelAtPeriodEnd: false,
        downgradedReadOnly: PLANS[sub.plan].isPaid,
      };
  }
}

export interface ComputeEffectivePlanOptions {
  now?: Date;
  selfHosted?: boolean;
  gracePeriodDays?: number;
}

export const PlanLimitResourceValues = [
  "groups_created",
  "members_per_group",
  "projects",
  "skills",
  "memories",
  "rag_docs",
  "rag_storage_bytes",
  "script_tools",
  "agent_tokens",
  "workspaces",
  "workspace_seats",
  "mcp_calls_per_month",
  "script_runs_per_month",
] as const;

export type PlanLimitResource = (typeof PlanLimitResourceValues)[number];

export interface PlanLimitErrorPayload {
  error: string;
  code: "PLAN_LIMIT_EXCEEDED";
  resource: PlanLimitResource;
  plan: PlanId;
  limit: number;
  used: number;
  upgradeUrl: string;
}

/**
 * Meter keys shown in Settings and the Workspace overview (MNX-020, §1).
 * Intentionally excludes LLM usage (no LLM in v1).
 */
export const UsageMeterKeyValues = [
  "groups_created",
  "skills",
  "skill_repos",
  "memories",
  "rag_docs",
  "rag_storage_bytes",
  "script_tools",
  "script_runs_per_month",
  "mcp_calls_per_month",
] as const;

export type UsageMeterKey = (typeof UsageMeterKeyValues)[number];
export type UsageMeterUnit = "count" | "bytes";
export type UsageMeterStatus = "ok" | "warning" | "limit" | "unlimited";

export interface UsageMeterItem {
  key: UsageMeterKey;
  label: string;
  used: number;
  limit: number | null;
  unit: UsageMeterUnit;
  /** Percentage of limit consumed (rounded to 1 decimal place), or null when unlimited. */
  percent: number | null;
  status: UsageMeterStatus;
  /** Calendar month (`YYYY-MM`) for monthly counters, or null for cumulative/storage counters. */
  period: string | null;
  /** True for soft caps where reads keep working and only writes pause at 100%. */
  softCap?: boolean;
}

export interface UsageSummaryResponse {
  scope: "user" | "workspace";
  month: string;
  workspaceId: string | null;
  workspaceName: string | null;
  plan: EffectivePlan;
  upgradeUrl: string;
  meters: UsageMeterItem[];
  overallStatus: "ok" | "warning" | "limit";
}

export function computeUsageMeter(
  input: Omit<UsageMeterItem, "percent" | "status">,
): UsageMeterItem {
  if (input.limit === null) {
    return { ...input, percent: null, status: "unlimited" };
  }
  if (input.limit <= 0) {
    const status: UsageMeterStatus = input.used > 0 ? "limit" : "ok";
    return { ...input, percent: input.used > 0 ? 100 : 0, status };
  }
  const ratio = input.used / input.limit;
  const percent = Math.round(ratio * 1000) / 10;
  let status: UsageMeterStatus = "ok";
  if (ratio >= 1) {
    status = "limit";
  } else if (ratio >= SOFT_LIMIT_WARNING_RATIO) {
    status = "warning";
  }
  return { ...input, percent, status };
}

/**
 * Pure effective-plan resolver given a set of subscriptions for a user and/or workspace.
 *
 * Rules (plans/launch-plan.md §1, §2, §4b):
 * - Paid subscriptions (`paddle` / `license`) beat grants/trials of the same or lower tier.
 * - Higher plan rank wins among active subscriptions (`selfhost_business` > `workspace` > `pro` > `selfhost_community` > `free`).
 * - `past_due` stays on the paid plan during the 14-day grace window (`isPastDue = true`), then drops to default with `readOnlyOverLimit = true`.
 * - `canceled` stays active until `periodEnd` (`cancelAtPeriodEnd = true`), then drops to default.
 * - Self-hosted instances default to `selfhost_community` instead of `free`.
 */
export function computeEffectivePlan(
  subscriptions: readonly SubscriptionRecord[],
  options: ComputeEffectivePlanOptions = {},
): EffectivePlan {
  const nowMs = (options.now ?? new Date()).getTime();
  const graceDays = options.gracePeriodDays ?? PAST_DUE_GRACE_DAYS;
  const gracePeriodMs = graceDays * 24 * 60 * 60 * 1000;
  const defaultPlanId: PlanId = options.selfHosted ? "selfhost_community" : "free";

  const evaluated = subscriptions.map((s) => evaluateSubscription(s, nowMs, gracePeriodMs));
  const activeOnes = evaluated.filter((e) => e.active);

  if (activeOnes.length > 0) {
    activeOnes.sort((a, b) => {
      // 1. Higher plan rank wins (selfhost_business > workspace > pro > selfhost_community > free).
      const rankDiff = PLANS[b.sub.plan].rank - PLANS[a.sub.plan].rank;
      if (rankDiff !== 0) return rankDiff;

      // 2. At the same tier, a paid subscription always beats a grant or trial (§4b).
      const aPaid = isPaidSource(a.sub.source) ? 1 : 0;
      const bPaid = isPaidSource(b.sub.source) ? 1 : 0;
      if (aPaid !== bPaid) return bPaid - aPaid;

      // 3. More seats wins.
      if (b.sub.seats !== a.sub.seats) return b.sub.seats - a.sub.seats;

      // 4. Most recently updated wins.
      const bUpdated = parseIsoMs(b.sub.updatedAt) ?? 0;
      const aUpdated = parseIsoMs(a.sub.updatedAt) ?? 0;
      return bUpdated - aUpdated;
    });

    const winner = activeOnes[0];
    const planDef = PLANS[winner.sub.plan];
    const limits = resolvePlanLimits(winner.sub.plan, winner.sub.seats);

    return {
      planId: winner.sub.plan,
      plan: planDef,
      seats: limits.seats,
      limits,
      features: planDef.features,
      subscription: winner.sub,
      status: winner.sub.status,
      source: winner.sub.source,
      isTrial: winner.isTrial,
      isPastDue: winner.isPastDue,
      readOnlyOverLimit: false,
      cancelAtPeriodEnd: winner.cancelAtPeriodEnd,
      periodEnd: winner.sub.periodEnd,
      trialEnd: winner.sub.trialEnd,
    };
  }

  // No active subscription — fall back to Free (or Self-Hosted Community).
  const hadPastDue = evaluated.some((e) => e.isPastDue);
  const readOnlyOverLimit = evaluated.some((e) => e.downgradedReadOnly);
  const latestInactive = evaluated
    .slice()
    .sort((a, b) => (parseIsoMs(b.sub.updatedAt) ?? 0) - (parseIsoMs(a.sub.updatedAt) ?? 0))[0];

  const defaultPlan = PLANS[defaultPlanId];
  const defaultLimits = resolvePlanLimits(defaultPlanId, 1);

  return {
    planId: defaultPlanId,
    plan: defaultPlan,
    seats: defaultLimits.seats,
    limits: defaultLimits,
    features: defaultPlan.features,
    subscription: latestInactive?.sub ?? null,
    status: latestInactive ? latestInactive.sub.status : "free",
    source: latestInactive ? latestInactive.sub.source : "default",
    isTrial: false,
    isPastDue: hadPastDue,
    readOnlyOverLimit,
    cancelAtPeriodEnd: false,
    periodEnd: latestInactive?.sub.periodEnd ?? null,
    trialEnd: latestInactive?.sub.trialEnd ?? null,
  };
}

/**
 * Estimate monthly recurring revenue in USD cents (unrounded float) for a single
 * subscription row. Excludes trials, comped grant codes, and free plans.
 * Callers sum across subscriptions and round MRR / ARR at the aggregate level so
 * annual plans (e.g. $29/yr Pro, $9/yr Founding Pro) preserve exact ARR.
 */
const LEGACY_TEAM_MONTHLY_CENTS = 500;
const LEGACY_TEAM_ANNUAL_CENTS = 4_800;

export function estimateSubscriptionMonthlyCents(
  sub: Pick<SubscriptionRecord, "plan" | "source" | "seats" | "metadata">,
): number {
  if (sub.source === "grant" || sub.source === "trial") {
    return 0;
  }

  const meta = (sub.metadata ?? {}) as Record<string, unknown>;
  if (typeof meta.mrrCents === "number" && Number.isFinite(meta.mrrCents) && meta.mrrCents >= 0) {
    return meta.mrrCents;
  }

  if (sub.source === "manual") {
    return 0;
  }

  const def = PLANS[sub.plan];
  if (!def || !def.isPaid) {
    return 0;
  }

  let monthlyCents: number;
  if (sub.plan === "pro") {
    const isFounding = meta.founding === true || meta.founding === "true";
    const annual = isFounding
      ? (def.pricing.foundingAnnualCents ?? def.pricing.annualCents)
      : def.pricing.annualCents;
    monthlyCents = annual / 12;
  } else if (sub.plan === "workspace") {
    const seats = Math.max(1, Number.isFinite(sub.seats) ? sub.seats : def.pricing.minSeats);
    const billingCycle = meta.billingCycle as { interval?: string } | null | undefined;
    const isAnnual = billingCycle?.interval === "year";
    // The price the subscriber actually bought (webhooks store it since 2026-12-17). Older rows
    // were all bought at the launch price, $5/seat/mo or $48/seat/yr, before the CRM could change it.
    const unit =
      typeof meta.unitPriceCents === "number" && Number.isFinite(meta.unitPriceCents)
        ? meta.unitPriceCents
        : isAnnual
          ? LEGACY_TEAM_ANNUAL_CENTS
          : LEGACY_TEAM_MONTHLY_CENTS;
    const perSeatMonthly = isAnnual ? unit / 12 : unit;
    monthlyCents = perSeatMonthly * seats;
  } else {
    monthlyCents = def.pricing.annualCents / 12;
  }

  if (
    typeof meta.discountPct === "number" &&
    Number.isFinite(meta.discountPct) &&
    meta.discountPct > 0 &&
    meta.discountPct <= 100
  ) {
    monthlyCents *= 1 - meta.discountPct / 100;
  }

  return monthlyCents;
}
