import { captureError } from "../lib/monitoring.js";
import { TURNSTILE_ERROR, turnstileSiteKey, verifyTurnstile } from "../lib/turnstile.js";
import type { Context } from "hono";
import {
  AdminActivityWindowValues,
  type AdminActivityWindow,
  AdminCrmBillingEventFilterValues,
  AdminDashboardWindowSchema,
  CrmLeadSourceValues,
  CrmLeadStageValues,
  CrmNoteEntityTypeValues,
  DocTierSchema,
  HarnessSchema,
  InviteStatusSchema,
  InviteWhoCanInviteSchema,
  MemoryKindSchema,
  MemoryScopeInputSchema,
  SearchScopeInputSchema,
  ToolKindSchema,
  ToolScriptRuntimeSchema,
  ToolTransportSchema,
  UserLifecycleStageValues,
  type AdminCrmBillingEventFilter,
  type AdminCrmLeadsSortBy,
  type AdminCrmSortDir,
  type AdminCrmUsersSortBy,
  type AdminCrmWorkspacesSortBy,
  type CrmLeadSource,
  type CrmLeadStage,
  type CrmNoteEntityType,
  type PlanId,
  type UserLifecycleStage,
  type UserPrincipal,
  WorkspaceDefaultRoleSchema,
  WorkspaceRoleSchema,
  WorkspaceStatsWindowSchema,
} from "@memonix/shared";
import { Hono } from "hono";
import {
  assertCanAddGroupMember,
  assertCanCreateAgentToken,
  assertCanCreateGroup,
  assertCanCreateProject,
  DISPOSABLE_EMAIL_ERROR,
  edition,
  effectivePlan,
  isDisposableEmail,
  maxUploadBytesFor,
  recordActivationEvent,
  type RouteContext,
} from "../edition.js";
import { PlanLimitError } from "../lib/planLimitError.js";
import { recordPageEvent } from "../services/pageEvents.js";
import { z } from "zod";
import { isAdminConsoleEnabled } from "../config.js";
import type { DbClient } from "../db/client.js";
import {
  type AuthMethod,
  generateApiToken,
  hashPassword,
  isInstanceAdminEmail,
  isReservedAdminEmail,
  loadPrincipalByUserId,
  lockPrincipalToWorkspace,
  newId,
  resolvePrincipalFromBearerWithMeta,
  issueSessionToken,
  verifyPassword,
  verifySessionTokenWithVersion,
} from "../lib/auth.js";
import { checkPassword, issueCode, verifyCode } from "../lib/authCodes.js";
import { INPUT_LIMITS, InputLimitError } from "../lib/inputLimits.js";
import { FileExtractError } from "../lib/fileExtract.js";
import { uploadDocument } from "../services/docUpload.js";
import { uploadSkill } from "../services/skillUpload.js";
import {
  buildGithubAuthorizeUrl,
  buildGoogleAuthorizeUrl,
  consumeOAuthExchangeCode,
  createOAuthState,
  fetchGithubOAuthProfile,
  fetchGoogleOAuthProfile,
  getAppOrigin,
  getEnabledOAuthProviders,
  isGithubOAuthConfigured,
  isGoogleOAuthConfigured,
  issueOAuthExchangeCode,
  OAUTH_STATE_COOKIE,
  OAuthError,
  type OAuthProvider,
  parseCookieHeader,
  resolveOrCreateOAuthUser,
  sanitizeNextPath,
  verifyOAuthState,
} from "../lib/oauth.js";
import {
  DEFAULT_RATE_LIMITS,
  getClientIp,
  ipRateLimitMiddleware,
  TokenBucketLimiter,
  type RateLimitOptions,
} from "../lib/rateLimit.js";
import { sendEmail } from "../lib/email.js";
import { accountDeletedEmail, passwordChangedEmail, welcomeEmail } from "../lib/emailTemplates.js";
import {
  AccountDeletionBlockedError,
  deleteAccount,
  exportAccountData,
  planAccountDeletion,
} from "../services/account.js";
import {
  deleteMemory,
  getConversation,
  listConversations,
  logConversation,
  restoreMemory,
  saveMemory,
  searchMemory,
  updateMemory,
} from "../services/memory.js";
import {
  completeOnboarding,
  getOnboardingStatus,
  ONBOARDING_EVENT_TYPES,
  recordFirstMcpCallEventOnce,
} from "../services/onboarding.js";
import {
  getPromptContextSettings,
  lookupPromptContext,
  PROMPT_CONTEXT_MAX_TOKENS,
  PROMPT_CONTEXT_MIN_TOKENS,
  updatePromptContextSettings,
} from "../services/contextLookup.js";
import { listWorkspaceAuditLog, recordAuditEvent } from "../services/auditLog.js";
import { consumeUploadToken, isUploadToken, type UploadDefaults } from "../services/uploadTokens.js";
import {
  createProject,
  ProjectConflictError,
  ProjectInputError,
  type ProjectRecord,
} from "../services/projects.js";
import {
  getWorkspaceRetentionSettings,
  MAX_SESSION_RETENTION_DAYS,
  MIN_SESSION_RETENTION_DAYS,
  updateWorkspaceRetentionSettings,
} from "../services/sessionRetention.js";
import {
  acceptInviteByToken,
  applyVerifiedDomainAutoJoin,
  approveInvite,
  createTeamInvite,
  createWorkspaceInvite,
  getInvitePreviewByToken,
  InviteError,
  listTeamInvites,
  listWorkspaceInvites,
  rejectInvite,
  resendInvite,
  revokeInvite,
} from "../services/invites.js";
import {
  getWorkspaceInvitePolicy,
  updateWorkspaceInvitePolicy,
} from "../services/invitePolicy.js";
import {
  deleteWorkspaceContent,
  listWorkspaceGovernanceContent,
  listWorkspaceGovernanceTools,
  listWorkspaceTokens,
  retractWorkspaceContent,
  revokeWorkspaceToken,
  setWorkspaceToolApproval,
  type WorkspaceContentType,
} from "../services/workspaceAdmin.js";
import { deleteDocument, ingestDocument, listDocuments, searchDocs } from "../services/rag.js";
import { AccessError, requireNotViewer, resolveWorkspaceId } from "../services/scope.js";
import { createTool, deleteTool, getTool, listTools, updateTool } from "../services/tools.js";
import {
  createPersonalTenant,
  createWorkspace,
  createTeamWorkspace,
  deleteWorkspace,
  getWorkspaceSession,
  getWorkspaceStats,
  listWorkspaces,
  listWorkspaceSessions,
  removeWorkspaceMember,
  requireAdministeredWorkspace,
  requireOwnedWorkspace,
  setWorkspaceMember,
  transferWorkspaceOwnership,
  updateWorkspace,
} from "../services/workspaces.js";
import {
  deleteSkill,
  deleteSkillFile,
  getSkill,
  listSkillFiles,
  listSkillVersions,
  moveSkill,
  searchSkills,
  setSkillPreference,
  slugify,
  upsertSkill,
  upsertSkillFile,
} from "../services/skills.js";

export type ApiEnv = AppEnv;

type AppEnv = {
  Variables: {
    principal: UserPrincipal;
    /** The principal before any workspace lock; /me lists every workspace from it. */
    unlockedPrincipal: UserPrincipal;
    authMethod: AuthMethod;
    /** Form-field defaults from a one-time upload token (MNX-092 upload_url). */
    uploadDefaults?: UploadDefaults;
  };
};

