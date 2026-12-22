// Extension points of Memonix (MNX-083).
//
// The open-source core runs with the defaults below: no plan limits, no billing, no usage
// metering, no product analytics, no disposable-email blocklist. The hosted cloud keeps its
// code in src/cloud/ (left out of the open-source tree) and replaces these defaults at startup
// with registerEdition(), before migrations run and before the app is created.
//
// Core code calls the wrapper functions exported here instead of importing cloud modules.
import {
  computeEffectivePlan,
  type ActivationEvent,
  type EffectivePlan,
  type SubscriptionSubjectType,
  type UsageCategory,
  type UserPrincipal,
} from "@memonix/shared";
import type { Hono } from "hono";
import type { DbClient } from "./db/client.js";
import { INPUT_LIMITS } from "./lib/inputLimits.js";

export type EffectivePlanTarget =
  | { userId: string; workspaceId?: string | null }
  | { workspaceId: string; userId?: string | null }
  | { subjectType: SubscriptionSubjectType; subjectId: string };

export interface RecordUsageInput {
  orgId?: string | null;
  workspaceId?: string | null;
  userId?: string | null;
  tokenId?: string | null;
  op: string;
  category?: UsageCategory;
  tokensIn?: number;
  tokensOut?: number;
  bytes?: number;
  estCost?: number;
  durationMs?: number | null;
  status?: string;
  metadata?: Record<string, unknown>;
  createdAt?: Date | string;
}

export type { RequestLogInput } from "./services/requestLogs.js";
import { recordRequestLog as recordRequestLogRow, type RequestLogInput } from "./services/requestLogs.js";

export interface IngestLimitOptions {
  workspaceId?: string | null;
  isNewDocument: boolean;
  incomingBytes: number;
  replacedBytes?: number;
}

/** Context handed to route hooks: the database and, on the API router, its Turnstile check. */
export interface RouteContext {
  db: DbClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rejectBot?: (c: any, body: unknown) => Promise<Response | null>;
}

/** Maps an error thrown by a hook route to a response; return null to pass it on. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ApiErrorMapper = (err: unknown, c: any) => Response | null;

// The routers are Hono apps with app-specific variables; hooks get them untyped on purpose.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyHono = Hono<any>;
export type RouteHook = (router: AnyHono, ctx: RouteContext) => void;

export interface PlanLimits {
  assertCanCreateGroup(db: DbClient, principal: UserPrincipal, workspaceId?: string | null): Promise<unknown>;
  assertCanAddGroupMember(
    db: DbClient,
    teamId: string,
    options?: { includePendingInvites?: boolean; fallbackUserId?: string },
  ): Promise<unknown>;
  assertCanCreateProject(db: DbClient, principal: UserPrincipal): Promise<unknown>;
  canAutoCreateProject(db: DbClient, principal: UserPrincipal): Promise<boolean>;
  assertCanCreateSkill(db: DbClient, principal: UserPrincipal, workspaceId?: string | null): Promise<unknown>;
  assertCanCreateMemory(db: DbClient, principal: UserPrincipal, workspaceId?: string | null): Promise<unknown>;
  assertCanIngestDocument(db: DbClient, principal: UserPrincipal, options: IngestLimitOptions): Promise<unknown>;
  assertCanCreateTool(db: DbClient, principal: UserPrincipal, workspaceId?: string | null): Promise<unknown>;
  assertCanCreateAgentToken(db: DbClient, principal: UserPrincipal, workspaceId?: string | null): Promise<unknown>;
  assertCanCreateWorkspace(db: DbClient, principal: UserPrincipal): Promise<unknown>;
  /** Returns the workspace's plan so callers can report the seat limit. */
  assertCanAddWorkspaceMember(
    db: DbClient,
    workspaceId: string,
    options?: { includePendingInvites?: boolean },
  ): Promise<EffectivePlan>;
  assertMonthlyMcpWriteLimit(
    db: DbClient,
    principal: UserPrincipal,
    workspaceId?: string | null,
    now?: Date,
  ): Promise<unknown>;
  assertMonthlyScriptRunLimit(
    db: DbClient,
    target: { userId: string; workspaceId?: string | null },
    now?: Date,
  ): Promise<unknown>;
  maxUploadBytesFor(db: DbClient, principal: UserPrincipal): Promise<number>;
}

