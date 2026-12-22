import type {
  AdminActivityResponse,
  AdminActivityWindow,
  AdminCrmActionResponse,
  AdminCrmBillingEventFilter,
  AdminCrmBillingEventsResponse,
  AdminCrmCouponDetailResponse,
  AdminCrmCouponsResponse,
  AdminCrmCreateCouponRequest,
  AdminCrmEmailCouponRequest,
  CouponPreviewResponse,
  CouponRecord,
  RedeemCouponRequest,
  RedeemCouponResponse,
  AdminCrmCompPlanRequest,
  AdminCrmCreateLeadRequest,
  AdminCrmCreateNoteRequest,
  AdminCrmCreateTicketRequest,
  AdminCrmExtendTrialRequest,
  AdminCrmLeadDetailResponse,
  AdminCrmLeadsResponse,
  AdminCrmLeadsSortBy,
  AdminCrmNotesResponse,
  AdminCrmReplyTicketRequest,
  AdminCrmReplyTicketResponse,
  AdminCrmSortDir,
  AdminCrmSuspendUserRequest,
  AdminCrmTicketDetailResponse,
  AdminCrmTicketsResponse,
  AdminCrmUpdateLeadRequest,
  AdminCrmUpdateTicketRequest,
  AdminCrmUsersResponse,
  AdminCrmUsersSortBy,
  AdminCrmWorkspacesResponse,
  AdminCrmWorkspacesSortBy,
  AdminDashboardWindow,
  AdminOverviewResponse,
  ApiTokenRecord,
  AuditLogListResponse,
  ConversationRecord,
  CreateSupportTicketRequest,
  CreateSupportTicketResponse,
  CrmLeadRecord,
  CrmLeadSource,
  CrmLeadStage,
  CrmNoteEntityType,
  CrmNoteRecord,
  DocSearchHit,
  DocTier,
  DocumentRecord,
  EffectivePlan,
  HarnessType,
  InstanceAdminRecord,
  InvitePreview,
  MemberSummary,
  MemoryKind,
  MemoryRecord,
  MemoryScope,
  OnboardingEventType,
  OnboardingStatus,
  PlanId,
  ProjectSummary,
  SelfHostInquiryRecord,
  SkillFileRecord,
  SkillRecord,
  SkillVersionRecord,
  SubscriptionRecord,
  SupportTicketRecord,
  SupportTicketStatus,
  TeamSummary,
  ToolKind,
  ToolRecord,
  ToolScriptRuntime,
  ToolTransport,
  UsageSummaryResponse,
  UserLifecycleStage,
  UserPrincipal,
  UserSupportTicketsResponse,
  WorkspaceInviteRecord,
  WorkspaceDefaultRole,
  WorkspaceGovernanceContentResponse,
  WorkspaceGovernanceToolRecord,
  WorkspaceInvitePolicy,
  WorkspaceRetentionSettings,
  WorkspaceTokenRecord,
  WorkspaceRole,
  WorkspaceSessionRecord,
  WorkspaceStats,
  WorkspaceStatsWindow,
  WorkspaceSummary,
} from "@memonix/shared";
export {
  GB,
  MB,
  PAST_DUE_GRACE_DAYS,
  PLAN_LIST,
  PLANS,
  SOFT_LIMIT_WARNING_RATIO,
  getPlan,
  isUnlimited,
  resolvePlanLimits,
  type EffectivePlan,
  type PlanDefinition,
  type PlanId,
  type ResolvedPlanLimits,
} from "@memonix/shared";

import type { PlanDefinition as PlanDef, PlanOverride } from "@memonix/shared";
export type { PlanOverride } from "@memonix/shared";
type PlanDefinition = PlanDef;

export interface CrmPlanView {
  id: PlanId;
  effective: PlanDefinition;
  defaults: PlanDefinition;
  override: PlanOverride | null;
  updatedAt: string | null;
  envPriceIds: { monthly: string | null; annual: string | null };
}

const STORAGE_KEY = "mymem_auth_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}

export function setStoredToken(
  token: string | null,
  options: { keepWorkspace?: boolean } = {},
): void {
  if (token) {
    localStorage.setItem(STORAGE_KEY, token);
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
  // Every sign-in (and sign-out) asks again which workspace to open.
  if (!options.keepWorkspace) localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
}

const ACTIVE_WORKSPACE_KEY = "mymem_active_workspace";

/**
 * The workspace picked at sign-in by a user who belongs to several. The dashboard
 * sends it as X-Memonix-Workspace and the server confines the session to it.
 */
export function getActiveWorkspace(): string | null {
  return localStorage.getItem(ACTIVE_WORKSPACE_KEY);
}

export function setActiveWorkspace(workspaceId: string | null): void {
  if (workspaceId) localStorage.setItem(ACTIVE_WORKSPACE_KEY, workspaceId);
  else localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
}

/**
 * Only dashboard (/app) content calls are locked. Billing is per account, tokens pick
 * their own workspace, and the per-workspace admin pages name their workspace in the URL.
 */
function workspaceLockHeader(path: string): string | null {
  const active = getActiveWorkspace();
  if (!active || typeof window === "undefined") return null;
  if (!window.location.pathname.startsWith("/app")) return null;
  if (/^\/api\/(auth|billing|tokens|account)(\/|$|\?)/.test(path)) return null;
  return active;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    // FormData sets its own multipart Content-Type (with the boundary).
    ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(init?.headers as Record<string, string>),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const lock = workspaceLockHeader(path);
  if (lock) headers["X-Memonix-Workspace"] = lock;
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
      res.status,
      data,
    );
  }
  return data as T;
}