export function createApiRouter(
  db: DbClient,
  options?: { rateLimit?: RateLimitOptions },
): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  if (options?.rateLimit?.enabled !== false) {
    const limiter =
      options?.rateLimit?.limiter ?? new TokenBucketLimiter({ now: options?.rateLimit?.now });
    api.use(
      "*",
      ipRateLimitMiddleware(
        limiter,
        "api_global",
        options?.rateLimit?.limits?.apiIp ?? DEFAULT_RATE_LIMITS.apiIp,
      ),
    );
    api.use(
      "/auth/*",
      ipRateLimitMiddleware(limiter, "auth", options?.rateLimit?.limits?.auth ?? DEFAULT_RATE_LIMITS.auth),
    );
    api.use(
      "/self-host/inquiry",
      ipRateLimitMiddleware(
        limiter,
        "self_host_inquiry",
        options?.rateLimit?.limits?.selfHostInquiry ?? DEFAULT_RATE_LIMITS.selfHostInquiry,
      ),
    );
    api.use(
      "/analytics/event",
      ipRateLimitMiddleware(
        limiter,
        "analytics_event",
        options?.rateLimit?.limits?.analyticsEvent ?? DEFAULT_RATE_LIMITS.analyticsEvent,
      ),
    );
  }

  api.onError((err, c) => {
    for (const map of edition().apiErrorMappers) {
      const res = map(err, c);
      if (res) return res;
    }
    if (err instanceof AccessError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof InviteError) {
      return c.json({ error: err.message, ...(err.details ?? {}) }, err.status);
    }
    if (err instanceof OAuthError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof PlanLimitError) {
      return c.json(err.toRestBody(), 402);
    }
    if (err instanceof InputLimitError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof FileExtractError) {
      return c.json({ error: err.message }, err.status);
    }
    console.error("[api] Unhandled error:", err);
    captureError(err, { route: c.req.routePath || c.req.path, method: c.req.method });
    return c.json({ error: "Internal server error" }, 500);
  });

  // Cloudflare Turnstile on the public browser forms (MNX-039). No-op unless configured.
  // The form sends the widget's token as `turnstileToken` in the JSON body.
  async function rejectBot(c: Context<AppEnv>, body: unknown): Promise<Response | null> {
    const token = (body as { turnstileToken?: unknown } | null)?.turnstileToken;
    const result = await verifyTurnstile(token, getClientIp(c));
    if (result.ok) return null;
    return c.json({ error: TURNSTILE_ERROR, turnstileRequired: true }, 403);
  }
  const routeCtx: RouteContext = { db, rejectBot };

  // ── Public Auth Endpoints ───────────────────────────────────────────────
  api.post("/auth/login", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const bot = await rejectBot(c, body);
    if (bot) return bot;
    const parsed = z
      .object({
        email: z.string().email(),
        password: z.string().min(1),
      })
      .safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid email or password format" }, 400);
    }

    const res = await db.query<{
      id: string;
      email: string;
      password_hash: string;
      email_verified_at: string | null;
      suspended_at: string | null;
    }>(
      `SELECT id, email, password_hash, email_verified_at, suspended_at FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [parsed.data.email],
    );
    const user = res.rows[0];
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      return c.json({ error: "Invalid email or password" }, 401);
    }

    if (user.suspended_at) {
      return c.json({ error: "This account has been suspended. Contact support for help." }, 403);
    }

    // Unverified sign-ups never get a session: send a fresh code and ask for it.
    if (!user.email_verified_at) {
      await issueCode(db, { id: user.id, email: user.email }, "signup", getClientIp(c));
      return c.json(
        { error: "Confirm your email first. We sent you a new code.", verificationRequired: true },
        403,
      );
    }

    await applyVerifiedDomainAutoJoin(db, user.id, user.email, { ip: getClientIp(c) });
    const principal = await loadPrincipalByUserId(db, user.id);
    const token = await issueSessionToken(db, user.id);
    return c.json({ token, principal });
  });

  // Passwordless sign-in, step 1: always answers the same so it can't reveal who has an account.
  api.post("/auth/code/request", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const bot = await rejectBot(c, body);
    if (bot) return bot;
    const parsed = z.object({ email: z.string().email() }).safeParse(body);
    if (!parsed.success) return c.json({ error: "Enter a valid email address" }, 400);

    const res = await db.query<{
      id: string;
      email: string;
      email_verified_at: string | null;
      suspended_at: string | null;
    }>(
      `SELECT id, email, email_verified_at, suspended_at FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [parsed.data.email],
    );
    const user = res.rows[0];
    if (user && !user.suspended_at) {
      await issueCode(db, user, user.email_verified_at ? "login" : "signup", getClientIp(c));
    }
    return c.json({ ok: true, message: "If that email has an account, we sent a sign-in code." });
  });

  // Passwordless sign-in, step 2 (also confirms the email of a new sign-up).
  api.post("/auth/code/verify", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({ email: z.string().email(), code: z.string().trim().regex(/^\d{6}$/) })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: "Enter the 6-digit code from the email" }, 400);

    const res = await db.query<{
      id: string;
      email: string;
      name: string;
      email_verified_at: string | null;
      suspended_at: string | null;
    }>(
      `SELECT id, email, name, email_verified_at, suspended_at FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [parsed.data.email],
    );
    const user = res.rows[0];
    if (!user || !(await verifyCode(db, user.id, parsed.data.code))) {
      return c.json({ error: "That code is wrong or has expired. Request a new one." }, 401);
    }
    if (user.suspended_at) {
      return c.json({ error: "This account has been suspended. Contact support for help." }, 403);
    }

    const isFirstVerification = !user.email_verified_at;
    await db.query(
      `UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1`,
      [user.id],
    );
    if (isFirstVerification) {
      await sendEmail({ to: user.email, ...welcomeEmail({ name: user.name }) });
    }
    await recordActivationEvent(db, user.id, "verified", { method: "email_code" });
    await applyVerifiedDomainAutoJoin(db, user.id, user.email, { ip: getClientIp(c) });
    const principal = await loadPrincipalByUserId(db, user.id);
    const token = await issueSessionToken(db, user.id, "code");
    return c.json({ token, principal });
  });

  api.post("/auth/register", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({
        name: z.string().trim().min(2).max(80),
        email: z.string().email(),
        password: z.string().max(128),
      })
      .safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid registration payload" }, 400);
    }

    const bot = await rejectBot(c, body);
    if (bot) return bot;
    if (isDisposableEmail(parsed.data.email)) {
      return c.json({ error: DISPOSABLE_EMAIL_ERROR, disposableEmail: true }, 400);
    }

    // Admin emails are reserved and can never be claimed via public sign-up
    // (prevents admin-console account takeover).
    if (await isReservedAdminEmail(db, parsed.data.email)) {
      return c.json({ error: "This email address is reserved." }, 403);
    }

    const passwordError = checkPassword(parsed.data.password, parsed.data.email);
    if (passwordError) return c.json({ error: passwordError }, 400);

    const existing = await db.query<{ id: string; email: string; email_verified_at: string | null }>(
      `SELECT id, email, email_verified_at FROM users WHERE lower(email) = lower($1)`,
      [parsed.data.email],
    );
    const prior = existing.rows[0];
    if (prior?.email_verified_at) {
      return c.json({ error: "An account with this email already exists" }, 409);
    }
    if (prior) {
      // A sign-up that was never confirmed: whoever proves the inbox owns it, so let the
      // new attempt replace the name and password and send a fresh code.
      await db.query(`UPDATE users SET name = $2, password_hash = $3 WHERE id = $1`, [
        prior.id,
        parsed.data.name,
        hashPassword(parsed.data.password),
      ]);
      await issueCode(db, prior, "signup", getClientIp(c));
      return c.json({ verificationRequired: true, email: prior.email }, 202);
    }

    const email = parsed.data.email.toLowerCase();
    const { userId } = await createPersonalTenant(db, {
      name: parsed.data.name,
      email,
      passwordHash: hashPassword(parsed.data.password),
    });

    await issueCode(db, { id: userId, email }, "signup", getClientIp(c));
    return c.json({ verificationRequired: true, email }, 202);
  });

  // Change password from Settings. Signs out every other session, keeps this one.
  api.post("/auth/password", async (c) => {
    const bearer = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
    const resolved = await resolvePrincipalFromBearerWithMeta(db, bearer);
    const session = verifySessionTokenWithVersion(bearer);
    if (!resolved || resolved.authMethod !== "session" || !session) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({ currentPassword: z.string().optional(), newPassword: z.string().max(128) })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid payload" }, 400);

    const { userId, email } = resolved.principal;
    const userRes = await db.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE id = $1`,
      [userId],
    );
    const row = userRes.rows[0];
    if (!row) return c.json({ error: "Unauthorized" }, 401);
    // The current password is required, unless THIS session was opened with an email code in
    // the last 15 minutes (the "forgot my password" path: the inbox was just proven).
    const freshCodeSession =
      session.method === "code" && Date.now() - session.issuedAt < 15 * 60 * 1000;
    const currentOk = parsed.data.currentPassword
      ? verifyPassword(parsed.data.currentPassword, row.password_hash)
      : freshCodeSession;
    if (!currentOk) {
      return c.json({ error: "Current password is wrong. Forgot it? Sign in with an email code first." }, 403);
    }

    const passwordError = checkPassword(parsed.data.newPassword, email);
    if (passwordError) return c.json({ error: passwordError }, 400);

    await db.query(
      `UPDATE users SET password_hash = $2, session_version = session_version + 1 WHERE id = $1`,
      [userId, hashPassword(parsed.data.newPassword)],
    );
    await sendEmail({
      to: email,
      ...passwordChangedEmail(),
    });
    const token = await issueSessionToken(db, userId);
    return c.json({ ok: true, token });
  });

  // ── OAuth Endpoints (GitHub & Google) ───────────────────────────────────
  api.get("/auth/providers", (c) => {
    return c.json({ ...getEnabledOAuthProviders(), turnstileSiteKey: turnstileSiteKey() });
  });

  const oauthProvidersConfig: Record<
    OAuthProvider,
    {
      label: string;
      isConfigured: () => boolean;
      buildAuthorizeUrl: (state: string, codeChallenge: string) => string;
      fetchProfile: (code: string, codeVerifier?: string) => Promise<Awaited<ReturnType<typeof fetchGithubOAuthProfile>>>;
    }
  > = {
    github: {
      label: "GitHub",
      isConfigured: isGithubOAuthConfigured,
      buildAuthorizeUrl: (state) => buildGithubAuthorizeUrl(state),
      fetchProfile: (code) => fetchGithubOAuthProfile(code),
    },
    google: {
      label: "Google",
      isConfigured: isGoogleOAuthConfigured,
      buildAuthorizeUrl: (state, codeChallenge) => buildGoogleAuthorizeUrl(state, codeChallenge),
      fetchProfile: (code, codeVerifier) => fetchGoogleOAuthProfile(code, codeVerifier),
    },
  };

  for (const provider of ["github", "google"] as const) {
    const providerCfg = oauthProvidersConfig[provider];

    api.get(`/auth/oauth/${provider}/start`, (c) => {
      if (!providerCfg.isConfigured()) {
        return c.json({ error: `${providerCfg.label} sign-in is not configured on this server.` }, 503);
      }
      const next = c.req.query("next");
      const { state, cookieValue, codeChallenge } = createOAuthState(provider, next);
      const authorizeUrl = providerCfg.buildAuthorizeUrl(state, codeChallenge);
      const isSecure =
        c.req.url.startsWith("https://") ||
        c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
      const cookie = `${OAUTH_STATE_COOKIE}=${encodeURIComponent(cookieValue)}; HttpOnly; SameSite=Lax; Path=/api/auth/oauth; Max-Age=600${isSecure ? "; Secure" : ""}`;
      c.header("Set-Cookie", cookie);
      return c.redirect(authorizeUrl, 302);
    });

    api.get(`/auth/oauth/${provider}/callback`, async (c) => {
      const appOrigin = getAppOrigin();
      const isSecure =
        c.req.url.startsWith("https://") ||
        c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
      const clearCookie = `${OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/oauth; Max-Age=0${isSecure ? "; Secure" : ""}`;
      c.header("Set-Cookie", clearCookie);

      const redirectWithError = (nextPath: string, message: string) => {
        const target = new URL(sanitizeNextPath(nextPath), appOrigin);
        target.searchParams.set("oauth_error", message);
        return c.redirect(target.toString(), 302);
      };

      const stateParam = c.req.query("state");
      const cookieVal = parseCookieHeader(c.req.header("Cookie"), OAUTH_STATE_COOKIE);
      let safeNext = "/auth";

      try {
        const verifiedState = verifyOAuthState(stateParam, provider, cookieVal);
        safeNext = verifiedState.next;

        const oauthError = c.req.query("error");
        if (oauthError) {
          const desc =
            oauthError === "access_denied"
              ? `${providerCfg.label} sign-in was canceled.`
              : c.req.query("error_description") || `${providerCfg.label} sign-in failed.`;
          return redirectWithError(safeNext, desc);
        }

        const code = c.req.query("code")?.trim();
        if (!code) {
          return redirectWithError(safeNext, `Missing authorization code from ${providerCfg.label}.`);
        }

        const profile = await providerCfg.fetchProfile(code, verifiedState.codeVerifier);
        const { userId } = await resolveOrCreateOAuthUser(db, profile, getClientIp(c));
        const exchangeCode = await issueOAuthExchangeCode(db, userId, provider);

        const target = new URL(safeNext, appOrigin);
        target.searchParams.set("oauth_code", exchangeCode);
        return c.redirect(target.toString(), 302);
      } catch (err) {
        const message =
          err instanceof OAuthError
            ? err.message
            : `Unable to complete ${providerCfg.label} sign-in. Please try again.`;
        return redirectWithError(safeNext, message);
      }
    });
  }

  api.post("/auth/oauth/exchange", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = z.object({ code: z.string().min(1).max(256) }).safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid sign-in code" }, 400);
    }
    const consumed = await consumeOAuthExchangeCode(db, parsed.data.code);
    if (!consumed) {
      return c.json({ error: "Sign-in link expired or already used. Please try again." }, 401);
    }
    const principal = await loadPrincipalByUserId(db, consumed.userId);
    if (!principal) {
      return c.json({ error: "Account not found" }, 401);
    }
    const token = await issueSessionToken(db, consumed.userId, "oauth");
    return c.json({ token, principal });
  });

  // Hosted-cloud public routes (analytics events, self-host inquiry, public plans); none in core.
  for (const hook of edition().publicApiRoutes) hook(api, routeCtx);

  // ── Public Invitation Preview ───────────────────────────────────────────
  api.get("/invites/:token", async (c) => {
    const invite = await getInvitePreviewByToken(db, c.req.param("token"));
    return c.json({ invite });
  });

  // ── Authenticated Middleware ────────────────────────────────────────────
  api.use("/*", async (c, next) => {
    const authHeader = c.req.header("Authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    // One-time upload tokens (MNX-092) work only for one POST to the upload endpoint they were made for.
    if (isUploadToken(bearer.trim())) {
      const target = c.req.path.endsWith("/docs/upload")
        ? "docs"
        : c.req.path.endsWith("/skills/upload")
          ? "skills"
          : null;
      const grant = target && c.req.method === "POST" ? await consumeUploadToken(db, bearer.trim(), target) : null;
      if (!grant) return c.json({ error: "Upload token is invalid, expired, already used or not valid here." }, 401);
      c.set("principal", grant.principal);
      c.set("unlockedPrincipal", grant.principal);
      c.set("authMethod", "api_token");
      c.set("uploadDefaults", grant.defaults);
      await next();
      return;
    }
    const resolved = await resolvePrincipalFromBearerWithMeta(db, bearer);
    if (!resolved) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    let principal = resolved.principal;
    // Dashboard sessions of users who belong to several workspaces send the workspace
    // they picked at sign-in. The session is then confined to it, like a locked API key.
    // /me still lists every workspace (from unlockedPrincipal) so the picker can switch.
    // X-MyMem-Workspace is the pre-MNX-054 name, still sent by browser tabs on the old bundle.
    const lockHeader = (c.req.header("X-Memonix-Workspace") ?? c.req.header("X-MyMem-Workspace"))?.trim();
    if (lockHeader && resolved.authMethod === "session") {
      const wsId = await resolveWorkspaceId(db, principal.orgId, lockHeader, principal.workspaceIds);
      const locked = wsId ? await lockPrincipalToWorkspace(db, principal, wsId) : null;
      if (locked) {
        principal = locked;
      } else if (!c.req.path.endsWith("/me")) {
        // /me answers unlocked instead, so a stale pick sends the user back to the picker.
        return c.json({ error: "Workspace not found or you are not a member" }, 403);
      }
    }
    c.set("principal", principal);
    c.set("unlockedPrincipal", resolved.principal);
    c.set("authMethod", resolved.authMethod);
    await next();
    c.res.headers.set("X-Memonix-User-Id", resolved.principal.userId);
    c.res.headers.set("X-Memonix-Org-Id", resolved.principal.orgId);
  });

  // ── Account: GDPR export + deletion (MNX-042) ───────────────────────────
  // Dashboard sessions only: an API key must not be able to export or delete the account.
  api.get("/account/deletion", async (c) => {
    if (c.get("authMethod") !== "session") return c.json({ error: "Sign in to the dashboard to do this" }, 403);
    const plan = await planAccountDeletion(db, c.get("unlockedPrincipal").userId);
    return c.json({
      blockers: plan.blockers,
      deletedWorkspaces: plan.deletedWorkspaces,
      leftWorkspaces: plan.leftWorkspaces.map(({ id, name }) => ({ id, name })),
    });
  });

  api.get("/account/export", async (c) => {
    if (c.get("authMethod") !== "session") return c.json({ error: "Sign in to the dashboard to do this" }, 403);
    const data = await exportAccountData(db, c.get("unlockedPrincipal").userId);
    const day = new Date().toISOString().slice(0, 10);
    c.header("Content-Disposition", `attachment; filename="memonix-data-export-${day}.json"`);
    c.header("Cache-Control", "no-store");
    return c.body(JSON.stringify(data, null, 2), 200, { "Content-Type": "application/json; charset=utf-8" });
  });

  // Confirmation: the account email typed back, plus the current password, unless this
  // session was opened with an email code or OAuth in the last 15 minutes.
  api.delete("/account", async (c) => {
    if (c.get("authMethod") !== "session") return c.json({ error: "Sign in to the dashboard to do this" }, 403);
    const principal = c.get("unlockedPrincipal");
    const body = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({ confirmEmail: z.string().max(320), password: z.string().max(128).optional() })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid payload" }, 400);
    if (parsed.data.confirmEmail.trim().toLowerCase() !== principal.email.toLowerCase()) {
      return c.json({ error: "Type your account email exactly to confirm" }, 400);
    }

    const bearer = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
    const session = verifySessionTokenWithVersion(bearer);
    const userRes = await db.query<{ name: string; password_hash: string }>(
      `SELECT name, password_hash FROM users WHERE id = $1`,
      [principal.userId],
    );
    const row = userRes.rows[0];
    if (!row || !session) return c.json({ error: "Unauthorized" }, 401);
    const freshSession =
      (session.method === "code" || session.method === "oauth") &&
      Date.now() - session.issuedAt < 15 * 60 * 1000;
    const confirmed = parsed.data.password
      ? verifyPassword(parsed.data.password, row.password_hash)
      : freshSession;
    if (!confirmed) {
      return c.json(
        {
          error:
            "Password is wrong. No password? Sign out, sign in again with an email code or GitHub/Google, then delete within 15 minutes.",
        },
        403,
      );
    }

    try {
      await deleteAccount(db, principal.userId);
    } catch (err) {
      if (err instanceof AccountDeletionBlockedError) {
        return c.json({ error: err.message, blockers: err.blockers }, 409);
      }
      throw err;
    }
    await sendEmail({ to: principal.email, ...accountDeletedEmail({ name: row.name }) }).catch((err) =>
      captureError(err, { route: "DELETE /api/account" }),
    );
    return c.json({ ok: true });
  });

  // ── Workspace Overview / Principal ──────────────────────────────────────
  api.get("/me", async (c) => {
    const principal = c.get("principal");
    const [orgRes, teamsRes, projectsRes, membersRes] = await Promise.all([
      db.query<{ id: string; slug: string; name: string }>(
        `SELECT id, slug, name FROM organizations WHERE id = $1`,
        [principal.orgId],
      ),
      db.query<{
        id: string;
        org_id: string;
        slug: string;
        name: string;
        member_count: string;
        created_at: string;
      }>(
        `SELECT t.id, t.org_id, t.slug, t.name, t.created_at,
                COUNT(tm.user_id)::text AS member_count
         FROM teams t
         LEFT JOIN team_members tm ON tm.team_id = t.id
         WHERE t.org_id = $1 OR t.id = ANY($2::text[])
         GROUP BY t.id
         ORDER BY t.created_at ASC`,
        [principal.orgId, principal.teamIds],
      ),
      db.query<{
        id: string;
        org_id: string;
        team_id: string | null;
        slug: string;
        name: string;
        repo_url: string | null;
        description: string | null;
        created_at: string;
      }>(
        `SELECT * FROM projects
         WHERE org_id = $1 OR id = ANY($2::text[])
         ORDER BY created_at ASC`,
        [principal.orgId, principal.projectIds],
      ),
      db.query<{ id: string; name: string; email: string; role: string }>(
        `SELECT id, name, email, role FROM users WHERE org_id = $1 ORDER BY created_at ASC`,
        [principal.orgId],
      ),
    ]);

    // Under a workspace lock only that workspace's groups and projects are listed.
    const locked = !!principal.lockedWorkspaceId;
    const visibleTeams = teamsRes.rows.filter(
      (t) =>
        principal.teamIds.includes(t.id) ||
        (!locked && principal.role === "admin" && t.org_id === principal.orgId),
    );
    const visibleProjects = projectsRes.rows.filter(
      (p) =>
        principal.projectIds.includes(p.id) ||
        (!locked && principal.role === "admin" && p.org_id === principal.orgId),
    );

    const visibleTeamIds = visibleTeams.map((t) => t.id);
    const visibleProjectIds = visibleProjects.map((p) => p.id);

    const [teamMembersRes, projectMembersRes, workspaces, plan, onboarding] = await Promise.all([
      visibleTeamIds.length > 0
        ? db.query<{
            team_id: string;
            user_id: string;
            name: string;
            email: string;
            role: string;
          }>(
            `SELECT tm.team_id, u.id AS user_id, u.name, u.email, tm.role
             FROM team_members tm
             JOIN users u ON u.id = tm.user_id
             WHERE tm.team_id = ANY($1::text[])
             ORDER BY u.created_at ASC`,
            [visibleTeamIds],
          )
        : Promise.resolve({ rows: [] }),
      visibleProjectIds.length > 0
        ? db.query<{
            project_id: string;
            user_id: string;
            name: string;
            email: string;
            role: string;
          }>(
            `SELECT pm.project_id, u.id AS user_id, u.name, u.email, pm.role
             FROM project_members pm
             JOIN users u ON u.id = pm.user_id
             WHERE pm.project_id = ANY($1::text[])
             ORDER BY u.created_at ASC`,
            [visibleProjectIds],
          )
        : Promise.resolve({ rows: [] }),
      listWorkspaces(db, c.get("unlockedPrincipal")),
      // The plan of the workspace this session works on: a team workspace's own plan
      // (or the user's Pro if higher, as plan limits do), Personal's Free / Pro otherwise.
      effectivePlan(db, {
        userId: principal.userId,
        workspaceId: principal.defaultWorkspaceId,
      }),
      getOnboardingStatus(db, principal.userId),
    ]);

    const teamMembersMap = new Map<
      string,
      Array<{ userId: string; name: string; email: string; role: string }>
    >();
    for (const row of teamMembersRes.rows) {
      const list = teamMembersMap.get(row.team_id) ?? [];
      list.push({ userId: row.user_id, name: row.name, email: row.email, role: row.role });
      teamMembersMap.set(row.team_id, list);
    }

    const projectMembersMap = new Map<
      string,
      Array<{ userId: string; name: string; email: string; role: string }>
    >();
    for (const row of projectMembersRes.rows) {
      const list = projectMembersMap.get(row.project_id) ?? [];
      list.push({ userId: row.user_id, name: row.name, email: row.email, role: row.role });
      projectMembersMap.set(row.project_id, list);
    }

    return c.json({
      principal,
      adminConsoleEnabled: isAdminConsoleEnabled(),
      organization: orgRes.rows[0] ?? null,
      plan,
      onboarding,
      workspaces,
      teams: visibleTeams.map((t) => ({
        id: t.id,
        orgId: t.org_id,
        slug: t.slug,
        name: t.name,
        memberCount: Number(t.member_count),
        members: teamMembersMap.get(t.id) ?? [],
        createdAt: new Date(t.created_at).toISOString(),
      })),
      projects: visibleProjects.map((p) => ({
        id: p.id,
        orgId: p.org_id,
        teamId: p.team_id,
        slug: p.slug,
        name: p.name,
        repoUrl: p.repo_url,
        description: p.description,
        members: projectMembersMap.get(p.id) ?? [],
        createdAt: new Date(p.created_at).toISOString(),
      })),
      members: membersRes.rows,
    });
  });

  // ── Prompt context lookup (MNX-094) ─────────────────────────────────────
  // Called by the Claude Code UserPromptSubmit hook on every prompt; must stay fast.
  api.post("/context/lookup", async (c) => {
    const parsed = z
      .object({
        prompt: z.string().max(20_000),
        workspace: z.string().max(200).optional(),
        exclude: z.array(z.string().max(200)).max(500).optional(),
        max_tokens: z.number().int().min(PROMPT_CONTEXT_MIN_TOKENS).max(PROMPT_CONTEXT_MAX_TOKENS).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid lookup payload" }, 400);
    const result = await lookupPromptContext(db, c.get("principal"), {
      prompt: parsed.data.prompt,
      workspace: parsed.data.workspace,
      exclude: parsed.data.exclude,
      maxTokens: parsed.data.max_tokens,
    });
    return c.json(result);
  });

  api.get("/settings/prompt-context", async (c) => {
    return c.json(await getPromptContextSettings(db, c.get("principal").userId));
  });

  api.put("/settings/prompt-context", async (c) => {
    const parsed = z
      .object({
        enabled: z.boolean().optional(),
        maxTokens: z.number().int().min(PROMPT_CONTEXT_MIN_TOKENS).max(PROMPT_CONTEXT_MAX_TOKENS).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid prompt context settings" }, 400);
    return c.json(await updatePromptContextSettings(db, c.get("principal").userId, parsed.data));
  });

  // ── Onboarding Wizard (MNX-041) ─────────────────────────────────────────
  api.get("/onboarding/status", async (c) => {
    const principal = c.get("principal");
    const onboarding = await getOnboardingStatus(db, principal.userId);
    if (onboarding.firstMcpCall.detected) {
      await recordFirstMcpCallEventOnce(db, principal.userId, {
        method: onboarding.firstMcpCall.method,
        tool: onboarding.firstMcpCall.tool,
        userAgent: onboarding.firstMcpCall.userAgent,
        country: c.req.header("CF-IPCountry") ?? null,
      }).catch(() => {});
    }
    return c.json({ onboarding });
  });

  api.post("/onboarding/complete", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        skipped: z.boolean().optional(),
        harness: z.string().max(40).optional(),
        workspaceType: z.enum(["personal", "team"]).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: "Invalid onboarding completion payload" }, 400);
    }
    const onboarding = await completeOnboarding(db, principal.userId, {
      skipped: parsed.data.skipped,
      harness: parsed.data.harness ?? null,
      workspaceType: parsed.data.workspaceType ?? null,
      userAgent: c.req.header("User-Agent") ?? null,
      country: c.req.header("CF-IPCountry") ?? null,
    });
    return c.json({ onboarding });
  });

  api.post("/onboarding/event", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        eventType: z.enum(ONBOARDING_EVENT_TYPES),
        metadata: z.record(z.unknown()).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: "Invalid onboarding event payload" }, 400);
    }
    await recordPageEvent(db, {
      eventType: parsed.data.eventType,
      path: "/app",
      userId: principal.userId,
      userAgent: c.req.header("User-Agent") ?? null,
      country: c.req.header("CF-IPCountry") ?? null,
      metadata: parsed.data.metadata,
    }).catch(() => {});
    return c.json({ ok: true }, 202);
  });

  // Look up an EXISTING user in the org by email. Never creates user rows without consent.
  async function findExistingOrgUser(
    orgId: string,
    email: string,
  ): Promise<{ id: string; name: string; email: string; role: string } | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await db.query<{ id: string; name: string; email: string; role: string }>(
      `SELECT id, name, email, role FROM users WHERE org_id = $1 AND lower(email) = $2 LIMIT 1`,
      [orgId, normalizedEmail],
    );
    return existing.rows[0] ?? null;
  }

  // ── Workspaces ──────────────────────────────────────────────────────────
  // Org admins create workspaces; workspace admins manage members, workspace-scoped
  // content, sessions, and stats. Members get read access plus per-user skill toggles.
  api.get("/workspaces", async (c) => {
    return c.json({ workspaces: await listWorkspaces(db, c.get("principal")) });
  });

  api.post("/workspaces", async (c) => {
    const parsed = z
      .object({ name: z.string().min(2).max(100), description: z.string().max(400).optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid workspace payload" }, 400);
    const workspace = await createWorkspace(db, c.get("principal"), parsed.data, { ip: getClientIp(c) });
    return c.json(workspace, 201);
  });

  api.patch("/workspaces/:workspaceId", async (c) => {
    const parsed = z
      .object({
        name: z.string().min(2).max(100).optional(),
        slug: z.string().min(2).max(60).optional(),
        description: z.string().max(400).nullable().optional(),
        defaultRole: WorkspaceDefaultRoleSchema.optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid workspace payload" }, 400);
    const workspace = await updateWorkspace(db, c.get("principal"), c.req.param("workspaceId"), parsed.data, {
      ip: getClientIp(c),
    });
    return c.json({ ok: true, workspace });
  });

  api.delete("/workspaces/:workspaceId", async (c) => {
    const deleted = await deleteWorkspace(db, c.get("principal"), c.req.param("workspaceId"), {
      ip: getClientIp(c),
    });
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  api.post("/workspaces/:workspaceId/transfer-ownership", async (c) => {
    const parsed = z
      .object({ userId: z.string().min(1) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Target userId is required" }, 400);
    const result = await transferWorkspaceOwnership(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsed.data.userId,
      { ip: getClientIp(c) },
    );
    return c.json({ ok: true, ...result });
  });

  // Creates a team workspace in its own organization (path kept for the web app, MNX-083: core).
  api.post("/billing/workspaces", async (c) => {
    const parsed = z
      .object({ name: z.string().trim().min(2).max(100) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Workspace name must be 2-100 characters" }, 400);
    const workspace = await createTeamWorkspace(db, c.get("unlockedPrincipal"), parsed.data, {
      ip: getClientIp(c),
    });
    return c.json({ workspace }, 201);
  });

  api.post("/workspaces/:workspaceId/members", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        email: z.string().email(),
        name: z.string().max(80).optional(),
        role: WorkspaceRoleSchema.optional().default("member"),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Valid email is required" }, 400);

    // Authorize before looking up any user record
    await requireAdministeredWorkspace(db, principal, c.req.param("workspaceId"));
    const user = await findExistingOrgUser(principal.orgId, parsed.data.email);
    if (!user) {
      return c.json(
        {
          error: "No user with that email exists in this organization. Send an invitation instead.",
          code: "INVITE_REQUIRED",
        },
        404,
      );
    }
    await setWorkspaceMember(db, principal, c.req.param("workspaceId"), user.id, parsed.data.role, {
      ip: getClientIp(c),
    });
    return c.json(
      { member: { userId: user.id, name: user.name, email: user.email, role: parsed.data.role } },
      201,
    );
  });

  // ── Workspace Invite Policy (MNX-057) ──────────────────────────────────
  api.get("/workspaces/:workspaceId/invite-policy", async (c) => {
    const policy = await getWorkspaceInvitePolicy(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
    );
    return c.json({ policy });
  });

  api.patch("/workspaces/:workspaceId/invite-policy", async (c) => {
    const parsed = z
      .object({
        allowedDomains: z.array(z.string().max(253)).max(200).optional(),
        allowedEmails: z.array(z.string().max(320)).max(500).optional(),
        whoCanInvite: InviteWhoCanInviteSchema.optional(),
        requireApproval: z.boolean().optional(),
        autoJoinVerifiedDomains: z.boolean().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: "Invalid invite policy payload" }, 400);
    }
    const policy = await updateWorkspaceInvitePolicy(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsed.data,
      { ip: getClientIp(c) },
    );
    return c.json({ policy });
  });

  // ── Workspace Session Retention (MNX-021) ──────────────────────────────
  api.get("/workspaces/:workspaceId/retention", async (c) => {
    const retention = await getWorkspaceRetentionSettings(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
    );
    return c.json({ retention });
  });

  api.patch("/workspaces/:workspaceId/retention", async (c) => {
    const parsed = z
      .object({
        sessionRetentionDays: z
          .number()
          .int()
          .min(MIN_SESSION_RETENTION_DAYS)
          .max(MAX_SESSION_RETENTION_DAYS)
          .nullable(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        {
          error: `sessionRetentionDays must be null (indefinite) or an integer between ${MIN_SESSION_RETENTION_DAYS} and ${MAX_SESSION_RETENTION_DAYS}`,
        },
        400,
      );
    }
    const retention = await updateWorkspaceRetentionSettings(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsed.data.sessionRetentionDays,
      { ip: getClientIp(c) },
    );
    return c.json({ retention });
  });

  // ── Workspace & Group Invitations (MNX-011 / MNX-057) ───────────────────
  api.get("/workspaces/:workspaceId/invites", async (c) => {
    const rawStatus = c.req.query("status");
    let status: z.infer<typeof InviteStatusSchema> | undefined;
    if (rawStatus !== undefined && rawStatus !== "") {
      const parsedStatus = InviteStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        return c.json({ error: "Invalid invite status filter" }, 400);
      }
      status = parsedStatus.data;
    }
    const invites = await listWorkspaceInvites(db, c.get("principal"), c.req.param("workspaceId"), {
      status,
    });
    return c.json({ invites });
  });

  api.post("/workspaces/:workspaceId/invites", async (c) => {
    const parsed = z
      .object({
        email: z.string().email(),
        role: WorkspaceRoleSchema.optional().default("member"),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Valid email is required" }, 400);
    const result = await createWorkspaceInvite(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsed.data,
      { ip: getClientIp(c) },
    );
    return c.json(result, 201);
  });

  api.get("/teams/:teamId/invites", async (c) => {
    const invites = await listTeamInvites(db, c.get("principal"), c.req.param("teamId"));
    return c.json({ invites });
  });

  api.post("/teams/:teamId/invites", async (c) => {
    const parsed = z
      .object({
        email: z.string().email(),
        role: WorkspaceRoleSchema.optional().default("member"),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Valid email is required" }, 400);
    const result = await createTeamInvite(db, c.get("principal"), c.req.param("teamId"), parsed.data, {
      ip: getClientIp(c),
    });
    return c.json(result, 201);
  });

  api.post("/invites/:inviteId/approve", async (c) => {
    const result = await approveInvite(db, c.get("principal"), c.req.param("inviteId"), {
      ip: getClientIp(c),
    });
    return c.json(result);
  });

  api.post("/invites/:inviteId/reject", async (c) => {
    const parsed = z
      .object({ reason: z.string().max(400).optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "Invalid rejection payload" }, 400);
    const invite = await rejectInvite(db, c.get("principal"), c.req.param("inviteId"), parsed.data, {
      ip: getClientIp(c),
    });
    return c.json({ invite });
  });

  api.post("/invites/:inviteId/revoke", async (c) => {
    const invite = await revokeInvite(db, c.get("principal"), c.req.param("inviteId"), {
      ip: getClientIp(c),
    });
    return c.json({ invite });
  });

  api.post("/invites/:inviteId/resend", async (c) => {
    const result = await resendInvite(db, c.get("principal"), c.req.param("inviteId"), {
      ip: getClientIp(c),
    });
    return c.json(result);
  });

  api.post("/invites/:token/accept", async (c) => {
    const result = await acceptInviteByToken(db, c.get("principal"), c.req.param("token"), {
      ip: getClientIp(c),
    });
    return c.json(result);
  });

  api.patch("/workspaces/:workspaceId/members/:userId", async (c) => {
    const parsed = z
      .object({ role: WorkspaceRoleSchema })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: "Role must be owner, admin, member, or viewer" }, 400);
    }
    await setWorkspaceMember(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("userId"),
      parsed.data.role,
      { ip: getClientIp(c) },
    );
    return c.json({ ok: true });
  });

  api.delete("/workspaces/:workspaceId/members/:userId", async (c) => {
    const removed = await removeWorkspaceMember(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("userId"),
      { ip: getClientIp(c) },
    );
    return removed ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  api.get("/workspaces/:workspaceId/audit-log", async (c) => {
    const limitRaw = c.req.query("limit");
    const offsetRaw = c.req.query("offset");
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    const result = await listWorkspaceAuditLog(db, c.get("principal"), c.req.param("workspaceId"), {
      action: c.req.query("action") || undefined,
      actor: c.req.query("actor") || undefined,
      targetType: c.req.query("targetType") || undefined,
      since: c.req.query("since") || undefined,
      until: c.req.query("until") || undefined,
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
      offset: offset !== undefined && Number.isFinite(offset) ? offset : undefined,
    });
    return c.json(result);
  });

  api.get("/workspaces/:workspaceId/stats", async (c) => {
    const window = WorkspaceStatsWindowSchema.catch("30d").parse(c.req.query("window") ?? "30d");
    const stats = await getWorkspaceStats(db, c.get("principal"), c.req.param("workspaceId"), window);
    return c.json(stats);
  });

  api.get("/workspaces/:workspaceId/sessions", async (c) => {
    const sessions = await listWorkspaceSessions(db, c.get("principal"), c.req.param("workspaceId"), {
      query: c.req.query("q") || undefined,
      harness: c.req.query("harness") || undefined,
      memberId: c.req.query("member") || undefined,
    });
    return c.json({ sessions });
  });

  api.get("/workspaces/:workspaceId/sessions/:sessionId", async (c) => {
    const session = await getWorkspaceSession(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("sessionId"),
    );
    return session ? c.json({ session }) : c.json({ error: "Session not found" }, 404);
  });

  // ── Workspace Admin Governance (MNX-027): Tokens, Tools, Content ───────
  api.get("/workspaces/:workspaceId/tokens", async (c) => {
    const tokens = await listWorkspaceTokens(db, c.get("principal"), c.req.param("workspaceId"));
    return c.json({ tokens });
  });

  api.delete("/workspaces/:workspaceId/tokens/:tokenId", async (c) => {
    const revoked = await revokeWorkspaceToken(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("tokenId"),
      { ip: getClientIp(c) },
    );
    return revoked ? c.json({ ok: true }) : c.json({ error: "Token not found" }, 404);
  });

  api.get("/workspaces/:workspaceId/tools", async (c) => {
    const tools = await listWorkspaceGovernanceTools(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
    );
    return c.json({ tools });
  });

  api.post("/workspaces/:workspaceId/tools/:toolId/approve", async (c) => {
    const tool = await setWorkspaceToolApproval(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("toolId"),
      true,
      { ip: getClientIp(c) },
    );
    return tool ? c.json({ tool }) : c.json({ error: "Tool not found" }, 404);
  });

  api.post("/workspaces/:workspaceId/tools/:toolId/revoke-approval", async (c) => {
    const tool = await setWorkspaceToolApproval(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      c.req.param("toolId"),
      false,
      { ip: getClientIp(c) },
    );
    return tool ? c.json({ tool }) : c.json({ error: "Tool not found" }, 404);
  });

  api.get("/workspaces/:workspaceId/content", async (c) => {
    const content = await listWorkspaceGovernanceContent(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      { query: c.req.query("q") || undefined },
    );
    return c.json(content);
  });

  const WorkspaceContentTypeSchema = z.enum(["skill", "memory", "doc"]);

  api.post("/workspaces/:workspaceId/content/:type/:itemId/retract", async (c) => {
    const parsedType = WorkspaceContentTypeSchema.safeParse(c.req.param("type"));
    if (!parsedType.success) return c.json({ error: "Invalid content type" }, 400);
    const ok = await retractWorkspaceContent(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsedType.data as WorkspaceContentType,
      c.req.param("itemId"),
      { ip: getClientIp(c) },
    );
    return ok ? c.json({ ok: true }) : c.json({ error: "Content item not found" }, 404);
  });

  api.delete("/workspaces/:workspaceId/content/:type/:itemId", async (c) => {
    const parsedType = WorkspaceContentTypeSchema.safeParse(c.req.param("type"));
    if (!parsedType.success) return c.json({ error: "Invalid content type" }, 400);
    const ok = await deleteWorkspaceContent(
      db,
      c.get("principal"),
      c.req.param("workspaceId"),
      parsedType.data as WorkspaceContentType,
      c.req.param("itemId"),
      { ip: getClientIp(c) },
    );
    return ok ? c.json({ ok: true }) : c.json({ error: "Content item not found" }, 404);
  });

  // ── Teams ───────────────────────────────────────────────────────────────
  api.post("/teams", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const parsed = z
      .object({
        name: z.string().min(2).max(100),
        workspaceId: z.string().min(1).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: "Invalid team name" }, 400);

    let teamWorkspaceId: string | null = principal.defaultWorkspaceId;
    if (parsed.data.workspaceId) {
      const resolved = await resolveWorkspaceId(
        db,
        principal.orgId,
        parsed.data.workspaceId,
        principal.workspaceIds,
      );
      if (!resolved || !principal.workspaceIds.includes(resolved)) {
        return c.json({ error: "Workspace not found" }, 404);
      }
      teamWorkspaceId = resolved;
    }

    await assertCanCreateGroup(db, principal, teamWorkspaceId);

    const id = newId("team");
    const baseSlug = slugify(parsed.data.name) || "team";
    const dupCheck = await db.query<{ id: string }>(
      `SELECT id FROM teams WHERE org_id = $1 AND slug = $2 LIMIT 1`,
      [principal.orgId, baseSlug],
    );
    const slug = dupCheck.rows.length > 0 ? `${baseSlug}-${id.slice(-4).toLowerCase()}` : baseSlug;

    const res = await db.query<{
      id: string;
      org_id: string;
      workspace_id: string | null;
      slug: string;
      name: string;
      created_at: string;
    }>(
      `INSERT INTO teams (id, org_id, workspace_id, slug, name, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [id, principal.orgId, teamWorkspaceId, slug, parsed.data.name.trim(), principal.userId],
    );

    await db.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'admin') ON CONFLICT DO NOTHING`,
      [id, principal.userId],
    );

    const t = res.rows[0];
    return c.json(
      {
        id: t.id,
        orgId: t.org_id,
        workspaceId: t.workspace_id,
        slug: t.slug,
        name: t.name,
        memberCount: 1,
        members: [
          {
            userId: principal.userId,
            name: principal.name,
            email: principal.email,
            role: "admin",
          },
        ],
        createdAt: new Date(t.created_at).toISOString(),
      },
      201,
    );
  });

  api.post("/teams/:teamId/members", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const teamId = c.req.param("teamId");
    const parsed = z
      .object({
        email: z.string().email(),
        name: z.string().max(80).optional(),
        role: z.enum(["admin", "member"]).optional().default("member"),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: "Valid email is required" }, 400);

    const teamCheck = await db.query<{ id: string }>(
      `SELECT id FROM teams WHERE id = $1 AND org_id = $2 LIMIT 1`,
      [teamId, principal.orgId],
    );
    if (!teamCheck.rows[0]) return c.json({ error: "Team not found" }, 404);

    if (principal.role !== "admin" && !principal.teamIds.includes(teamId)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const user = await findExistingOrgUser(principal.orgId, parsed.data.email);
    if (!user) {
      return c.json(
        {
          error: "No user with that email exists in this organization. Send an invitation instead.",
          code: "INVITE_REQUIRED",
        },
        404,
      );
    }
    const existingMember = await db.query<{ user_id: string }>(
      `SELECT user_id FROM team_members WHERE team_id = $1 AND user_id = $2 LIMIT 1`,
      [teamId, user.id],
    );
    if (!existingMember.rows[0]) {
      await assertCanAddGroupMember(db, teamId, { fallbackUserId: principal.userId });
    }

    await db.query(
      `INSERT INTO team_members (team_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [teamId, user.id, parsed.data.role],
    );

    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: principal.defaultWorkspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "team.member_added",
      targetType: "user",
      targetId: user.id,
      ip: getClientIp(c),
      metadata: { teamId, email: user.email, role: parsed.data.role },
    });

    return c.json(
      {
        member: {
          userId: user.id,
          name: user.name,
          email: user.email,
          role: parsed.data.role,
        },
      },
      201,
    );
  });

  api.delete("/teams/:teamId/members/:userId", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const teamId = c.req.param("teamId");
    const targetUserId = c.req.param("userId");

    const teamCheck = await db.query<{ id: string }>(
      `SELECT id FROM teams WHERE id = $1 AND org_id = $2 LIMIT 1`,
      [teamId, principal.orgId],
    );
    if (!teamCheck.rows[0]) return c.json({ error: "Team not found" }, 404);

    if (principal.role !== "admin" && !principal.teamIds.includes(teamId)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const res = await db.query(
      `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`,
      [teamId, targetUserId],
    );
    if (res.rowCount > 0) {
      await recordAuditEvent(db, {
        orgId: principal.orgId,
        workspaceId: principal.defaultWorkspaceId,
        actorUserId: principal.userId,
        actorEmail: principal.email,
        action: "team.member_removed",
        targetType: "user",
        targetId: targetUserId,
        ip: getClientIp(c),
        metadata: { teamId },
      });
      return c.json({ ok: true });
    }
    return c.json({ error: "Not found" }, 404);
  });

  // ── Projects ────────────────────────────────────────────────────────────
  api.post("/projects", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const parsed = z
      .object({
        name: z.string().min(2).max(100),
        description: z.string().max(400).optional(),
        repoUrl: z.string().max(300).optional(),
        slug: z.string().max(80).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: "Invalid project payload" }, 400);

    let p: ProjectRecord;
    try {
      p = await createProject(db, principal, parsed.data, assertCanCreateProject);
    } catch (err) {
      if (err instanceof ProjectConflictError) {
        return c.json({ error: err.message, existing: err.existing }, 409);
      }
      if (err instanceof ProjectInputError) return c.json({ error: err.message }, 400);
      throw err;
    }
    return c.json(
      {
        id: p.id,
        orgId: p.org_id,
        teamId: p.team_id,
        slug: p.slug,
        name: p.name,
        repoUrl: p.repo_url,
        description: p.description,
        members: [
          {
            userId: principal.userId,
            name: principal.name,
            email: principal.email,
            role: "admin",
          },
        ],
        createdAt: new Date(p.created_at).toISOString(),
      },
      201,
    );
  });

  api.post("/projects/:projectId/members", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const projectId = c.req.param("projectId");
    const parsed = z
      .object({
        email: z.string().email(),
        name: z.string().max(80).optional(),
        role: z.enum(["admin", "member"]).optional().default("member"),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: "Valid email is required" }, 400);

    const projCheck = await db.query<{ id: string }>(
      `SELECT id FROM projects WHERE id = $1 AND org_id = $2 LIMIT 1`,
      [projectId, principal.orgId],
    );
    if (!projCheck.rows[0]) return c.json({ error: "Project not found" }, 404);

    if (principal.role !== "admin" && !principal.projectIds.includes(projectId)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const user = await findExistingOrgUser(principal.orgId, parsed.data.email);
    if (!user) {
      return c.json(
        {
          error: "No user with that email exists in this organization. Send an invitation instead.",
          code: "INVITE_REQUIRED",
        },
        404,
      );
    }
    await db.query(
      `INSERT INTO project_members (project_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [projectId, user.id, parsed.data.role],
    );

    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId: principal.defaultWorkspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "project.member_added",
      targetType: "user",
      targetId: user.id,
      ip: getClientIp(c),
      metadata: { projectId, email: user.email, role: parsed.data.role },
    });

    return c.json(
      {
        member: {
          userId: user.id,
          name: user.name,
          email: user.email,
          role: parsed.data.role,
        },
      },
      201,
    );
  });

  api.delete("/projects/:projectId/members/:userId", async (c) => {
    const principal = c.get("principal");
    await requireNotViewer(db, principal);
    const projectId = c.req.param("projectId");
    const targetUserId = c.req.param("userId");

    const projCheck = await db.query<{ id: string }>(
      `SELECT id FROM projects WHERE id = $1 AND org_id = $2 LIMIT 1`,
      [projectId, principal.orgId],
    );
    if (!projCheck.rows[0]) return c.json({ error: "Project not found" }, 404);

    if (principal.role !== "admin" && !principal.projectIds.includes(projectId)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const res = await db.query(
      `DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`,
      [projectId, targetUserId],
    );
    if (res.rowCount > 0) {
      await recordAuditEvent(db, {
        orgId: principal.orgId,
        workspaceId: principal.defaultWorkspaceId,
        actorUserId: principal.userId,
        actorEmail: principal.email,
        action: "project.member_removed",
        targetType: "user",
        targetId: targetUserId,
        ip: getClientIp(c),
        metadata: { projectId },
      });
      return c.json({ ok: true });
    }
    return c.json({ error: "Not found" }, 404);
  });

  // ── Skills ──────────────────────────────────────────────────────────────
  api.get("/skills", async (c) => {
    const principal = c.get("principal");
    const query = c.req.query("q") || undefined;
    if (query && query.length > INPUT_LIMITS.query) {
      return c.json({ error: `Query exceeds maximum length of ${INPUT_LIMITS.query} characters` }, 400);
    }
    const harness = c.req.query("harness") || undefined;
    const scope = SearchScopeInputSchema.catch("all").parse(c.req.query("scope") ?? "all");
    const project = c.req.query("project") || undefined;
    const team = c.req.query("team") || undefined;
    const workspace = c.req.query("workspace") || undefined;
    const skills = await searchSkills(db, principal, {
      query,
      harness,
      scope,
      project,
      team,
      workspace,
      // MNX-093: `memonix pull skills` asks for more than one page.
      limit: Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 500),
    });
    return c.json({ skills });
  });

  api.get("/skills/:nameOrSlug", async (c) => {
    const principal = c.get("principal");
    const skill = await getSkill(db, principal, c.req.param("nameOrSlug"));
    if (!skill) return c.json({ error: "Skill not found" }, 404);
    const [versions, files] = await Promise.all([
      listSkillVersions(db, skill.id),
      listSkillFiles(db, skill.id),
    ]);
    return c.json({ skill, versions, files });
  });

  api.post("/skills", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        name: z.string().min(2).max(120),
        description: z.string().min(4).max(500),
        content: z.string().min(10).max(INPUT_LIMITS.skillContent),
        scope: MemoryScopeInputSchema.optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
        harnessTags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
        tags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
        changelog: z.string().max(INPUT_LIMITS.changelog).optional(),
        files: z
          .array(
            z.object({
              path: z.string().min(1).max(200),
              content: z.string().max(INPUT_LIMITS.skillFileContent),
              mimeType: z.string().max(120).optional(),
            }),
          )
          .max(INPUT_LIMITS.skillFilesMaxCount)
          .optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const { skill, autoCreatedProjects } = await upsertSkill(db, principal, parsed.data);
    return c.json({ skill, autoCreatedProjects }, 201);
  });

  // MNX-092: multipart skill upload. `file` is a SKILL.md or a .zip of the skill folder;
  // several `file` fields whose names carry relative paths are a folder upload.
  // Name/description come from the SKILL.md frontmatter unless sent as fields.
  api.post("/skills/upload", async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return c.json({ error: 'Send the skill as multipart/form-data in a field named "file".' }, 415);
    }
    let body: Record<string, unknown>;
    try {
      body = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Malformed multipart body." }, 400);
    }
    const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
    const uploads = [...asList(body.file), ...asList(body.files)].filter((f): f is File => f instanceof File);
    if (uploads.length === 0) {
      return c.json({ error: 'Missing file: send a SKILL.md or .zip in a multipart field named "file".' }, 400);
    }
    // A browser folder upload can't send the relative path as the file name, so the
    // client may send it in a parallel `paths` field (one per file, same order).
    const paths = asList(body.paths).filter((p): p is string => typeof p === "string");
    const uploadDefaults = c.get("uploadDefaults") ?? {};
    const field = (name: string) => {
      const v = asList(body[name])[0];
      return typeof v === "string" && v.trim() ? v.trim() : uploadDefaults[name];
    };
    const list = (name: string) =>
      field(name)
        ?.split(",")
        .map((t) => t.trim())
        .filter(Boolean);
    const parsed = z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().min(4).max(500).optional(),
        scope: MemoryScopeInputSchema.optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
        tags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
        harnessTags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
        changelog: z.string().max(INPUT_LIMITS.changelog).optional(),
      })
      .safeParse({
        name: field("name"),
        description: field("description"),
        scope: field("scope"),
        project: field("project"),
        team: field("team"),
        workspace: field("workspace"),
        repoUrl: field("repoUrl"),
        tags: list("tags"),
        harnessTags: list("harnessTags"),
        changelog: field("changelog"),
      });
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const entries = await Promise.all(
      uploads.map(async (f, i) => ({
        path: paths[i] || f.name || (uploads.length === 1 ? "SKILL.md" : `file-${i}`),
        bytes: new Uint8Array(await f.arrayBuffer()),
      })),
    );
    // MNX-093: `sync=true` (memonix push) leaves unchanged skills alone and drops removed files.
    const sync = /^(1|true|yes)$/i.test(field("sync") ?? "");
    const result = await uploadSkill(db, principal, { ...parsed.data, entries, sync });
    return c.json(result, result.created ? 201 : 200);
  });

  api.post("/skills/:id/files", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        path: z.string().min(1).max(200),
        content: z.string().max(INPUT_LIMITS.skillFileContent),
        mimeType: z.string().max(120).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const file = await upsertSkillFile(db, principal, c.req.param("id"), parsed.data);
    if (!file) return c.json({ error: "Skill not found" }, 404);
    return c.json({ file }, 201);
  });

  api.delete("/skills/:id/files/:fileId", async (c) => {
    const principal = c.get("principal");
    const deleted = await deleteSkillFile(
      db,
      principal,
      c.req.param("id"),
      c.req.param("fileId"),
      { ip: getClientIp(c) },
    );
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  api.patch("/skills/:id/scope", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        scope: MemoryScopeInputSchema,
        project: z.string().optional(),
        team: z.string().optional(),
        workspace: z.string().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await moveSkill(db, principal, c.req.param("id"), parsed.data);
    if ("error" in result) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result);
  });

  // Per-user enable/disable: hides the skill from the caller's MCP harnesses only.
  api.put("/skills/:id/preference", async (c) => {
    const parsed = z
      .object({ enabled: z.boolean() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "enabled must be a boolean" }, 400);
    const skill = await setSkillPreference(db, c.get("principal"), c.req.param("id"), parsed.data.enabled);
    return skill ? c.json({ skill }) : c.json({ error: "Skill not found" }, 404);
  });

  api.delete("/skills/:id", async (c) => {
    const principal = c.get("principal");
    const deleted = await deleteSkill(db, principal, c.req.param("id"), { ip: getClientIp(c) });
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  // ── Memories ────────────────────────────────────────────────────────────
  api.get("/memories", async (c) => {
    const principal = c.get("principal");
    const query = c.req.query("q") || undefined;
    if (query && query.length > INPUT_LIMITS.query) {
      return c.json({ error: `Query exceeds maximum length of ${INPUT_LIMITS.query} characters` }, 400);
    }
    const scope = SearchScopeInputSchema.catch("all").parse(c.req.query("scope") ?? "all");
    const project = c.req.query("project") || undefined;
    const team = c.req.query("team") || undefined;
    const workspace = c.req.query("workspace") || undefined;
    const harness = c.req.query("harness") || undefined;
    const kindRaw = c.req.query("kind");
    const kind = kindRaw ? MemoryKindSchema.optional().catch(undefined).parse(kindRaw) : undefined;
    const deleted = ["1", "true"].includes(c.req.query("deleted") ?? "");
    const offset = Math.max(Number.parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
    const memories = await searchMemory(db, principal, {
      query,
      scope,
      project,
      team,
      workspace,
      harness,
      kind,
      deleted,
      offset,
      limit: 50,
    });
    return c.json({ memories });
  });

  api.post("/memories", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        content: z.string().min(4).max(INPUT_LIMITS.memoryContent),
        scope: MemoryScopeInputSchema.optional(),
        kind: MemoryKindSchema.optional(),
        harness: HarnessSchema.optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
        tags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await saveMemory(db, principal, parsed.data);
    return c.json(result, 201);
  });

  api.delete("/memories/:id", async (c) => {
    const principal = c.get("principal");
    const deleted = await deleteMemory(db, principal, c.req.param("id"), { ip: getClientIp(c), via: "web" });
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  api.patch("/memories/:id", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        content: z.string().min(4).max(INPUT_LIMITS.memoryContent).optional(),
        scope: MemoryScopeInputSchema.optional(),
        kind: MemoryKindSchema.optional(),
        tags: z.array(z.string().max(INPUT_LIMITS.tag)).max(INPUT_LIMITS.maxTags).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await updateMemory(db, principal, c.req.param("id"), parsed.data, {
      ip: getClientIp(c),
      via: "web",
    });
    return result ? c.json(result) : c.json({ error: "Not found" }, 404);
  });

  api.post("/memories/:id/restore", async (c) => {
    const principal = c.get("principal");
    const memory = await restoreMemory(db, principal, c.req.param("id"), { ip: getClientIp(c), via: "web" });
    return memory ? c.json({ memory }) : c.json({ error: "Not found" }, 404);
  });

  // ── Sessions (Conversations) ────────────────────────────────────────────
  api.get("/sessions", async (c) => {
    const principal = c.get("principal");
    const query = c.req.query("q") || undefined;
    if (query && query.length > INPUT_LIMITS.query) {
      return c.json({ error: `Query exceeds maximum length of ${INPUT_LIMITS.query} characters` }, 400);
    }
    const harness = c.req.query("harness") || undefined;
    const scope = SearchScopeInputSchema.catch("all").parse(c.req.query("scope") ?? "all");
    const project = c.req.query("project") || undefined;
    const team = c.req.query("team") || undefined;
    const workspace = c.req.query("workspace") || undefined;
    const includePrivate = ["1", "true"].includes(c.req.query("include_private") ?? "");
    const sessions = await listConversations(db, principal, {
      query,
      harness,
      scope,
      project,
      team,
      workspace,
      includePrivate,
    });
    return c.json({ sessions });
  });

  api.get("/sessions/:sessionId", async (c) => {
    const principal = c.get("principal");
    const session = await getConversation(db, principal, c.req.param("sessionId"));
    return session ? c.json({ session }) : c.json({ error: "Session not found" }, 404);
  });

  api.post("/sessions", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        sessionId: z.string().min(2).max(INPUT_LIMITS.sessionId),
        harness: HarnessSchema.default("other"),
        title: z.string().min(2).max(INPUT_LIMITS.title),
        summary: z.string().max(INPUT_LIMITS.summary).default(""),
        transcript: z.string().max(INPUT_LIMITS.transcript).default(""),
        scope: MemoryScopeInputSchema.optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await logConversation(db, principal, parsed.data);
    return c.json(result, 201);
  });

  // ── RAG Documents ───────────────────────────────────────────────────────
  api.get("/docs", async (c) => {
    const principal = c.get("principal");
    const project = c.req.query("project") || undefined;
    const team = c.req.query("team") || undefined;
    const workspace = c.req.query("workspace") || undefined;
    const scope = SearchScopeInputSchema.catch("all").parse(c.req.query("scope") ?? "all");
    const tierRaw = c.req.query("tier");
    const tier = tierRaw ? DocTierSchema.optional().catch(undefined).parse(tierRaw) : undefined;
    const sourcePrefix = c.req.query("source")?.slice(0, INPUT_LIMITS.url) || undefined;
    const documents = await listDocuments(db, principal, { project, team, workspace, scope, tier, sourcePrefix });
    return c.json({ documents });
  });

  api.post("/docs", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        title: z.string().min(2).max(INPUT_LIMITS.title),
        content: z.string().min(10).max(INPUT_LIMITS.documentContent),
        sourceUri: z.string().max(INPUT_LIMITS.url).optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
        tier: DocTierSchema.optional(),
        scope: MemoryScopeInputSchema.optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const { document, autoCreatedProjects } = await ingestDocument(db, principal, parsed.data);
    return c.json({ document, autoCreatedProjects }, 201);
  });

  // MNX-092: multipart file upload (.md .txt .html .pdf .epub .docx). Text is extracted
  // server-side; large books are split into several documents. Works with mnx_ tokens.
  api.post("/docs/upload", async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return c.json({ error: 'Send the file as multipart/form-data in a field named "file".' }, 415);
    }
    let body: Record<string, unknown>;
    try {
      body = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Malformed multipart body." }, 400);
    }
    const first = (name: string): unknown => (Array.isArray(body[name]) ? (body[name] as unknown[])[0] : body[name]);
    const file = first("file");
    if (!(file instanceof File)) {
      return c.json({ error: 'Missing file: send it in a multipart field named "file".' }, 400);
    }
    const uploadDefaults = c.get("uploadDefaults") ?? {};
    const field = (name: string) => {
      const v = first(name);
      return typeof v === "string" && v.trim() ? v.trim() : uploadDefaults[name];
    };
    const parsed = z
      .object({
        title: z.string().min(2).max(INPUT_LIMITS.title).optional(),
        sourceUri: z.string().max(INPUT_LIMITS.url).optional(),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        repoUrl: z.string().max(INPUT_LIMITS.url).optional(),
        tier: DocTierSchema.optional(),
        scope: MemoryScopeInputSchema.optional(),
      })
      .safeParse({
        title: field("title"),
        sourceUri: field("sourceUri"),
        project: field("project"),
        team: field("team"),
        workspace: field("workspace"),
        repoUrl: field("repoUrl"),
        tier: field("tier"),
        scope: field("scope"),
      });
    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    // Free uploads are capped lower; the storage limit still applies to the extracted text.
    const maxBytes = await maxUploadBytesFor(db, principal);
    if (file.size > maxBytes) {
      return c.json({ error: `File is ${file.size} bytes; your plan allows uploads up to ${maxBytes} bytes.` }, 413);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await uploadDocument(db, principal, {
      ...parsed.data,
      filename: file.name || "upload",
      bytes,
      maxBytes,
    });
    return c.json(result, result.deduplicated ? 200 : 201);
  });

  api.post("/docs/search", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        query: z.string().min(1).max(INPUT_LIMITS.query),
        project: z.string().max(INPUT_LIMITS.identifier).optional(),
        team: z.string().max(INPUT_LIMITS.identifier).optional(),
        workspace: z.string().max(INPUT_LIMITS.identifier).optional(),
        tier: DocTierSchema.optional(),
        scope: SearchScopeInputSchema.optional(),
        topK: z.number().int().min(1).max(20).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const hits = await searchDocs(db, principal, parsed.data);
    return c.json({ hits });
  });

  api.delete("/docs/:id", async (c) => {
    const principal = c.get("principal");
    const deleted = await deleteDocument(db, principal, c.req.param("id"), { ip: getClientIp(c) });
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  // ── Tools (MCP Servers & Integrations) ──────────────────────────────────
  api.get("/tools", async (c) => {
    const principal = c.get("principal");
    const query = c.req.query("q") || undefined;
    const scope = SearchScopeInputSchema.catch("all").parse(c.req.query("scope") ?? "all");
    const project = c.req.query("project") || undefined;
    const team = c.req.query("team") || undefined;
    const workspace = c.req.query("workspace") || undefined;
    const kindRaw = c.req.query("kind");
    const kind = kindRaw ? ToolKindSchema.optional().catch(undefined).parse(kindRaw) : undefined;
    const enabledRaw = c.req.query("enabled");
    const enabled =
      enabledRaw === "true" ? true : enabledRaw === "false" ? false : undefined;

    const tools = await listTools(db, principal, {
      query,
      scope,
      project,
      team,
      workspace,
      kind,
      enabled,
      limit: 100,
    });
    return c.json({ tools });
  });

  api.get("/tools/:id", async (c) => {
    const principal = c.get("principal");
    const tool = await getTool(db, principal, c.req.param("id"));
    return tool ? c.json({ tool }) : c.json({ error: "Tool not found" }, 404);
  });

  api.get("/tools/:id/script", async (c) => {
    const principal = c.get("principal");
    const tool = await getTool(db, principal, c.req.param("id"));
    if (!tool || !tool.scriptContent) {
      return c.json({ error: "Tool script not found" }, 404);
    }
    const filename = (tool.scriptFilename || `${tool.slug}.py`).replace(/["\r\n]/g, "");
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    c.header("X-Content-Type-Options", "nosniff");
    return c.body(tool.scriptContent, 200);
  });

  api.post("/tools", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        name: z.string().min(2).max(120),
        description: z.string().max(500).optional(),
        scope: MemoryScopeInputSchema.optional(),
        project: z.string().optional(),
        team: z.string().optional(),
        workspace: z.string().optional(),
        kind: ToolKindSchema.optional(),
        transport: ToolTransportSchema.optional(),
        endpoint: z.string().max(500).nullable().optional(),
        command: z.string().max(300).nullable().optional(),
        args: z.array(z.string().max(300)).optional(),
        scriptFilename: z.string().max(160).nullable().optional(),
        scriptRuntime: ToolScriptRuntimeSchema.nullable().optional(),
        scriptContent: z.string().max(INPUT_LIMITS.toolScriptContent).nullable().optional(),
        headers: z.record(z.string(), z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        enabled: z.boolean().optional(),
        tags: z.array(z.string().max(60)).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await createTool(db, principal, parsed.data);
    return c.json(result, 201);
  });

  api.patch("/tools/:id", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).optional(),
        kind: ToolKindSchema.optional(),
        transport: ToolTransportSchema.optional(),
        endpoint: z.string().max(500).nullable().optional(),
        command: z.string().max(300).nullable().optional(),
        args: z.array(z.string().max(300)).optional(),
        scriptFilename: z.string().max(160).nullable().optional(),
        scriptRuntime: ToolScriptRuntimeSchema.nullable().optional(),
        scriptContent: z.string().max(INPUT_LIMITS.toolScriptContent).nullable().optional(),
        headers: z.record(z.string(), z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        enabled: z.boolean().optional(),
        tags: z.array(z.string().max(60)).optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
    const result = await updateTool(db, principal, c.req.param("id"), parsed.data);
    if (!result) return c.json({ error: "Tool not found" }, 404);
    return c.json(result);
  });

  api.delete("/tools/:id", async (c) => {
    const principal = c.get("principal");
    const deleted = await deleteTool(db, principal, c.req.param("id"), { ip: getClientIp(c) });
    return deleted ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });

  // ── API / MCP Tokens ────────────────────────────────────────────────────
  api.get("/tokens", async (c) => {
    const principal = c.get("principal");
    const res = await db.query<{
      id: string;
      name: string;
      token_prefix: string;
      scopes: string[];
      last_used_at: string | null;
      expires_at: string | null;
      created_at: string;
      workspace_id: string | null;
      workspace_locked: boolean;
      workspace_name: string | null;
    }>(
      `SELECT t.id, t.name, t.token_prefix, t.scopes, t.last_used_at, t.expires_at, t.created_at,
              t.workspace_id, t.workspace_locked, w.name AS workspace_name
       FROM api_tokens t
       LEFT JOIN workspaces w ON w.id = t.workspace_id
       WHERE t.user_id = $1
       ORDER BY t.created_at DESC`,
      [principal.userId],
    );
    return c.json({
      tokens: res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        tokenPrefix: r.token_prefix,
        scopes: r.scopes,
        workspaceId: r.workspace_locked ? r.workspace_id : null,
        workspaceName: r.workspace_locked ? r.workspace_name : null,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
        expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    });
  });

  api.post("/tokens", async (c) => {
    const principal = c.get("principal");
    const parsed = z
      .object({
        name: z.string().min(2).max(80),
        workspace: z.string().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));

    if (!parsed.success) return c.json({ error: "Invalid token name" }, 400);

    // Sessions logged with this token are attributed to its workspace
    let workspaceId = principal.defaultWorkspaceId;
    if (parsed.data.workspace) {
      const ws = await resolveWorkspaceId(
        db,
        principal.orgId,
        parsed.data.workspace,
        principal.workspaceIds,
      );
      if (!ws || !principal.workspaceIds.includes(ws)) {
        return c.json({ error: "Workspace not found" }, 404);
      }
      workspaceId = ws;
    }

    await assertCanCreateAgentToken(db, principal, workspaceId);

    // Users who belong to several workspaces get keys that work on one workspace only.
    // Personal users (a single workspace) keep unrestricted keys.
    const workspaceLocked =
      !!workspaceId && (!!principal.lockedWorkspaceId || principal.workspaceIds.length > 1);

    const { rawToken, tokenHash, tokenPrefix } = generateApiToken();
    const id = newId("tok");
    await db.query(
      `INSERT INTO api_tokens (id, user_id, org_id, team_id, project_id, name, token_hash, token_prefix, workspace_id, workspace_locked)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        principal.userId,
        principal.orgId,
        principal.defaultTeamId,
        principal.defaultProjectId,
        parsed.data.name.trim(),
        tokenHash,
        tokenPrefix,
        workspaceId,
        workspaceLocked,
      ],
    );
    await recordActivationEvent(db, principal.userId, "token_created", { workspaceLocked });

    await recordAuditEvent(db, {
      orgId: principal.orgId,
      workspaceId,
      actorUserId: principal.userId,
      actorEmail: principal.email,
      action: "token.created",
      targetType: "api_token",
      targetId: id,
      ip: getClientIp(c),
      metadata: { name: parsed.data.name.trim(), tokenPrefix, workspaceLocked },
    });

    await recordPageEvent(db, {
      eventType: "token_created",
      path: "/app",
      userId: principal.userId,
      userAgent: c.req.header("User-Agent") ?? null,
      country: c.req.header("CF-IPCountry") ?? null,
      metadata: { workspaceId, workspaceLocked },
    }).catch(() => {});

    return c.json(
      {
        id,
        name: parsed.data.name.trim(),
        tokenPrefix,
        token: rawToken,
        workspaceId: workspaceLocked ? workspaceId : null,
      },
      201,
    );
  });

  api.delete("/tokens/:id", async (c) => {
    const principal = c.get("principal");
    const res = await db.query<{
      id: string;
      name: string;
      token_prefix: string;
      workspace_id: string | null;
    }>(
      `DELETE FROM api_tokens WHERE id = $1 AND user_id = $2
       RETURNING id, name, token_prefix, workspace_id`,
      [c.req.param("id"), principal.userId],
    );
    const revoked = res.rows[0];
    if (revoked) {
      await recordAuditEvent(db, {
        orgId: principal.orgId,
        workspaceId: revoked.workspace_id,
        actorUserId: principal.userId,
        actorEmail: principal.email,
        action: "token.revoked",
        targetType: "api_token",
        targetId: revoked.id,
        ip: getClientIp(c),
        metadata: { name: revoked.name, tokenPrefix: revoked.token_prefix },
      });
      return c.json({ ok: true });
    }
    return c.json({ error: "Not found" }, 404);
  });

  // Hosted-cloud routes behind login (billing, coupons, usage, support, admin console, CRM).
  for (const hook of edition().authedApiRoutes) hook(api, routeCtx);

  return api;
}