export interface EditionHooks {
  /** Name shown in logs: "community" for the open-source core. */
  name: string;
  effectivePlan(db: DbClient, target: EffectivePlanTarget): Promise<EffectivePlan>;
  limits: PlanLimits;
  recordActivationEvent(
    db: DbClient,
    userId: string | null | undefined,
    event: ActivationEvent,
    metadata?: Record<string, unknown>,
  ): Promise<void>;
  recordRequestLog(db: DbClient, input: RequestLogInput): Promise<void>;
  recordUsage(db: DbClient, input: RecordUsageInput): Promise<unknown>;
  /** Embedding tokens an org used today (UTC), for the daily embedding cap. 0 = not metered. */
  getOrgDailyEmbeddingTokens(db: DbClient, orgId: string, now?: Date): Promise<number>;
  isDisposableEmail(email: string): boolean;
  /** Runs after the core schema migrations. */
  afterMigrations: Array<(db: DbClient) => Promise<void>>;
  /** Runs once when the server starts (after migrations and seed data). */
  onStartup: Array<(db: DbClient) => Promise<void>>;
  /** Routes on the top-level app (webhooks, SEO files), before the static file handler. */
  appRoutes: RouteHook[];
  /** API routes that need no login, registered before the API auth middleware. */
  publicApiRoutes: RouteHook[];
  /** API routes behind the API auth middleware (the principal is set). */
  authedApiRoutes: RouteHook[];
  /** Error mappers the API router's onError tries before its own (e.g. billing errors). */
  apiErrorMappers: ApiErrorMapper[];
}

const SELF_HOSTED_PLAN = (): EffectivePlan => computeEffectivePlan([], { selfHosted: true });
const allow = async (): Promise<unknown> => undefined;

function communityEdition(): EditionHooks {
  return {
    name: "community",
    effectivePlan: async () => SELF_HOSTED_PLAN(),
    limits: {
      assertCanCreateGroup: allow,
      assertCanAddGroupMember: allow,
      assertCanCreateProject: allow,
      canAutoCreateProject: async () => true,
      assertCanCreateSkill: allow,
      assertCanCreateMemory: allow,
      assertCanIngestDocument: allow,
      assertCanCreateTool: allow,
      assertCanCreateAgentToken: allow,
      assertCanCreateWorkspace: allow,
      assertCanAddWorkspaceMember: async () => SELF_HOSTED_PLAN(),
      assertMonthlyMcpWriteLimit: allow,
      assertMonthlyScriptRunLimit: allow,
      maxUploadBytesFor: async () => INPUT_LIMITS.maxUploadBytes,
    },
    recordActivationEvent: async () => {},
    recordRequestLog: recordRequestLogRow,
    recordUsage: allow,
    getOrgDailyEmbeddingTokens: async () => 0,
    isDisposableEmail: () => false,
    afterMigrations: [],
    onStartup: [],
    appRoutes: [],
    publicApiRoutes: [],
    authedApiRoutes: [],
    apiErrorMappers: [],
  };
}

let current: EditionHooks = communityEdition();

/** The active hooks. Read them at call time: the cloud may register after modules load. */
export function edition(): EditionHooks {
  return current;
}

/** Called by the hosted cloud at startup. Fields left out keep the community defaults. */
export function registerEdition(hooks: Partial<Omit<EditionHooks, "limits">> & { limits?: Partial<PlanLimits> }): void {
  const base = communityEdition();
  current = { ...base, ...hooks, limits: { ...base.limits, ...hooks.limits } };
}

/** Restores the community defaults (tests). */
export function resetEdition(): void {
  current = communityEdition();
}

let loaded: Promise<void> | null = null;

