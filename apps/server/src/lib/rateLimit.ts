import type { Context, MiddlewareHandler } from "hono";
import type { UserPrincipal } from "@memonix/shared";
import { isTrustProxyEnabled } from "../config.js";

export interface RateLimitSpec {
  /** Maximum tokens in the bucket (burst capacity). */
  capacity: number;
  /** Number of tokens refilled per windowMs (defaults to capacity). */
  refillAmount?: number;
  /** Refill window in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until at least 1 token is available (0 when allowed). */
  retryAfterSeconds: number;
  /** Epoch ms when the bucket will be back to full capacity (or next token when rejected). */
  resetAtMs: number;
}

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export type PlanTier = "free" | "pro" | "team" | "business" | "enterprise";

/**
 * Default rate limits (MNX-012, MNX-071).
 * - `/api/*` (global catch-all): 20 requests/s per IP
 * - `/api/auth/*`: 5 requests/min per IP
 * - `/api/self-host/inquiry`: 5 requests/15 min per IP
 * - `/api/analytics/event`: 60 requests/min per IP
 * - `/mcp` authenticated:
 *     - per-token per-minute + per-second burst (scaled by plan)
 *     - per-org aggregate per-minute + per-second burst (scaled by plan)
 *     - per-IP per-second burst: 30 requests/s per IP
 * - `/mcp` invalid/missing auth: 10 failed attempts/min per IP (credential-stuffing guard)
 */
export const DEFAULT_RATE_LIMITS = {
  apiIp: { capacity: 20, windowMs: 1_000 } satisfies RateLimitSpec,
  auth: { capacity: 5, windowMs: 60_000 } satisfies RateLimitSpec,
  selfHostInquiry: { capacity: 5, windowMs: 15 * 60_000 } satisfies RateLimitSpec,
  analyticsEvent: { capacity: 60, windowMs: 60_000 } satisfies RateLimitSpec,
  mcpAuthFail: { capacity: 10, windowMs: 60_000 } satisfies RateLimitSpec,
  mcpIpBurst: { capacity: 30, windowMs: 1_000 } satisfies RateLimitSpec,
} as const;

export const MCP_PLAN_RATE_LIMITS: Record<PlanTier, RateLimitSpec> = {
  free: { capacity: 120, windowMs: 60_000 },
  pro: { capacity: 300, windowMs: 60_000 },
  team: { capacity: 600, windowMs: 60_000 },
  business: { capacity: 1200, windowMs: 60_000 },
  enterprise: { capacity: 1200, windowMs: 60_000 },
};

/** Per-token per-second burst limits on `/mcp`, scaled by plan (MNX-071). */
export const MCP_PLAN_BURST_LIMITS: Record<PlanTier, RateLimitSpec> = {
  free: { capacity: 20, refillAmount: 10, windowMs: 1_000 },
  pro: { capacity: 40, refillAmount: 20, windowMs: 1_000 },
  team: { capacity: 60, refillAmount: 30, windowMs: 1_000 },
  business: { capacity: 100, refillAmount: 50, windowMs: 1_000 },
  enterprise: { capacity: 100, refillAmount: 50, windowMs: 1_000 },
};

/** Per-org aggregate per-second burst limits on `/mcp`, scaled by plan (MNX-071). */
export const MCP_ORG_BURST_LIMITS: Record<PlanTier, RateLimitSpec> = {
  free: { capacity: 30, refillAmount: 15, windowMs: 1_000 },
  pro: { capacity: 60, refillAmount: 30, windowMs: 1_000 },
  team: { capacity: 120, refillAmount: 60, windowMs: 1_000 },
  business: { capacity: 240, refillAmount: 120, windowMs: 1_000 },
  enterprise: { capacity: 300, refillAmount: 150, windowMs: 1_000 },
};

/** Per-org aggregate per-minute limits on `/mcp`, scaled by plan (MNX-071). */
export const MCP_ORG_RATE_LIMITS: Record<PlanTier, RateLimitSpec> = {
  free: { capacity: 240, windowMs: 60_000 },
  pro: { capacity: 600, windowMs: 60_000 },
  team: { capacity: 1500, windowMs: 60_000 },
  business: { capacity: 3600, windowMs: 60_000 },
  enterprise: { capacity: 6000, windowMs: 60_000 },
};

/**
 * Per-token per-minute limits for MCP write tools that call the embeddings
 * provider (MNX-074). They sit on top of the shared per-token/per-org buckets,
 * so cheap reads never compete with them.
 */
