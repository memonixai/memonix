import { z } from "zod";
import type {
  PlanId,
  SubscriptionRecord,
  SubscriptionSource,
  SubscriptionStatus,
  SubscriptionSubjectType,
} from "./plans.js";

export const MemoryScopeSchema = z.enum(["private", "project", "team", "workspace", "org"]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const SearchScopeSchema = z.enum(["all", "private", "project", "team", "workspace", "org"]);
export type SearchScope = z.infer<typeof SearchScopeSchema>;

/**
 * Scope as callers may send it. The UI calls a team a "Group", so "group" is accepted as an
 * alias and stored as "team" (MNX-086). Use these for request input; stored values stay "team".
 */
const SCOPE_DESCRIPTION =
  "private (only you), project, group (a set of people in the workspace; 'team' is the old name and still works), workspace, or org";
export const MemoryScopeInputSchema = z
  .enum(["private", "project", "group", "team", "workspace", "org"])
  .transform((s): MemoryScope => (s === "group" ? "team" : s))
  .describe(SCOPE_DESCRIPTION);
export const SearchScopeInputSchema = z
  .enum(["all", "private", "project", "group", "team", "workspace", "org"])
  .transform((s): SearchScope => (s === "group" ? "team" : s))
  .describe(`all, or one of: ${SCOPE_DESCRIPTION}`);

export const MemoryKindSchema = z.enum(["fact", "decision", "gotcha", "preference"]);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const DocTierSchema = z.enum(["core", "spec", "code", "runbook", "reference"]);
export type DocTier = z.infer<typeof DocTierSchema>;

export const ToolKindSchema = z.enum(["mcp_server", "integration"]);
export type ToolKind = z.infer<typeof ToolKindSchema>;

export const ToolTransportSchema = z.enum(["http", "sse", "stdio", "webhook", "custom"]);
export type ToolTransport = z.infer<typeof ToolTransportSchema>;

export const ToolScriptRuntimeSchema = z.enum(["uv", "python", "node", "tsx", "bash"]);
export type ToolScriptRuntime = z.infer<typeof ToolScriptRuntimeSchema>;

export const HarnessSchema = z.enum([
  "claude-code",
  "codex",
  "antigravity",
  "gemini-cli",
  "cursor",
  "windsurf",
  "other",
]);
export type HarnessType = z.infer<typeof HarnessSchema>;

export interface UserPrincipal {
  userId: string;
  orgId: string;
  email: string;
  name: string;
  role: "admin" | "member";
  isInstanceAdmin: boolean;
  teamIds: string[];
  projectIds: string[];
  /** Workspaces the user can read (memberships, plus every org workspace for org admins). */
  workspaceIds: string[];
  /** Workspaces where the user holds the explicit owner role (billing, delete, ownership transfer). */
  ownerWorkspaceIds: string[];
  /** Workspaces the user administers (owner or admin workspace role, or org admin). */
  adminWorkspaceIds: string[];
  /** Workspaces where the user has read-only viewer access. */
  viewerWorkspaceIds: string[];
  /** Effective role per accessible workspace ID. */
  workspaceRoles: Record<string, WorkspaceRole>;
  defaultTeamId: string | null;
  defaultProjectId: string | null;
  defaultWorkspaceId: string | null;
  /**
   * Set when the request is locked to one workspace (an API key created for a joined
   * workspace, or a dashboard session that picked one). Every read and write is then
   * confined to that workspace: rows tagged with it, or untagged rows of its organization.
   */
  lockedWorkspaceId?: string | null;
  /** Organization that owns `lockedWorkspaceId`. */
  lockedOrgId?: string | null;
}

export interface MemberSummary {
  userId: string;
  name: string;
  email: string;
  role: string;
}

export interface ProjectSummary {
  id: string;
  orgId: string;
  teamId: string | null;
  slug: string;
  name: string;
  repoUrl: string | null;
  description: string | null;
  members?: MemberSummary[];
  createdAt: string;
}

export interface TeamSummary {
  id: string;
  orgId: string;
  workspaceId?: string | null;
  slug: string;
  name: string;
  memberCount: number;
  members?: MemberSummary[];
  createdAt: string;
}

export const WorkspaceRoleSchema = z.enum(["owner", "admin", "member", "viewer"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

export const WorkspaceDefaultRoleSchema = z.enum(["member", "viewer"]);
export type WorkspaceDefaultRole = z.infer<typeof WorkspaceDefaultRoleSchema>;

export interface WorkspaceSummary {
  id: string;
  orgId: string;
  slug: string;
  name: string;
  description: string | null;
  /** Default role assigned to newly auto-joined / invited members when unspecified. */
  defaultRole?: WorkspaceDefaultRole;
  /** The caller's effective role in this workspace. */
  role: WorkspaceRole;
  memberCount: number;
  /** Only populated for workspace admins. */
  members?: MemberSummary[];
  createdAt: string;
}

export const WorkspaceStatsWindowSchema = z.enum(["7d", "30d", "90d"]);
export type WorkspaceStatsWindow = z.infer<typeof WorkspaceStatsWindowSchema>;

export interface WorkspaceStats {
  workspaceId: string;
  window: WorkspaceStatsWindow;
  generatedAt: string;
  totals: {
    members: number;
    admins: number;
    activeMembers: number;
    sessions: number;
    sessionsInWindow: number;
    skills: number;
    memories: number;
    documents: number;
    tools: number;
    mcpCallsInWindow: number;
  };
  harnessBreakdown: Array<{ harness: string; sessions: number }>;
  daily: Array<{ day: string; sessions: number; mcpCalls: number }>;
  memberActivity: Array<{
    userId: string;
    name: string;
    email: string;
    role: WorkspaceRole;
    sessions: number;
    sessionsInWindow: number;
    mcpCallsInWindow: number;
    lastSessionAt: string | null;
  }>;
  skillAdoption: Array<{
    skillId: string;
    name: string;
    slug: string;
    disabledBy: number;
  }>;
}

export interface WorkspaceSessionRecord extends Omit<ConversationRecord, "transcript"> {
  ownerName: string;
  ownerEmail: string;
  transcript?: string;
}

export interface SkillRecord {
  id: string;
  orgId: string;
  teamId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  ownerId: string;
  scope: MemoryScope;
  name: string;
  slug: string;
  description: string;
  content: string;
  harnessTags: string[];
  tags: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
  /** True when the caller has turned this skill off for their own use (hidden from MCP). */
  disabled?: boolean;
}

export interface SkillVersionRecord {
  id: string;
  skillId: string;
  version: number;
  content: string;
  changelog: string | null;
  authorId: string;
  createdAt: string;
}

export interface SkillFileRecord {
  id: string;
  skillId: string;
  path: string;
  content: string;
  mimeType: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRecord {
  id: string;
  orgId: string;
  teamId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  ownerId: string;
  scope: MemoryScope;
  title: string;
  sourceUri: string | null;
  tier: DocTier;
  mimeType: string;
  chunkCount: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface DocSearchHit {
  chunkId: string;
  documentId: string;
  title: string;
  sourceUri: string | null;
  tier: DocTier;
  scope: MemoryScope;
  projectId: string | null;
  heading: string | null;
  chunkIndex: number;
  content: string;
  score: number;
  lexicalScore: number;
  vectorScore: number;
}

export interface MemoryRecord {
  id: string;
  orgId: string;
  teamId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  ownerId: string;
  scope: MemoryScope;
  kind: MemoryKind;
  harness: HarnessType | null;
  content: string;
  tags: string[];
  sourceConversationId: string | null;
  redacted: boolean;
  createdAt: string;
  updatedAt: string;
  /** Set when the memory is soft-deleted (only listed with `deleted: true`). */
  deletedAt?: string | null;
  score?: number;
}

export interface ConversationRecord {
  id: string;
  orgId: string;
  teamId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  ownerId: string;
  scope: MemoryScope;
  sessionId: string;
  harness: HarnessType;
  title: string;
  summary: string;
  transcript: string;
  redacted: boolean;
  distilledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  /** Set when the key works on this workspace only (users who belong to several). */
  workspaceId?: string | null;
  workspaceName?: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ToolRecord {
  id: string;
  orgId: string;
  teamId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  ownerId: string;
  scope: MemoryScope;
  name: string;
  slug: string;
  description: string;
  kind: ToolKind;
  transport: ToolTransport;
  endpoint: string | null;
  command: string | null;
  args: string[];
  scriptFilename: string | null;
  scriptRuntime: ToolScriptRuntime | null;
  scriptContent: string | null;
  headers: Record<string, string>;
  env: Record<string, string>;
  config: Record<string, unknown>;
  enabled: boolean;
  tags: string[];
  redacted: boolean;
  approvedAt?: string | null;
  approvedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const AdminDashboardWindowSchema = z.enum(["24h", "7d", "30d"]);
export type AdminDashboardWindow = z.infer<typeof AdminDashboardWindowSchema>;

export interface FounderCrmKpis {
  /** Monthly recurring revenue in USD cents (excludes trials and comped grants). */
  mrrCents: number;
  /** Annual recurring revenue in USD cents (rounded from exact annual revenue). */
  arrCents: number;
  /** Churned MRR in USD cents from paid subscriptions canceled/expired in the last 30 days. */
  churnedMrr30dCents: number;
  /** Paid subscriptions canceled/expired in the last 30 days. */
  churnedCount30d: number;
  /** Active paying customers broken down by paid plan (excludes trials and comped grants). */
  payingCustomers: {
    total: number;
    pro: number;
    proFounding: number;
    workspace: number;
    workspaceSeats: number;
    selfhostBusiness: number;
  };
  /** Active comped (grant) paid-plan subscriptions (excluded from MRR). */
  compedCustomers: number;
  /** Active trials and trial-to-paid conversion metrics. */
  trials: {
    active: number;
    total: number;
    converted: number;
    conversionRatePct: number | null;
  };
  /** Rolling signup counts for 1d (24h), 7d, and 30d. */
  signups: {
    last1d: number;
    last7d: number;
    last30d: number;
  };
  /** 30-day signup cohort activation: first MCP call within 24h of signing up. */
  activation: {
    cohort30d: number;
    activatedWithin24h: number;
    ratePct: number | null;
  };
  /** Distinct users making MCP calls (route_group = 'mcp'). */
  mcpActiveUsers: {
    dau: number;
    wau: number;
    mau: number;
    wauMauRatioPct: number | null;
  };
}

/** Activation funnel steps (MNX-044), in funnel order. Each is recorded once per user. */
export const ACTIVATION_EVENTS = [
  "signup",
  "verified",
  "token_created",
  "first_mcp_call",
  "first_memory_saved",
  "invited_member",
  "upgraded",
] as const;
export type ActivationEvent = (typeof ACTIVATION_EVENTS)[number];

export interface ActivationFunnelStep {
  event: ActivationEvent;
  label: string;
  /** Users of the cohort who reached this step (at any time so far). */
  users: number;
  /** Share of the cohort's signups, 0–100 with one decimal; null when there are no signups. */
  pctOfSignups: number | null;
  /** Conversion from the previous step, 0–100 with one decimal; null for the first step. */
  pctOfPrevious: number | null;
}

/** Signup cohort of the dashboard window, followed through each activation step. */
export interface ActivationFunnel {
  landingViews: number;
  ctaClicks: number;
  steps: ActivationFunnelStep[];
}

export interface AdminOverviewResponse {
  window: AdminDashboardWindow;
  generatedAt: string;
  kpis: FounderCrmKpis;
  activationFunnel: ActivationFunnel;
  system: {
    driver: string;
    uptimeSeconds: number;
    nodeVersion: string;
    memoryRssMb: number;
    memoryHeapUsedMb: number;
    embeddingProvider: string;
    totalDbRows: number;
  };
  users: {
    total: number;
    admins: number;
    newInWindow: number;
    dau: number;
    wau: number;
    mau: number;
    activeTokens: number;
    totalTokens: number;
    organizations: number;
    teams: number;
    projects: number;
  };
  requests: {
    total: number;
    mcpRequests: number;
    apiRequests: number;
    publicRequests: number;
    errorCount4xx: number;
    errorCount5xx: number;
    successRate: number;
    avgLatencyMs: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    p99LatencyMs: number;
  };
  content: {
    skills: number;
    documents: number;
    documentChunks: number;
    conversations: number;
    memories: number;
    tools: number;
  };
  funnel: {
    landingViews: number;
    ctaClicks: number;
    signups: number;
    usersWithTokens: number;
    usersWithMcpCalls: number;
  };
  timeseries: Array<{
    bucket: string;
    label: string;
    total: number;
    mcp: number;
    api: number;
    errors: number;
    avgLatencyMs: number;
  }>;
  topEndpoints: Array<{
    method: string;
    path: string;
    routeGroup: string;
    count: number;
    errorCount: number;
    avgLatencyMs: number;
  }>;
  topMcpTools: Array<{
    tool: string;
    count: number;
    errorCount: number;
    avgLatencyMs: number;
  }>;
  harnessBreakdown: Array<{
    harness: string;
    sessions: number;
    memories: number;
    total: number;
  }>;
  aiCrawlers: Array<{
    botName: string;
    hits: number;
    paths: string[];
    lastSeenAt: string;
  }>;
  recentErrors: Array<{
    id: string;
    method: string;
    path: string;
    statusCode: number;
    durationMs: number;
    mcpTool: string | null;
    createdAt: string;
  }>;
  userDirectory: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
    createdAt: string;
    tokenCount: number;
    requestCount: number;
    lastActiveAt: string | null;
  }>;
  selfHostInquiries: SelfHostInquiryRecord[];
  instanceAdmins: InstanceAdminRecord[];
}

export interface InstanceAdminRecord {
  email: string;
  isPersistent: boolean;
  addedBy: string | null;
  createdAt: string;
  registeredUserId: string | null;
  registeredUserName: string | null;
}

export interface SelfHostInquiryRecord {
  id: string;
  name: string;
  email: string;
  company: string;
  teamSize: string;
  deploymentTarget: string;
  notes: string;
  notifiedTo: string;
  deliveryStatus: string;
  createdAt: string;
}

export const InviteTargetTypeSchema = z.enum(["workspace", "team"]);
export type InviteTargetType = z.infer<typeof InviteTargetTypeSchema>;

export const InviteStatusSchema = z.enum([
  "pending",
  "pending_approval",
  "accepted",
  "revoked",
  "rejected",
  "expired",
]);
export type InviteStatus = z.infer<typeof InviteStatusSchema>;

export const InviteWhoCanInviteSchema = z.enum(["admins_only", "members"]);
export type InviteWhoCanInvite = z.infer<typeof InviteWhoCanInviteSchema>;

export interface WorkspaceInvitePolicy {
  allowedDomains: string[];
  allowedEmails: string[];
  whoCanInvite: InviteWhoCanInvite;
  requireApproval: boolean;
  autoJoinVerifiedDomains: boolean;
}

export interface WorkspaceInviteRecord {
  id: string;
  orgId: string;
  targetType: InviteTargetType;
  workspaceId: string | null;
  teamId: string | null;
  targetName: string;
  email: string;
  role: WorkspaceRole;
  status: InviteStatus;
  invitedBy: string | null;
  inviterName: string | null;
  inviterEmail: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface InvitePreview {
  id: string;
  targetType: InviteTargetType;
  workspaceId: string | null;
  teamId: string | null;
  targetName: string;
  email: string;
  role: WorkspaceRole;
  inviterName: string;
  status: InviteStatus;
  expiresAt: string;
  accountExists: boolean;
}

export const AuditActionValues = [
  "member.added",
  "member.role_changed",
  "member.removed",
  "member.account_deleted",
  "team.member_added",
  "team.member_removed",
  "project.member_added",
  "project.member_removed",
  "workspace.created",
  "workspace.updated",
  "workspace.deleted",
  "workspace.ownership_transferred",
  "workspace.invite_policy_updated",
  "workspace.retention_updated",
  "member.auto_joined",
  "invite.created",
  "invite.approved",
  "invite.rejected",
  "invite.revoked",
  "invite.resent",
  "invite.accepted",
  "token.created",
  "token.revoked",
  "skill.deleted",
  "skill.retracted",
  "skill_file.deleted",
  "memory.deleted",
  "memory.updated",
  "memory.restored",
  "memory.retracted",
  "document.deleted",
  "document.retracted",
  "tool.deleted",
  "tool.approved",
  "tool.approval_revoked",
  "billing.subscription_created",
  "billing.subscription_updated",
  "billing.subscription_canceled",
  "billing.plan_changed",
  "billing.seats_changed",
  "billing.payment_failed",
  "billing.coupon_applied",
  "admin.user_trial_extended",
  "admin.user_plan_comped",
  "admin.user_suspended",
  "admin.user_unsuspended",
  "admin.user_verification_resent",
  "admin.coupon_created",
  "admin.coupon_revoked",
  "admin.coupon_emailed",
  "admin.coupon_grant_ended",
  "coupon.redeemed",
] as const;

export type KnownAuditAction = (typeof AuditActionValues)[number];
export type AuditAction = KnownAuditAction | (string & {});

export interface AuditLogRecord {
  id: string;
  orgId: string;
  workspaceId: string | null;
  actorUserId: string | null;
  actorEmail: string | null;
  action: AuditAction;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditLogListResponse {
  events: AuditLogRecord[];
  total: number;
  limit: number;
  offset: number;
}

export const UsageCategoryValues = ["mcp", "llm", "embedding", "script", "other"] as const;
export type UsageCategory = (typeof UsageCategoryValues)[number];

export interface UsageLedgerRecord {
  id: string;
  orgId: string | null;
  workspaceId: string | null;
  userId: string | null;
  tokenId: string | null;
  op: string;
  category: UsageCategory;
  tokensIn: number;
  tokensOut: number;
  bytes: number;
  estCost: number;
  durationMs: number | null;
  status: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface MonthlyUsageOpBreakdown {
  op: string;
  category: UsageCategory;
  calls: number;
  tokensIn: number;
  tokensOut: number;
  bytes: number;
  estCost: number;
  errorCalls: number;
}

export interface MonthlyUsageCounters {
  month: string;
  periodStart: string;
  periodEnd: string;
  totalCalls: number;
  mcpCalls: number;
  llmCalls: number;
  embeddingCalls: number;
  scriptRuns: number;
  tokensIn: number;
  tokensOut: number;
  bytes: number;
  estCost: number;
  embeddingEstCost: number;
  llmEstCost: number;
  errorCalls: number;
  byOp: MonthlyUsageOpBreakdown[];
}

export const UserLifecycleStageValues = [
  "signed_up",
  "verified",
  "connected_agent",
  "active",
  "paying",
  "churned",
] as const;
export type UserLifecycleStage = (typeof UserLifecycleStageValues)[number];

export type AdminCrmUsersSortBy =
  | "signupDate"
  | "lastSeen"
  | "name"
  | "email"
  | "plan"
  | "mcpCalls30d"
  | "contentCount"
  | "lifecycleStage";

export type AdminCrmWorkspacesSortBy =
  | "name"
  | "owner"
  | "plan"
  | "seatsUsed"
  | "seatsPurchased"
  | "mrrCents"
  | "healthScorePct"
  | "mcpCalls30d"
  | "createdAt";

export type AdminCrmSortDir = "asc" | "desc";

export interface AdminCrmUserWorkspaceRef {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface AdminCrmUserRow {
  id: string;
  name: string;
  email: string;
  role: "admin" | "member";
  plan: PlanId;
  planStatus: SubscriptionStatus | null;
  planSource: SubscriptionSource | null;
  trialEnd: string | null;
  periodEnd: string | null;
  isComped: boolean;
  signupDate: string;
  lastSeen: string | null;
  verified: boolean;
  emailVerifiedAt: string | null;
  suspended: boolean;
  suspendedAt: string | null;
  suspendedReason: string | null;
  mcpCalls30d: number;
  totalRequests30d: number;
  memoriesCount: number;
  skillsCount: number;
  documentsCount: number;
  conversationsCount: number;
  contentCount: number;
  workspacesCount: number;
  workspaces: AdminCrmUserWorkspaceRef[];
  referrer: string | null;
  lifecycleStage: UserLifecycleStage;
}

export interface AdminCrmUsersResponse {
  users: AdminCrmUserRow[];
  total: number;
  stageCounts: Record<UserLifecycleStage, number>;
}

export type WorkspaceHealthStatus = "healthy" | "at_risk" | "inactive";

export interface AdminCrmWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  ownerId: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  plan: PlanId;
  planStatus: SubscriptionStatus | null;
  planSource: SubscriptionSource | null;
  isComped: boolean;
  seatsUsed: number;
  seatsPurchased: number;
  mrrCents: number;
  activeMembers30d: number;
  healthScorePct: number;
  healthStatus: WorkspaceHealthStatus;
  mcpCalls30d: number;
  memoriesCount: number;
  skillsCount: number;
  documentsCount: number;
  createdAt: string;
  lastActivityAt: string | null;
}

export interface AdminCrmWorkspacesResponse {
  workspaces: AdminCrmWorkspaceRow[];
  total: number;
  summary: {
    totalWorkspaces: number;
    totalSeatsUsed: number;
    totalSeatsPurchased: number;
    totalMrrCents: number;
    avgHealthScorePct: number;
  };
}

export interface AdminCrmExtendTrialRequest {
  days: number;
  plan?: "pro" | "workspace";
  note?: string;
}

export interface AdminCrmCompPlanRequest {
  plan: "pro" | "workspace";
  durationMonths?: number | null;
  seats?: number;
  workspaceId?: string;
  note?: string;
}

export interface AdminCrmSuspendUserRequest {
  suspended: boolean;
  reason?: string;
}

// ── Coupons: grant codes (100% off) and percentage discount codes (1–99% off) (MNX-068, plan §4b) ──

/** `pro` grants/discounts a personal plan; `workspace` upgrades/discounts a workspace the redeemer owns. */
export type CouponPlan = "pro" | "workspace";
export type CouponStatus = "active" | "expired" | "revoked" | "used_up";
export type CouponRedemptionStatus = "active" | "ended";

export interface CouponRecord {
  id: string;
  code: string;
  plan: CouponPlan;
  /** Percentage discount (1–100). 100 = free in-app grant; <100 = percentage off at Paddle checkout. */
  discountPercent: number;
  /** Paddle discount ID (`dsc_…`) synced for <100% coupons, or null for 100% grants / unsynced. */
  paddleDiscountId: string | null;
  /** Seats granted to the workspace (always 1 for `pro`). */
  seats: number;
  /** Membership length per redemption; null = lifetime. */
  durationMonths: number | null;
  maxRedemptions: number;
  redemptionCount: number;
  /** Last day the code can be redeemed; null = never expires. */
  expiresAt: string | null;
  /** Only this email may redeem (lower-case). */
  restrictEmail: string | null;
  /** Only emails on this domain may redeem (lower-case, no `@`). */
  restrictDomain: string | null;
  note: string;
  status: CouponStatus;
  revokedAt: string | null;
  createdByEmail: string | null;
  createdAt: string;
  /** `<appOrigin>/redeem?code=…` */
  shareUrl: string;
}

export interface CouponRedemptionRecord {
  id: string;
  couponId: string;
  userId: string;
  userEmail: string;
  userName: string;
  subjectType: SubscriptionSubjectType;
  subjectId: string;
  workspaceName: string | null;
  subscriptionId: string | null;
  status: CouponRedemptionStatus;
  periodEnd: string | null;
  createdAt: string;
}

export interface AdminCrmCreateCouponRequest {
  plan: CouponPlan;
  /** Custom vanity code (A–Z, 0–9, dashes); omit for a random `MNX-XXXX-XXXX`. */
  code?: string;
  /** Percentage discount (1–100). Defaults to 100 (free membership). */
  discountPercent?: number;
  seats?: number;
  durationMonths?: number | null;
  maxRedemptions?: number;
  /** ISO date or datetime; null/omitted = never. */
  expiresAt?: string | null;
  restrictEmail?: string | null;
  restrictDomain?: string | null;
  note?: string;
}

export interface AdminCrmCouponsResponse {
  coupons: CouponRecord[];
}

export interface AdminCrmCouponDetailResponse {
  coupon: CouponRecord;
  redemptions: CouponRedemptionRecord[];
}

export interface AdminCrmEmailCouponRequest {
  email: string;
  message?: string;
}

export interface CouponPreviewResponse {
  code: string;
  plan: CouponPlan;
  /** Percentage discount (1–100). 100 = free in-app grant; <100 = percentage off at Paddle checkout. */
  discountPercent: number;
  /** Paddle discount ID (`dsc_…`) when synced to Paddle for <100% coupons. */
  paddleDiscountId: string | null;
  seats: number;
  durationMonths: number | null;
  /** Workspaces the caller owns, for a `workspace` coupon; the first is the default. */
  ownedWorkspaces: Array<{ id: string; name: string }>;
}

export interface RedeemCouponRequest {
  code: string;
  /** Target workspace for a `workspace` grant; defaults to the caller's first owned workspace. */
  workspaceId?: string;
}

export interface RedeemCouponResponse {
  ok: true;
  plan: CouponPlan;
  subjectType: SubscriptionSubjectType;
  subjectId: string;
  periodEnd: string | null;
  subscription: SubscriptionRecord;
}

export interface AdminCrmActionResponse {
  ok: true;
  auditEventId: string;
  subscription?: SubscriptionRecord;
  suspended?: boolean;
  suspendedAt?: string | null;
  suspendedReason?: string | null;
  email?: string;
}

// ── Founder CRM: Sales Pipeline & Notes (MNX-031) ───────────────────────────

export const CrmLeadStageValues = [
  "new",
  "contacted",
  "demo",
  "proposal",
  "won",
  "lost",
] as const;

export type CrmLeadStage = (typeof CrmLeadStageValues)[number];

export const CrmLeadSourceValues = [
  "self_host_inquiry",
  "contact_sales",
  "manual",
] as const;

export type CrmLeadSource = (typeof CrmLeadSourceValues)[number];

export const CrmNoteEntityTypeValues = ["user", "workspace", "lead"] as const;
export type CrmNoteEntityType = (typeof CrmNoteEntityTypeValues)[number];

export interface CrmNoteRecord {
  id: string;
  entityType: CrmNoteEntityType;
  entityId: string;
  authorEmail: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmLeadRecord {
  id: string;
  source: CrmLeadSource;
  inquiryId: string | null;
  name: string;
  email: string;
  company: string;
  teamSize: string;
  deploymentTarget: string;
  stage: CrmLeadStage;
  valueCents: number;
  nextStepDate: string | null;
  nextStepText: string;
  ownerEmail: string | null;
  summary: string;
  lostReason: string | null;
  createdBy: string | null;
  notesCount: number;
  latestNoteAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminCrmLeadsSortBy =
  | "updatedAt"
  | "createdAt"
  | "valueCents"
  | "nextStepDate"
  | "stage"
  | "company";

export interface AdminCrmLeadsResponse {
  leads: CrmLeadRecord[];
  total: number;
  stageCounts: Record<CrmLeadStage, number>;
  stageValueCents: Record<CrmLeadStage, number>;
  summary: {
    totalLeads: number;
    openLeads: number;
    openPipelineValueCents: number;
    wonValueCents: number;
    overdueNextSteps: number;
  };
}

export interface AdminCrmLeadDetailResponse {
  lead: CrmLeadRecord;
  notes: CrmNoteRecord[];
}

export interface AdminCrmCreateLeadRequest {
  name: string;
  email: string;
  company?: string;
  teamSize?: string;
  deploymentTarget?: string;
  source?: CrmLeadSource;
  stage?: CrmLeadStage;
  valueCents?: number;
  nextStepDate?: string | null;
  nextStepText?: string;
  ownerEmail?: string | null;
  summary?: string;
  initialNote?: string;
}

export interface AdminCrmUpdateLeadRequest {
  name?: string;
  email?: string;
  company?: string;
  teamSize?: string;
  deploymentTarget?: string;
  source?: CrmLeadSource;
  stage?: CrmLeadStage;
  valueCents?: number;
  nextStepDate?: string | null;
  nextStepText?: string;
  ownerEmail?: string | null;
  summary?: string;
  lostReason?: string | null;
}

export interface AdminCrmCreateNoteRequest {
  entityType: CrmNoteEntityType;
  entityId: string;
  body: string;
}

export interface AdminCrmNotesResponse {
  notes: CrmNoteRecord[];
}

// ── Support Tickets (MNX-032) ────────────────────────────────────────────────

export type SupportTicketSource = "in_app" | "email" | "admin";
export type SupportTicketCategory =
  | "general"
  | "bug"
  | "billing"
  | "account"
  | "feature"
  | "security";
export type SupportTicketPriority = "low" | "normal" | "high" | "urgent";
export type SupportTicketStatus = "open" | "pending" | "closed";
export type SupportTicketMessageDirection = "inbound" | "outbound" | "internal";

export interface SupportTicketMessageRecord {
  id: string;
  ticketId: string;
  direction: SupportTicketMessageDirection;
  senderName: string;
  senderEmail: string;
  body: string;
  emailDeliveryStatus: string | null;
  emailMessageId: string | null;
  createdAt: string;
}

export interface SupportTicketLinkedUser {
  id: string;
  name: string;
  email: string;
  planId: string;
  emailVerified: boolean;
  suspendedAt: string | null;
  createdAt: string;
  workspaceName: string | null;
}

export interface SupportTicketRecord {
  id: string;
  ticketNumber: string;
  source: SupportTicketSource;
  userId: string | null;
  workspaceId: string | null;
  requesterName: string;
  requesterEmail: string;
  subject: string;
  category: SupportTicketCategory;
  priority: SupportTicketPriority;
  status: SupportTicketStatus;
  assignedTo: string | null;
  messageCount: number;
  lastMessagePreview: string;
  lastMessageDirection: SupportTicketMessageDirection | null;
  lastMessageAt: string;
  lastReplyAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  linkedUser?: SupportTicketLinkedUser | null;
}

export interface CreateSupportTicketRequest {
  subject: string;
  message: string;
  category?: SupportTicketCategory;
  workspaceId?: string;
}

export interface CreateSupportTicketResponse {
  ticket: SupportTicketRecord;
  autoReplySent: boolean;
  autoReplyStatus: string;
}

export interface UserSupportTicketsResponse {
  tickets: SupportTicketRecord[];
}

export interface AdminCrmTicketsResponse {
  tickets: SupportTicketRecord[];
  total: number;
  counts: {
    open: number;
    pending: number;
    closed: number;
    total: number;
  };
}

export interface AdminCrmTicketDetailResponse {
  ticket: SupportTicketRecord;
  messages: SupportTicketMessageRecord[];
}

export interface AdminCrmCreateTicketRequest {
  requesterName?: string;
  requesterEmail: string;
  subject: string;
  message: string;
  category?: SupportTicketCategory;
  priority?: SupportTicketPriority;
  sendAutoReply?: boolean;
}

export interface AdminCrmUpdateTicketRequest {
  status?: SupportTicketStatus;
  priority?: SupportTicketPriority;
  category?: SupportTicketCategory;
  assignedTo?: string | null;
}

export interface AdminCrmReplyTicketRequest {
  body: string;
  isInternal?: boolean;
  nextStatus?: SupportTicketStatus;
}

export interface AdminCrmReplyTicketResponse {
  ticket: SupportTicketRecord;
  message: SupportTicketMessageRecord;
  emailSent: boolean;
  emailStatus: string;
}

// Founder CRM: Billing Events Log (MNX-033)
export const PaddleWebhookEventStatusValues = [
  "received",
  "processed",
  "ignored",
  "failed",
] as const;
export type PaddleWebhookEventStatus = (typeof PaddleWebhookEventStatusValues)[number];

export const AdminCrmBillingEventCategoryValues = [
  "payment_failed",
  "cancellation",
  "webhook_error",
  "payment_succeeded",
  "subscription",
  "other",
] as const;
export type AdminCrmBillingEventCategory = (typeof AdminCrmBillingEventCategoryValues)[number];

export const AdminCrmBillingEventFilterValues = [
  "all",
  "payment_failed",
  "cancellation",
  "webhook_error",
  "processed",
  "ignored",
] as const;
export type AdminCrmBillingEventFilter = (typeof AdminCrmBillingEventFilterValues)[number];

export interface AdminCrmBillingEventSubject {
  type: "user" | "workspace";
  id: string;
  label: string;
  email?: string | null;
}

export interface AdminCrmBillingEventRecord {
  eventId: string;
  eventType: string;
  status: PaddleWebhookEventStatus;
  category: AdminCrmBillingEventCategory;
  occurredAt: string | null;
  receivedAt: string;
  processedAt: string | null;
  notificationId: string | null;
  attempts: number;
  error: string | null;
  subscriptionId: string | null;
  transactionId: string | null;
  customerId: string | null;
  amountCents: number | null;
  currencyCode: string | null;
  reason: string | null;
  canceledAt: string | null;
  scheduledCancelAt: string | null;
  subject: AdminCrmBillingEventSubject | null;
  payload: Record<string, unknown>;
}

export interface AdminCrmBillingEventsResponse {
  events: AdminCrmBillingEventRecord[];
  total: number;
  eventTypes: string[];
  counts: {
    total: number;
    paymentFailed: number;
    cancellations: number;
    webhookErrors: number;
    processed: number;
    ignored: number;
  };
}

// ── Founder CRM: Live activity, hourly usage & countries ──────────────────
export const AdminActivityWindowValues = ["7d", "30d", "90d"] as const;
export type AdminActivityWindow = (typeof AdminActivityWindowValues)[number];

/** One signed-in user seen in the live window. */
export interface AdminActivityLiveUser {
  userId: string;
  name: string;
  country: string | null;
  paid: boolean;
  lastSeen: string;
  requests: number;
}

/** One minute of the last hour. */
export interface AdminActivityMinutePoint {
  minute: string;
  paidUsers: number;
  freeUsers: number;
  visitors: number;
  requests: number;
}

/**
 * One weekday/hour slot (in the requested time zone), summed over the window:
 * each value counts distinct (person, clock hour) pairs, so dividing by the number
 * of weeks in the window gives the average people active in that hour.
 */
export interface AdminActivityHeatCell {
  dow: number; // 0 = Sunday
  hour: number; // 0-23
  paidUserHours: number;
  freeUserHours: number;
  visitorHours: number;
}

export interface AdminActivityCountryRow {
  /** ISO 3166-1 alpha-2 code, or "ZZ" when unknown. */
  country: string;
  paidUsers: number;
  freeUsers: number;
  paidActive: number;
  freeActive: number;
  visitors: number;
}

export interface AdminActivityResponse {
  generatedAt: string;
  window: AdminActivityWindow;
  days: number;
  timeZone: string;
  live: {
    windowMinutes: number;
    paidUsers: number;
    freeUsers: number;
    visitors: number;
    requests: number;
    users: AdminActivityLiveUser[];
    minutes: AdminActivityMinutePoint[];
  };
  heatmap: AdminActivityHeatCell[];
  countries: AdminActivityCountryRow[];
  coverage: { usersWithCountry: number; totalUsers: number };
}

export interface WorkspaceTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string;
  ownerRole: WorkspaceRole | null;
  workspaceLocked: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface WorkspaceGovernanceToolRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  scope: MemoryScope;
  kind: ToolKind;
  transport: ToolTransport;
  endpoint: string | null;
  command: string | null;
  scriptFilename: string | null;
  scriptRuntime: ToolScriptRuntime | null;
  hasScript: boolean;
  enabled: boolean;
  tags: string[];
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceGovernanceMemoryItem {
  id: string;
  kind: MemoryKind;
  harness: string | null;
  content: string;
  tags: string[];
  sourceConversationId: string | null;
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceGovernanceDocItem {
  id: string;
  title: string;
  tier: string;
  mimeType: string;
  sourceUri: string | null;
  chunkCount: number;
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceGovernanceContentResponse {
  memories: WorkspaceGovernanceMemoryItem[];
  docs: WorkspaceGovernanceDocItem[];
}

export interface WorkspaceRetentionSettings {
  workspaceId: string;
  planId: import("./plans.js").PlanId;
  adminConfigurable: boolean;
  configuredDays: number | null;
  effectiveDays: number | null;
}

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

export type OnboardingEventType =
  | "onboarding_started"
  | "onboarding_workspace_chosen"
  | "onboarding_token_created"
  | "onboarding_config_copied"
  | "onboarding_first_call_detected"
  | "onboarding_completed"
  | "onboarding_skipped"
  | "first_mcp_call"
  | "token_created";

export * from "./plans.js";