/**
 * Loads the hosted-cloud plugin (src/cloud/index) when it is present and registers it.
 * In the open-source tree it is absent and the community defaults stay. Idempotent.
 */
export function loadEdition(): Promise<void> {
  if (loaded) return loaded;
  // A variable specifier keeps TypeScript from requiring the module at build time.
  const spec = "./cloud/index.js";
  loaded = import(/* @vite-ignore */ spec).then(
    async (mod: { register?: () => void | Promise<void> }) => {
      await mod.register?.();
    },
    (err: NodeJS.ErrnoException) => {
      const missing =
        err?.code === "ERR_MODULE_NOT_FOUND" ||
        /Cannot find module|Failed to load url|does not exist/i.test(String(err?.message ?? ""));
      if (!missing) throw err;
    },
  );
  return loaded;
}

// ── Wrappers core code calls ───────────────────────────────────────────────

export const effectivePlan = (db: DbClient, target: EffectivePlanTarget) => current.effectivePlan(db, target);

export const recordActivationEvent: EditionHooks["recordActivationEvent"] = (db, userId, event, metadata) =>
  current.recordActivationEvent(db, userId, event, metadata);

export const recordRequestLog: EditionHooks["recordRequestLog"] = (db, input) => current.recordRequestLog(db, input);

/** Best effort: metering failures never break user traffic. */
export async function recordUsageSafe(db: DbClient, input: RecordUsageInput): Promise<void> {
  try {
    await current.recordUsage(db, input);
  } catch {
    // ignore
  }
}

export const getOrgDailyEmbeddingTokens: EditionHooks["getOrgDailyEmbeddingTokens"] = (db, orgId, now) =>
  current.getOrgDailyEmbeddingTokens(db, orgId, now);

export const DISPOSABLE_EMAIL_ERROR =
  "Please use a permanent email address. Disposable email services aren't accepted.";
export const isDisposableEmail = (email: string): boolean => current.isDisposableEmail(email);

export const limits: PlanLimits = {
  assertCanCreateGroup: (...a) => current.limits.assertCanCreateGroup(...a),
  assertCanAddGroupMember: (...a) => current.limits.assertCanAddGroupMember(...a),
  assertCanCreateProject: (...a) => current.limits.assertCanCreateProject(...a),
  canAutoCreateProject: (...a) => current.limits.canAutoCreateProject(...a),
  assertCanCreateSkill: (...a) => current.limits.assertCanCreateSkill(...a),
  assertCanCreateMemory: (...a) => current.limits.assertCanCreateMemory(...a),
  assertCanIngestDocument: (...a) => current.limits.assertCanIngestDocument(...a),
  assertCanCreateTool: (...a) => current.limits.assertCanCreateTool(...a),
  assertCanCreateAgentToken: (...a) => current.limits.assertCanCreateAgentToken(...a),
  assertCanCreateWorkspace: (...a) => current.limits.assertCanCreateWorkspace(...a),
  assertCanAddWorkspaceMember: (...a) => current.limits.assertCanAddWorkspaceMember(...a),
  assertMonthlyMcpWriteLimit: (...a) => current.limits.assertMonthlyMcpWriteLimit(...a),
  assertMonthlyScriptRunLimit: (...a) => current.limits.assertMonthlyScriptRunLimit(...a),
  maxUploadBytesFor: (...a) => current.limits.maxUploadBytesFor(...a),
};

/** True when the community defaults are active (no hosted-cloud plugin). */
export const isCommunityEdition = (): boolean => current.name === "community";

export const {
  assertCanCreateGroup,
  assertCanAddGroupMember,
  assertCanCreateProject,
  canAutoCreateProject,
  assertCanCreateSkill,
  assertCanCreateMemory,
  assertCanIngestDocument,
  assertCanCreateTool,
  assertCanCreateAgentToken,
  assertCanCreateWorkspace,
  assertCanAddWorkspaceMember,
  assertMonthlyMcpWriteLimit,
  assertMonthlyScriptRunLimit,
  maxUploadBytesFor,
} = limits;