async function downloadCsv(path: string, fallbackFilename: string): Promise<void> {
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const lock = workspaceLockHeader(path);
  if (lock) headers["X-Memonix-Workspace"] = lock;
  const res = await fetch(path, { headers });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(
      typeof data.error === "string" ? data.error : `Export failed (${res.status})`,
      res.status,
      data,
    );
  }
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(cd);
  const filename = match?.[1] || fallbackFilename;
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type AccountDeletionBlocker =
  | { kind: "sole_owner"; workspaceId: string; workspaceName: string; memberCount: number }
  | {
      kind: "active_subscription";
      subscriptionId: string;
      plan: string;
      subjectType: "user" | "workspace";
      workspaceName: string | null;
    };

export interface PromptContextSettings {
  enabled: boolean;
  /** Most tokens the per-prompt lookup may add (50–2000). */
  maxTokens: number;
}

export interface AccountDeletionCheck {
  blockers: AccountDeletionBlocker[];
  deletedWorkspaces: Array<{ id: string; name: string; slug: string }>;
  leftWorkspaces: Array<{ id: string; name: string }>;
}

export interface WorkspaceMe {
  principal: UserPrincipal;
  adminConsoleEnabled: boolean;
  organization: { id: string; slug: string; name: string } | null;
  plan?: EffectivePlan;
  onboarding?: OnboardingStatus;
  workspaces: WorkspaceSummary[];
  teams: TeamSummary[];
  projects: ProjectSummary[];
  members: Array<{ id: string; name: string; email: string; role: string }>;
}

export interface PublicBillingSummary {
  enabled: boolean;
  foundingCap: number;
  foundingRemaining: number;
}

export interface BillingConfig {
  enabled: boolean;
  environment: "sandbox" | "production";
  clientToken: string | null;
  prices: {
    proAnnual: string | null;
    proFounding: string | null;
    workspaceMonthly: string | null;
    workspaceAnnual: string | null;
  };
  foundingCap: number;
  foundingRemaining: number;
}

export interface BillingStatus {
  subjectType: "user" | "workspace";
  subjectId: string;
  canManage: boolean;
  subscription: SubscriptionRecord | null;
  /** The workspace's no-card free trial, running or ended. */
  trial?: SubscriptionRecord | null;
  /** The workspace can still start its one no-card free trial. */
  trialAvailable?: boolean;
}

export interface CheckoutData {
  priceId: string;
  quantity: number;
  founding: boolean;
  customData: { userId: string; workspaceId?: string; couponId?: string; couponCode?: string };
  customerEmail: string;
  discountId?: string;
  discountCode?: string;
}