export const MCP_EXPENSIVE_TOOL_LIMITS: Record<string, RateLimitSpec> = {
  ingest_document: { capacity: 10, windowMs: 60_000 },
  save_memory: { capacity: 60, windowMs: 60_000 },
  upsert_skill: { capacity: 30, windowMs: 60_000 },
};

/**
 * Per-org daily ceiling on embedding tokens sent to a paid provider
 * (usage_ledger, UTC day), scaled by plan (MNX-074). Reaching it pauses the
 * expensive MCP write tools until 00:00 UTC; reads keep working.
 */
export const EMBEDDING_DAILY_TOKEN_CEILINGS: Record<PlanTier, number> = {
  free: 500_000,
  pro: 2_000_000,
  team: 5_000_000,
  business: 20_000_000,
  enterprise: 50_000_000,
};

/** Seconds from `nowMs` until the next 00:00 UTC (at least 1). */
export function secondsUntilUtcMidnight(nowMs: number): number {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

export interface RateLimitCheck {
  key: string;
  spec: RateLimitSpec;
  cost?: number;
}

export interface RateLimitOptions {
  /** Set false to disable HTTP rate limiting (e.g. in non-rate-limit test suites). Defaults to true. */
  enabled?: boolean;
  /** Optional shared limiter instance (defaults to a fresh instance per app). */
  limiter?: TokenBucketLimiter;
  /** Optional clock override for deterministic tests. */
  now?: () => number;
  /** Optional resolver for a principal's plan tier (defaults to "free" until MNX-017 subscriptions land). */
  resolvePlanTier?: (principal: UserPrincipal) => Promise<PlanTier> | PlanTier;
  /** Optional overrides for individual route specs. */
  limits?: {
    apiIp?: RateLimitSpec;
    auth?: RateLimitSpec;
    selfHostInquiry?: RateLimitSpec;
    analyticsEvent?: RateLimitSpec;
    mcpAuthFail?: RateLimitSpec;
    mcpIpBurst?: RateLimitSpec;
    mcpByPlan?: Partial<Record<PlanTier, RateLimitSpec>>;
    mcpBurstByPlan?: Partial<Record<PlanTier, RateLimitSpec>>;
    mcpOrgByPlan?: Partial<Record<PlanTier, RateLimitSpec>>;
    mcpOrgBurstByPlan?: Partial<Record<PlanTier, RateLimitSpec>>;
    /** Per-tool overrides for MCP_EXPENSIVE_TOOL_LIMITS (keys are tool names). */
    mcpExpensiveTools?: Partial<Record<string, RateLimitSpec>>;
    /** Per-plan overrides for EMBEDDING_DAILY_TOKEN_CEILINGS. */
    embeddingDailyTokensByPlan?: Partial<Record<PlanTier, number>>;
  };
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(options?: { now?: () => number; maxKeys?: number }) {
    this.now = options?.now ?? (() => Date.now());
    this.maxKeys = options?.maxKeys ?? 20_000;
  }

  /**
   * Checks whether the bucket for `key` currently has at least `cost` tokens
   * without consuming them.
   */
  peek(key: string, spec: RateLimitSpec, cost = 1): RateLimitResult {
    const nowMs = this.now();
    const ratePerMs = (spec.refillAmount ?? spec.capacity) / spec.windowMs;
    const existing = this.buckets.get(key);
    const tokens = existing
      ? Math.min(spec.capacity, existing.tokens + Math.max(0, nowMs - existing.lastRefillMs) * ratePerMs)
      : spec.capacity;

    if (tokens >= cost) {
      const missingAfter = Math.max(0, spec.capacity - tokens);
      return {
        allowed: true,
        limit: spec.capacity,
        remaining: Math.floor(tokens),
        retryAfterSeconds: 0,
        resetAtMs: nowMs + Math.ceil(missingAfter / ratePerMs),
      };
    }

    const needed = cost - tokens;
    const waitMs = Math.ceil(needed / ratePerMs);
    const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
    return {
      allowed: false,
      limit: spec.capacity,
      remaining: 0,
      retryAfterSeconds,
      resetAtMs: nowMs + waitMs,
    };
  }

  /**
   * Attempts to consume `cost` tokens from `key`'s bucket.
   */
  consume(key: string, spec: RateLimitSpec, cost = 1): RateLimitResult {
    const nowMs = this.now();
    const ratePerMs = (spec.refillAmount ?? spec.capacity) / spec.windowMs;
    const existing = this.buckets.get(key);
    const refilled = existing
      ? Math.min(spec.capacity, existing.tokens + Math.max(0, nowMs - existing.lastRefillMs) * ratePerMs)
      : spec.capacity;

    if (refilled >= cost) {
      const remainingTokens = refilled - cost;
      this.buckets.set(key, { tokens: remainingTokens, lastRefillMs: nowMs });
      this.evictIfNeeded(nowMs, spec);
      const missing = Math.max(0, spec.capacity - remainingTokens);
      return {
        allowed: true,
        limit: spec.capacity,
        remaining: Math.floor(remainingTokens),
        retryAfterSeconds: 0,
        resetAtMs: nowMs + Math.ceil(missing / ratePerMs),
      };
    }

    // Persist the refilled state so timestamps stay accurate without going negative.
    this.buckets.set(key, { tokens: refilled, lastRefillMs: nowMs });
    this.evictIfNeeded(nowMs, spec);
    const needed = cost - refilled;
    const waitMs = Math.ceil(needed / ratePerMs);
    const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
    return {
      allowed: false,
      limit: spec.capacity,
      remaining: 0,
      retryAfterSeconds,
      resetAtMs: nowMs + waitMs,
    };
  }

  /**
   * Atomically evaluates multiple buckets against a single timestamp.
   * If any bucket lacks tokens, none of the buckets are deducted and the
   * most restrictive rejection (longest Retry-After) is returned.
   * If all buckets allow the request, all are deducted and the tightest
   * remaining quota is returned for response headers.
   */
  consumeAll(checks: RateLimitCheck[]): RateLimitResult {
    if (checks.length === 0) {
      return {
        allowed: true,
        limit: 0,
        remaining: 0,
        retryAfterSeconds: 0,
        resetAtMs: this.now(),
      };
    }

    const nowMs = this.now();
    const evaluated = checks.map((check) => {
      const cost = check.cost ?? 1;
      const { spec } = check;
      const ratePerMs = (spec.refillAmount ?? spec.capacity) / spec.windowMs;
      const existing = this.buckets.get(check.key);
      const refilled = existing
        ? Math.min(spec.capacity, existing.tokens + Math.max(0, nowMs - existing.lastRefillMs) * ratePerMs)
        : spec.capacity;
      return { key: check.key, spec, cost, ratePerMs, refilled };
    });

    let worstBlocked: RateLimitResult | null = null;
    for (const item of evaluated) {
      if (item.refilled < item.cost) {
        const needed = item.cost - item.refilled;
        const waitMs = Math.ceil(needed / item.ratePerMs);
        const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
        const blocked: RateLimitResult = {
          allowed: false,
          limit: item.spec.capacity,
          remaining: 0,
          retryAfterSeconds,
          resetAtMs: nowMs + waitMs,
        };
        if (
          !worstBlocked ||
          blocked.retryAfterSeconds > worstBlocked.retryAfterSeconds ||
          (blocked.retryAfterSeconds === worstBlocked.retryAfterSeconds &&
            blocked.resetAtMs > worstBlocked.resetAtMs)
        ) {
          worstBlocked = blocked;
        }
      }
    }

    if (worstBlocked) {
      return worstBlocked;
    }

    let tightest: RateLimitResult | null = null;
    for (const item of evaluated) {
      const remainingTokens = item.refilled - item.cost;
      this.buckets.set(item.key, { tokens: remainingTokens, lastRefillMs: nowMs });
      this.evictIfNeeded(nowMs, item.spec);
      const missing = Math.max(0, item.spec.capacity - remainingTokens);
      const result: RateLimitResult = {
        allowed: true,
        limit: item.spec.capacity,
        remaining: Math.floor(remainingTokens),
        retryAfterSeconds: 0,
        resetAtMs: nowMs + Math.ceil(missing / item.ratePerMs),
      };
      if (
        !tightest ||
        result.remaining < tightest.remaining ||
        (result.remaining === tightest.remaining && result.limit < tightest.limit)
      ) {
        tightest = result;
      }
    }

    return tightest!;
  }

  reset(): void {
    this.buckets.clear();
  }

  get size(): number {
    return this.buckets.size;
  }

  private evictIfNeeded(nowMs: number, fallbackSpec: RateLimitSpec): void {
    if (this.buckets.size <= this.maxKeys) return;
    // Drop idle entries older than a window first, then oldest entries if still over cap.
    const cutoff = nowMs - Math.max(fallbackSpec.windowMs, 60_000);
    for (const [k, b] of this.buckets) {
      if (b.lastRefillMs < cutoff) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  // Strip IPv4-mapped IPv6 prefix (e.g. "::ffff:127.0.0.1" -> "127.0.0.1")
  if (trimmed.toLowerCase().startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  return trimmed;
}

/**
 * Returns true when the direct TCP peer is a loopback or private-network address
 * (e.g. Caddy on Docker's internal bridge network). Public socket peers are never
 * trusted to assert a proxied client IP even when TRUST_PROXY=true.
 */
export function isTrustedProxyAddress(ip: string): boolean {
  const normalized = normalizeIp(ip).toLowerCase();
  if (!normalized) return false;
  if (normalized === "::1" || normalized.startsWith("127.")) return true;
  if (normalized.startsWith("10.")) return true;
  if (normalized.startsWith("192.168.")) return true;
  if (normalized.startsWith("172.")) {
    const second = Number(normalized.split(".")[1]);
    if (Number.isInteger(second) && second >= 16 && second <= 31) return true;
  }
  // IPv6 Unique Local (fc00::/7) and Link-Local (fe80::/10)
  if (normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe80:")) {
    return true;
  }
  return false;
}

/**
 * Extracts the client IP for rate limiting and audit logging (MNX-073).
 *
 * Never trusts client-supplied `CF-Connecting-IP` or `X-Forwarded-For` directly.
 * Caddy validates Cloudflare's IP ranges via `trusted_proxies`, strips untrusted
 * forwarding headers, and sets `X-Real-IP` to `{client_ip}`.
 *
 * The app only honours `X-Real-IP` when `trustProxy` is enabled (via `TRUST_PROXY=true`
 * or `createApp(db, { trustProxy: true })`) AND either the TCP peer is a private/loopback
 * proxy address or no socket is attached (in-memory test requests). Otherwise it uses
 * Node's socket `remoteAddress`.
 */
export function getClientIp(
  c: {
    req: { header: (name: string) => string | undefined };
    env?: unknown;
    get?: (key: string) => unknown;
  },
  options?: { trustProxy?: boolean },
): string {
  const rawSocket = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming?.socket?.remoteAddress;
  const socketAddr = rawSocket ? normalizeIp(rawSocket) : "";

  const ctxTrustProxy = typeof c.get === "function" ? c.get("trustProxy") : undefined;
  const trustProxy =
    options?.trustProxy ??
    (typeof ctxTrustProxy === "boolean" ? ctxTrustProxy : isTrustProxyEnabled());

  if (trustProxy && (!socketAddr || isTrustedProxyAddress(socketAddr))) {
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return normalizeIp(realIp);
  }

  if (socketAddr) return socketAddr;
  return "unknown";
}

export function applyRateLimitHeaders(headers: Headers, result: RateLimitResult): void {
  headers.set("X-RateLimit-Limit", String(result.limit));
  headers.set("X-RateLimit-Remaining", String(result.remaining));
  headers.set("X-RateLimit-Reset", String(Math.ceil(result.resetAtMs / 1000)));
  if (!result.allowed) {
    headers.set("Retry-After", String(result.retryAfterSeconds));
  }
}

/**
 * Hono middleware applying a per-IP token bucket to a route or path prefix.
 */
export function ipRateLimitMiddleware(
  limiter: TokenBucketLimiter,
  scope: string,
  spec: RateLimitSpec,
): MiddlewareHandler {
  return async (c: Context, next) => {
    if (c.req.method === "OPTIONS") {
      await next();
      return;
    }

    const ip = getClientIp(c);
    const result = limiter.consume(`${scope}:ip:${ip}`, spec);

    if (!result.allowed) {
      const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
      applyRateLimitHeaders(headers, result);
      return new Response(
        JSON.stringify({
          error: "Too many requests. Please try again later.",
          retryAfterSeconds: result.retryAfterSeconds,
        }),
        { status: 429, headers },
      );
    }

    await next();
    const existingRemaining = c.res.headers.get("X-RateLimit-Remaining");
    if (
      existingRemaining === null ||
      result.remaining < Number(existingRemaining)
    ) {
      applyRateLimitHeaders(c.res.headers, result);
    }
  };
}