export const api = {
  login: (email: string, password: string, turnstileToken?: string) =>
    request<{ token: string; principal: UserPrincipal }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, turnstileToken }),
    }),

  /** Creates an unconfirmed account and emails a 6-digit code; no session until it is entered. */
  register: (name: string, email: string, password: string, turnstileToken?: string) =>
    request<{ verificationRequired: true; email: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password, turnstileToken }),
    }),

  requestLoginCode: (email: string, turnstileToken?: string) =>
    request<{ ok: boolean; message: string }>("/api/auth/code/request", {
      method: "POST",
      body: JSON.stringify({ email, turnstileToken }),
    }),

  verifyLoginCode: (email: string, code: string) =>
    request<{ token: string; principal: UserPrincipal }>("/api/auth/code/verify", {
      method: "POST",
      body: JSON.stringify({ email, code }),
    }),

  /** Enabled OAuth providers, plus the Turnstile site key (null when the bot check is off). */
  authProviders: () =>
    request<{ github: boolean; google: boolean; turnstileSiteKey?: string | null }>("/api/auth/providers"),

  exchangeOAuthCode: (code: string) =>
    request<{ token: string; principal: UserPrincipal }>("/api/auth/oauth/exchange", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),

  /** currentPassword may be omitted only right after signing in with an email code. */
  changePassword: (newPassword: string, currentPassword?: string) =>
    request<{ ok: boolean; token: string }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ newPassword, ...(currentPassword ? { currentPassword } : {}) }),
    }),

  me: () => request<WorkspaceMe>("/api/me"),

  // Prompt context lookup (MNX-094): the Claude Code hook's per-prompt lookup.
  getPromptContextSettings: () => request<PromptContextSettings>("/api/settings/prompt-context"),
  updatePromptContextSettings: (input: Partial<PromptContextSettings>) =>
    request<PromptContextSettings>("/api/settings/prompt-context", { method: "PUT", body: JSON.stringify(input) }),

  // GDPR (MNX-042): personal data export and account deletion.
  getAccountDeletionCheck: () => request<AccountDeletionCheck>("/api/account/deletion"),
  exportAccountData: () => downloadCsv("/api/account/export", "memonix-data-export.json"),
  deleteAccount: (confirmEmail: string, password?: string) =>
    request<{ ok: boolean }>("/api/account", {
      method: "DELETE",
      body: JSON.stringify({ confirmEmail, ...(password ? { password } : {}) }),
    }),


  getUsageSummary: (params?: { workspaceId?: string; month?: string }) => {
    const qs = new URLSearchParams();
    if (params?.workspaceId) qs.set("workspaceId", params.workspaceId);
    if (params?.month) qs.set("month", params.month);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<UsageSummaryResponse>(`/api/usage/summary${suffix}`);
  },

  // ── Billing (Paddle, MNX-023) ──
  getPublicBillingSummary: () => request<PublicBillingSummary>("/api/billing/public"),

  getBillingConfig: () => request<BillingConfig>("/api/billing/config"),

  getBillingStatus: (workspaceId?: string) =>
    request<BillingStatus>(
      `/api/billing/status${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`,
    ),

  prepareCheckout: (payload: {
    plan: "pro" | "workspace";
    interval?: "month" | "year";
    workspaceId?: string;
    seats?: number;
    couponCode?: string;
  }) =>
    request<CheckoutData>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  billingPortalUrl: (workspaceId?: string) =>
    request<{ url: string }>("/api/billing/portal", {
      method: "POST",
      body: JSON.stringify(workspaceId ? { workspaceId } : {}),
    }),

  /** A team workspace for the Workspace plan, separate from Personal (the caller owns it). */
  createTeamWorkspace: (name: string) =>
    request<{ workspace: WorkspaceSummary }>("/api/billing/workspaces", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  startWorkspaceTrial: (workspaceId: string) =>
    request<{ subscription: SubscriptionRecord }>("/api/billing/trial", {
      method: "POST",
      body: JSON.stringify({ workspaceId }),
    }),

  changeSeats: (workspaceId: string, seats: number) =>
    request<{ subscription: SubscriptionRecord }>("/api/billing/seats", {
      method: "POST",
      body: JSON.stringify({ workspaceId, seats }),
    }),

  getWorkspaceUsageSummary: (workspaceId: string, month?: string) => {
    const suffix = month ? `?month=${encodeURIComponent(month)}` : "";
    return request<UsageSummaryResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/usage-summary${suffix}`,
    );
  },

  createWorkspace: (payload: { name: string; description?: string }) =>
    request<WorkspaceSummary>("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addWorkspaceMember: (
    workspaceId: string,
    payload: { email: string; name?: string; role?: WorkspaceRole },
  ) =>
    request<{ member: MemberSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  setWorkspaceMemberRole: (workspaceId: string, userId: string, role: WorkspaceRole) =>
    request<{ ok: boolean }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) },
    ),

  removeWorkspaceMember: (workspaceId: string, userId: string) =>
    request<{ ok: boolean }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    ),

  listWorkspaceInvites: (workspaceId: string) =>
    request<{ invites: WorkspaceInviteRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invites`,
    ),

  createWorkspaceInvite: (workspaceId: string, payload: { email: string; role?: WorkspaceRole }) =>
    request<{ invite: WorkspaceInviteRecord; emailSent: boolean }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invites`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  listTeamInvites: (teamId: string) =>
    request<{ invites: WorkspaceInviteRecord[] }>(
      `/api/teams/${encodeURIComponent(teamId)}/invites`,
    ),

  createTeamInvite: (teamId: string, payload: { email: string; role?: WorkspaceRole }) =>
    request<{ invite: WorkspaceInviteRecord; emailSent: boolean }>(
      `/api/teams/${encodeURIComponent(teamId)}/invites`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  revokeInvite: (inviteId: string) =>
    request<{ invite: WorkspaceInviteRecord }>(
      `/api/invites/${encodeURIComponent(inviteId)}/revoke`,
      { method: "POST" },
    ),

  approveInvite: (inviteId: string) =>
    request<{ invite: WorkspaceInviteRecord }>(
      `/api/invites/${encodeURIComponent(inviteId)}/approve`,
      { method: "POST" },
    ),

  rejectInvite: (inviteId: string, reason?: string) =>
    request<{ invite: WorkspaceInviteRecord }>(
      `/api/invites/${encodeURIComponent(inviteId)}/reject`,
      { method: "POST", body: JSON.stringify(reason ? { reason } : {}) },
    ),

  getWorkspaceInvitePolicy: (workspaceId: string) =>
    request<{ policy: WorkspaceInvitePolicy }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invite-policy`,
    ),

  updateWorkspaceInvitePolicy: (workspaceId: string, payload: Partial<WorkspaceInvitePolicy>) =>
    request<{ policy: WorkspaceInvitePolicy }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invite-policy`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  resendInvite: (inviteId: string) =>
    request<{ invite: WorkspaceInviteRecord; emailSent: boolean }>(
      `/api/invites/${encodeURIComponent(inviteId)}/resend`,
      { method: "POST" },
    ),

  getInvitePreview: (token: string) =>
    request<{ invite: InvitePreview }>(`/api/invites/${encodeURIComponent(token)}`),

  acceptInvite: (token: string) =>
    request<{
      ok: true;
      alreadyAccepted?: boolean;
      targetType: "workspace" | "team";
      workspaceId: string | null;
      teamId: string | null;
      targetName: string;
      role: WorkspaceRole;
      seatsUsed?: number;
    }>(`/api/invites/${encodeURIComponent(token)}/accept`, { method: "POST" }),

  workspaceStats: (workspaceId: string, window: WorkspaceStatsWindow = "30d") =>
    request<WorkspaceStats>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/stats?window=${encodeURIComponent(window)}`,
    ),

  listWorkspaceSessions: (
    workspaceId: string,
    params?: { q?: string; harness?: string; member?: string },
  ) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.harness) qs.set("harness", params.harness);
    if (params?.member) qs.set("member", params.member);
    return request<{ sessions: WorkspaceSessionRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions?${qs}`,
    );
  },

  getWorkspaceSession: (workspaceId: string, sessionId: string) =>
    request<{ session: WorkspaceSessionRecord }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`,
    ),

  updateWorkspace: (
    workspaceId: string,
    payload: {
      name?: string;
      slug?: string;
      description?: string | null;
      defaultRole?: WorkspaceDefaultRole;
    },
  ) =>
    request<{
      ok: true;
      workspace: {
        id: string;
        slug: string;
        name: string;
        description: string | null;
        defaultRole: WorkspaceDefaultRole;
      };
    }>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteWorkspace: (workspaceId: string) =>
    request<{ ok: true }>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "DELETE",
    }),

  transferWorkspaceOwnership: (workspaceId: string, userId: string) =>
    request<{ ok: true; workspaceId: string; previousOwnerId: string; newOwnerId: string }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`,
      { method: "POST", body: JSON.stringify({ userId }) },
    ),

  getWorkspaceRetention: (workspaceId: string) =>
    request<{ retention: WorkspaceRetentionSettings }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/retention`,
    ),

  updateWorkspaceRetention: (workspaceId: string, sessionRetentionDays: number | null) =>
    request<{ retention: WorkspaceRetentionSettings }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/retention`,
      { method: "PATCH", body: JSON.stringify({ sessionRetentionDays }) },
    ),

  listWorkspaceAuditLog: (
    workspaceId: string,
    params?: {
      action?: string;
      actor?: string;
      targetType?: string;
      limit?: number;
      offset?: number;
    },
  ) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set("action", params.action);
    if (params?.actor) qs.set("actor", params.actor);
    if (params?.targetType) qs.set("targetType", params.targetType);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<AuditLogListResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/audit-log${suffix}`,
    );
  },

  listWorkspaceTokens: (workspaceId: string) =>
    request<{ tokens: WorkspaceTokenRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/tokens`,
    ),

  revokeWorkspaceToken: (workspaceId: string, tokenId: string) =>
    request<{ ok: true }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/tokens/${encodeURIComponent(tokenId)}`,
      { method: "DELETE" },
    ),

  listWorkspaceGovernanceTools: (workspaceId: string) =>
    request<{ tools: WorkspaceGovernanceToolRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/tools`,
    ),

  approveWorkspaceTool: (workspaceId: string, toolId: string) =>
    request<{ tool: WorkspaceGovernanceToolRecord }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/tools/${encodeURIComponent(toolId)}/approve`,
      { method: "POST" },
    ),

  revokeWorkspaceToolApproval: (workspaceId: string, toolId: string) =>
    request<{ tool: WorkspaceGovernanceToolRecord }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/tools/${encodeURIComponent(toolId)}/revoke-approval`,
      { method: "POST" },
    ),

  listWorkspaceGovernanceContent: (workspaceId: string, q?: string) => {
    const suffix = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
    return request<WorkspaceGovernanceContentResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/content${suffix}`,
    );
  },

  retractWorkspaceContent: (
    workspaceId: string,
    type: "skill" | "memory" | "doc",
    itemId: string,
  ) =>
    request<{ ok: true }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/content/${type}/${encodeURIComponent(itemId)}/retract`,
      { method: "POST" },
    ),

  deleteWorkspaceContent: (
    workspaceId: string,
    type: "skill" | "memory" | "doc",
    itemId: string,
  ) =>
    request<{ ok: true }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/content/${type}/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    ),

  setSkillEnabled: (skillId: string, enabled: boolean) =>
    request<{ skill: SkillRecord }>(`/api/skills/${encodeURIComponent(skillId)}/preference`, {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    }),

  createTeam: (payload: { name: string }) =>
    request<TeamSummary>("/api/teams", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addTeamMember: (teamId: string, payload: { email: string; name?: string; role?: "admin" | "member" }) =>
    request<{ member: MemberSummary }>(`/api/teams/${teamId}/members`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  removeTeamMember: (teamId: string, userId: string) =>
    request<{ ok: boolean }>(`/api/teams/${teamId}/members/${userId}`, {
      method: "DELETE",
    }),

  createProject: (payload: { name: string; description?: string; repoUrl?: string }) =>
    request<ProjectSummary>("/api/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addProjectMember: (
    projectId: string,
    payload: { email: string; name?: string; role?: "admin" | "member" },
  ) =>
    request<{ member: MemberSummary }>(`/api/projects/${projectId}/members`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  removeProjectMember: (projectId: string, userId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/members/${userId}`, {
      method: "DELETE",
    }),

  listSkills: (params?: {
    q?: string;
    harness?: string;
    scope?: string;
    project?: string;
    team?: string;
    workspace?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.harness) qs.set("harness", params.harness);
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.project) qs.set("project", params.project);
    if (params?.team) qs.set("team", params.team);
    if (params?.workspace) qs.set("workspace", params.workspace);
    return request<{ skills: Array<Omit<SkillRecord, "content">> }>(`/api/skills?${qs}`);
  },

  getSkill: (nameOrSlug: string) =>
    request<{ skill: SkillRecord; versions: SkillVersionRecord[]; files: SkillFileRecord[] }>(
      `/api/skills/${encodeURIComponent(nameOrSlug)}`,
    ),

  upsertSkill: (payload: {
    name: string;
    description: string;
    content: string;
    scope?: MemoryScope;
    project?: string;
    team?: string;
    workspace?: string;
    repoUrl?: string;
    harnessTags?: string[];
    tags?: string[];
    changelog?: string;
    files?: Array<{ path: string; content: string; mimeType?: string }>;
  }) =>
    request<{ skill: SkillRecord; autoCreatedProjects?: ProjectSummary[] }>("/api/skills", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  upsertSkillFile: (
    skillId: string,
    payload: { path: string; content: string; mimeType?: string },
  ) =>
    request<{ file: SkillFileRecord }>(`/api/skills/${encodeURIComponent(skillId)}/files`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteSkillFile: (skillId: string, fileId: string) =>
    request<{ ok: boolean }>(`/api/skills/${encodeURIComponent(skillId)}/files/${fileId}`, {
      method: "DELETE",
    }),

  moveSkill: (
    id: string,
    payload: { scope: MemoryScope; project?: string; team?: string },
  ) =>
    request<{ skill: SkillRecord }>(`/api/skills/${encodeURIComponent(id)}/scope`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteSkill: (id: string) => request<{ ok: boolean }>(`/api/skills/${id}`, { method: "DELETE" }),

  listMemories: (params?: {
    q?: string;
    scope?: string;
    project?: string;
    team?: string;
    harness?: string;
    kind?: string;
    deleted?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.deleted) qs.set("deleted", "1");
    if (params?.q) qs.set("q", params.q);
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.project) qs.set("project", params.project);
    if (params?.team) qs.set("team", params.team);
    if (params?.harness) qs.set("harness", params.harness);
    if (params?.kind) qs.set("kind", params.kind);
    return request<{ memories: MemoryRecord[] }>(`/api/memories?${qs}`);
  },

  saveMemory: (payload: {
    content: string;
    scope: MemoryScope;
    kind: MemoryKind;
    harness?: HarnessType;
    project?: string;
    team?: string;
    repoUrl?: string;
    tags?: string[];
  }) =>
    request<{
      memory: MemoryRecord;
      redactionFindings: string[];
      autoCreatedProjects?: ProjectSummary[];
    }>("/api/memories", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/memories/${id}`, { method: "DELETE" }),

  restoreMemory: (id: string) =>
    request<{ memory: MemoryRecord }>(`/api/memories/${id}/restore`, { method: "POST" }),

  listSessions: (params?: {
    q?: string;
    harness?: string;
    scope?: string;
    project?: string;
    team?: string;
    includePrivate?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.includePrivate) qs.set("include_private", "1");
    if (params?.harness) qs.set("harness", params.harness);
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.project) qs.set("project", params.project);
    if (params?.team) qs.set("team", params.team);
    return request<{ sessions: ConversationRecord[] }>(`/api/sessions?${qs}`);
  },

  logSession: (payload: {
    sessionId: string;
    harness: HarnessType;
    title: string;
    summary: string;
    transcript: string;
    scope?: MemoryScope;
    project?: string;
    team?: string;
    repoUrl?: string;
  }) =>
    request<{
      conversation: ConversationRecord;
      redactionFindings: string[];
      autoCreatedProjects?: ProjectSummary[];
    }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listDocs: (params?: { project?: string; team?: string; tier?: string; scope?: string }) => {
    const qs = new URLSearchParams();
    if (params?.project) qs.set("project", params.project);
    if (params?.team) qs.set("team", params.team);
    if (params?.tier) qs.set("tier", params.tier);
    if (params?.scope) qs.set("scope", params.scope);
    return request<{ documents: DocumentRecord[] }>(`/api/docs?${qs}`);
  },

  ingestDoc: (payload: {
    title: string;
    content: string;
    sourceUri?: string;
    project?: string;
    team?: string;
    tier?: DocTier;
    scope?: MemoryScope;
  }) =>
    request<{ document: DocumentRecord }>("/api/docs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** MNX-092: upload a .md/.txt/.html/.pdf/.epub/.docx file; large books become several documents. */
  uploadDoc: (payload: {
    file: File;
    title?: string;
    sourceUri?: string;
    project?: string;
    team?: string;
    tier?: DocTier;
    scope?: MemoryScope;
  }) => {
    const form = new FormData();
    form.append("file", payload.file, payload.file.name);
    for (const key of ["title", "sourceUri", "project", "team", "tier", "scope"] as const) {
      const value = payload[key];
      if (value) form.append(key, value);
    }
    return request<{
      documents: DocumentRecord[];
      deduplicated: boolean;
      file: { name: string; kind: string; bytes: number; pageCount: number | null; characters: number };
    }>("/api/docs/upload", { method: "POST", body: form });
  },

  searchDocs: (payload: {
    query: string;
    project?: string;
    team?: string;
    tier?: DocTier;
    scope?: string;
    topK?: number;
  }) =>
    request<{ hits: DocSearchHit[] }>("/api/docs/search", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteDoc: (id: string) => request<{ ok: boolean }>(`/api/docs/${id}`, { method: "DELETE" }),

  listTools: (params?: {
    q?: string;
    scope?: string;
    project?: string;
    team?: string;
    kind?: ToolKind;
    enabled?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.project) qs.set("project", params.project);
    if (params?.team) qs.set("team", params.team);
    if (params?.kind) qs.set("kind", params.kind);
    if (typeof params?.enabled === "boolean") qs.set("enabled", String(params.enabled));
    return request<{ tools: ToolRecord[] }>(`/api/tools?${qs}`);
  },

  createTool: (payload: {
    name: string;
    description?: string;
    scope?: MemoryScope;
    project?: string;
    team?: string;
    kind?: ToolKind;
    transport?: ToolTransport;
    endpoint?: string | null;
    command?: string | null;
    args?: string[];
    scriptFilename?: string | null;
    scriptRuntime?: ToolScriptRuntime | null;
    scriptContent?: string | null;
    headers?: Record<string, string>;
    env?: Record<string, string>;
    config?: Record<string, unknown>;
    enabled?: boolean;
    tags?: string[];
  }) =>
    request<{ tool: ToolRecord; redactionFindings: string[] }>("/api/tools", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateTool: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      kind?: ToolKind;
      transport?: ToolTransport;
      endpoint?: string | null;
      command?: string | null;
      args?: string[];
      scriptFilename?: string | null;
      scriptRuntime?: ToolScriptRuntime | null;
      scriptContent?: string | null;
      headers?: Record<string, string>;
      env?: Record<string, string>;
      config?: Record<string, unknown>;
      enabled?: boolean;
      tags?: string[];
    },
  ) =>
    request<{ tool: ToolRecord; redactionFindings: string[] }>(`/api/tools/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteTool: (id: string) => request<{ ok: boolean }>(`/api/tools/${id}`, { method: "DELETE" }),

  listTokens: () => request<{ tokens: ApiTokenRecord[] }>("/api/tokens"),

  createToken: (name: string, workspace?: string) =>
    request<{
      id: string;
      name: string;
      tokenPrefix: string;
      token: string;
      workspaceId: string | null;
    }>("/api/tokens", {
      method: "POST",
      body: JSON.stringify(workspace ? { name, workspace } : { name }),
    }),

  deleteToken: (id: string) => request<{ ok: boolean }>(`/api/tokens/${id}`, { method: "DELETE" }),

  adminOverview: (window: AdminDashboardWindow = "7d") =>
    request<AdminOverviewResponse>(`/api/admin/overview?window=${encodeURIComponent(window)}`),

  listInstanceAdmins: () => request<{ admins: InstanceAdminRecord[] }>("/api/admin/admins"),

  addInstanceAdmin: (email: string) =>
    request<{ admin: InstanceAdminRecord; created: boolean; temporaryPassword: string | null }>(
      "/api/admin/admins",
      { method: "POST", body: JSON.stringify({ email }) },
    ),

  removeInstanceAdmin: (email: string) =>
    request<{ ok: boolean }>(`/api/admin/admins/${encodeURIComponent(email)}`, {
      method: "DELETE",
    }),

  adminCrmUsers: (params?: {
    q?: string;
    stage?: UserLifecycleStage | "";
    plan?: PlanId | "";
    sort?: AdminCrmUsersSortBy;
    dir?: AdminCrmSortDir;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.stage) sp.set("stage", params.stage);
    if (params?.plan) sp.set("plan", params.plan);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const qs = sp.toString();
    return request<AdminCrmUsersResponse>(`/api/admin/crm/users${qs ? `?${qs}` : ""}`);
  },

  adminCrmWorkspaces: (params?: {
    q?: string;
    plan?: PlanId | "";
    sort?: AdminCrmWorkspacesSortBy;
    dir?: AdminCrmSortDir;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.plan) sp.set("plan", params.plan);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const qs = sp.toString();
    return request<AdminCrmWorkspacesResponse>(`/api/admin/crm/workspaces${qs ? `?${qs}` : ""}`);
  },

  adminExtendUserTrial: (userId: string, payload: AdminCrmExtendTrialRequest) =>
    request<AdminCrmActionResponse>(
      `/api/admin/crm/users/${encodeURIComponent(userId)}/extend-trial`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  adminCompUserPlan: (userId: string, payload: AdminCrmCompPlanRequest) =>
    request<AdminCrmActionResponse>(`/api/admin/crm/users/${encodeURIComponent(userId)}/comp`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminSetUserSuspended: (userId: string, payload: AdminCrmSuspendUserRequest) =>
    request<AdminCrmActionResponse>(`/api/admin/crm/users/${encodeURIComponent(userId)}/suspend`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminResendUserVerification: (userId: string) =>
    request<AdminCrmActionResponse>(
      `/api/admin/crm/users/${encodeURIComponent(userId)}/resend-verification`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  adminCrmLeads: (params?: {
    q?: string;
    stage?: CrmLeadStage | "";
    source?: CrmLeadSource | "";
    owner?: string;
    sort?: AdminCrmLeadsSortBy;
    dir?: AdminCrmSortDir;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.stage) sp.set("stage", params.stage);
    if (params?.source) sp.set("source", params.source);
    if (params?.owner?.trim()) sp.set("owner", params.owner.trim());
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const qs = sp.toString();
    return request<AdminCrmLeadsResponse>(`/api/admin/crm/leads${qs ? `?${qs}` : ""}`);
  },

  adminCrmLeadDetail: (leadId: string) =>
    request<AdminCrmLeadDetailResponse>(`/api/admin/crm/leads/${encodeURIComponent(leadId)}`),

  adminCreateCrmLead: (payload: AdminCrmCreateLeadRequest) =>
    request<AdminCrmLeadDetailResponse>("/api/admin/crm/leads", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminUpdateCrmLead: (leadId: string, payload: AdminCrmUpdateLeadRequest) =>
    request<{ lead: CrmLeadRecord }>(`/api/admin/crm/leads/${encodeURIComponent(leadId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  adminDeleteCrmLead: (leadId: string) =>
    request<{ ok: true; auditEventId: string }>(
      `/api/admin/crm/leads/${encodeURIComponent(leadId)}`,
      { method: "DELETE" },
    ),

  adminCrmNotes: (entityType: CrmNoteEntityType, entityId: string) => {
    const sp = new URLSearchParams({ entityType, entityId });
    return request<AdminCrmNotesResponse>(`/api/admin/crm/notes?${sp.toString()}`);
  },

  adminCreateCrmNote: (payload: AdminCrmCreateNoteRequest) =>
    request<{ note: CrmNoteRecord }>("/api/admin/crm/notes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminDeleteCrmNote: (noteId: string) =>
    request<{ ok: true; auditEventId: string }>(
      `/api/admin/crm/notes/${encodeURIComponent(noteId)}`,
      { method: "DELETE" },
    ),

  // ── Support Tickets (MNX-032) ────────────────────────────────────────────
  listMySupportTickets: () => request<UserSupportTicketsResponse>("/api/support/tickets"),

  createSupportTicket: (payload: CreateSupportTicketRequest) =>
    request<CreateSupportTicketResponse>("/api/support/tickets", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminCrmTickets: (params?: {
    status?: "all" | SupportTicketStatus;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set("status", params.status);
    if (params?.q) sp.set("q", params.q);
    if (params?.limit !== undefined) sp.set("limit", String(params.limit));
    if (params?.offset !== undefined) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return request<AdminCrmTicketsResponse>(`/api/admin/crm/tickets${qs ? `?${qs}` : ""}`);
  },

  adminCrmTicketDetail: (ticketId: string) =>
    request<AdminCrmTicketDetailResponse>(
      `/api/admin/crm/tickets/${encodeURIComponent(ticketId)}`,
    ),

  adminCreateCrmTicket: (payload: AdminCrmCreateTicketRequest) =>
    request<CreateSupportTicketResponse>("/api/admin/crm/tickets", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminUpdateCrmTicket: (ticketId: string, payload: AdminCrmUpdateTicketRequest) =>
    request<{ ticket: SupportTicketRecord }>(
      `/api/admin/crm/tickets/${encodeURIComponent(ticketId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    ),

  adminReplyCrmTicket: (ticketId: string, payload: AdminCrmReplyTicketRequest) =>
    request<AdminCrmReplyTicketResponse>(
      `/api/admin/crm/tickets/${encodeURIComponent(ticketId)}/reply`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  adminCrmBillingEvents: (params?: {
    filter?: AdminCrmBillingEventFilter;
    eventType?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.filter) sp.set("filter", params.filter);
    if (params?.eventType) sp.set("eventType", params.eventType);
    if (params?.q) sp.set("q", params.q);
    if (params?.limit !== undefined) sp.set("limit", String(params.limit));
    if (params?.offset !== undefined) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return request<AdminCrmBillingEventsResponse>(
      `/api/admin/crm/billing-events${qs ? `?${qs}` : ""}`,
    );
  },

  // ── Plans (edited in the founder CRM) ──
  getPlans: () => request<{ plans: PlanDefinition[] }>("/api/plans"),

  adminListPlans: () => request<{ plans: CrmPlanView[] }>("/api/admin/crm/plans"),

  adminSavePlan: (planId: PlanId, override: PlanOverride) =>
    request<{ plan: CrmPlanView }>(`/api/admin/crm/plans/${encodeURIComponent(planId)}`, {
      method: "PUT",
      body: JSON.stringify(override),
    }),

  adminResetPlan: (planId: PlanId) =>
    request<{ plans: CrmPlanView[] }>(`/api/admin/crm/plans/${encodeURIComponent(planId)}`, {
      method: "DELETE",
    }),

  adminSyncPlanToPaddle: (planId: PlanId) =>
    request<{ plan: CrmPlanView; created: string[]; reused: string[] }>(
      `/api/admin/crm/plans/${encodeURIComponent(planId)}/sync-paddle`,
      { method: "POST" },
    ),

  // ── Coupons / grant codes (MNX-068) ──
  adminListCoupons: () => request<AdminCrmCouponsResponse>("/api/admin/crm/coupons"),

  adminCreateCoupon: (payload: AdminCrmCreateCouponRequest) =>
    request<{ coupon: CouponRecord }>("/api/admin/crm/coupons", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminGetCoupon: (couponId: string) =>
    request<AdminCrmCouponDetailResponse>(`/api/admin/crm/coupons/${encodeURIComponent(couponId)}`),

  adminRevokeCoupon: (couponId: string) =>
    request<{ coupon: CouponRecord }>(
      `/api/admin/crm/coupons/${encodeURIComponent(couponId)}/revoke`,
      { method: "POST" },
    ),

  adminEmailCoupon: (couponId: string, payload: AdminCrmEmailCouponRequest) =>
    request<{ ok: true; sent: boolean; status: string }>(
      `/api/admin/crm/coupons/${encodeURIComponent(couponId)}/email`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  adminEndCouponGrant: (redemptionId: string) =>
    request<{ ok: true }>(
      `/api/admin/crm/coupon-redemptions/${encodeURIComponent(redemptionId)}/end`,
      { method: "POST" },
    ),

  previewCoupon: (code: string) =>
    request<CouponPreviewResponse>(`/api/coupons/${encodeURIComponent(code.trim())}`),

  redeemCoupon: (payload: RedeemCouponRequest) =>
    request<RedeemCouponResponse>("/api/coupons/redeem", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminCrmActivity: (params: { window: AdminActivityWindow; tz: string }) =>
    request<AdminActivityResponse>(
      `/api/admin/crm/activity?window=${params.window}&tz=${encodeURIComponent(params.tz)}`,
    ),

  adminCrmExportUsersCsv: (params?: {
    q?: string;
    stage?: UserLifecycleStage;
    plan?: PlanId;
    sort?: AdminCrmUsersSortBy;
    dir?: AdminCrmSortDir;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.stage) sp.set("stage", params.stage);
    if (params?.plan) sp.set("plan", params.plan);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const qs = sp.toString();
    return downloadCsv(
      `/api/admin/crm/users/export.csv${qs ? `?${qs}` : ""}`,
      "memonix-users.csv",
    );
  },

  adminCrmExportLeadsCsv: (params?: {
    q?: string;
    stage?: CrmLeadStage;
    source?: CrmLeadSource;
    owner?: string;
    sort?: AdminCrmLeadsSortBy;
    dir?: AdminCrmSortDir;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.stage) sp.set("stage", params.stage);
    if (params?.source) sp.set("source", params.source);
    if (params?.owner) sp.set("owner", params.owner);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.dir) sp.set("dir", params.dir);
    const qs = sp.toString();
    return downloadCsv(
      `/api/admin/crm/leads/export.csv${qs ? `?${qs}` : ""}`,
      "memonix-leads.csv",
    );
  },

  submitSelfHostInquiry: (payload: {
    name: string;
    email: string;
    company: string;
    teamSize: string;
    deploymentTarget: string;
    notes?: string;
    turnstileToken?: string;
  }) =>
    request<{
      inquiry: SelfHostInquiryRecord;
      emailSent: boolean;
      notifiedTo: string;
      mailtoUrl: string;
    }>("/api/self-host/inquiry", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getOnboardingStatus: () => request<{ onboarding: OnboardingStatus }>("/api/onboarding/status"),

  completeOnboarding: (payload?: {
    skipped?: boolean;
    harness?: string;
    workspaceType?: "personal" | "team";
  }) =>
    request<{ onboarding: OnboardingStatus }>("/api/onboarding/complete", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),

  trackOnboardingEvent: (eventType: OnboardingEventType, metadata?: Record<string, unknown>) => {
    void request<{ ok: boolean }>("/api/onboarding/event", {
      method: "POST",
      body: JSON.stringify({ eventType, metadata }),
    }).catch(() => {
      // ignore analytics network failures
    });
  },

  trackEvent: (eventType: string, metadata?: Record<string, unknown>) => {
    void fetch("/api/analytics/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventType,
        path: typeof window !== "undefined" ? window.location.pathname : "/",
        referrer: typeof document !== "undefined" ? document.referrer || undefined : undefined,
        metadata,
      }),
    }).catch(() => {
      // ignore analytics network failures
    });
  },
};
