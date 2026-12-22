import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { config } from "./config.js";
import type { DbClient } from "./db/client.js";
import { hasApiTokenPrefix, hashApiToken, resolvePrincipalFromBearerWithMeta } from "./lib/auth.js";
import { INPUT_LIMITS } from "./lib/inputLimits.js";
import { captureError, readWebMonitoringConfig } from "./lib/monitoring.js";
import {
  applyRateLimitHeaders,
  DEFAULT_RATE_LIMITS,
  EMBEDDING_DAILY_TOKEN_CEILINGS,
  getClientIp,
  MCP_EXPENSIVE_TOOL_LIMITS,
  MCP_ORG_BURST_LIMITS,
  MCP_ORG_RATE_LIMITS,
  MCP_PLAN_BURST_LIMITS,
  MCP_PLAN_RATE_LIMITS,
  secondsUntilUtcMidnight,
  TokenBucketLimiter,
  type RateLimitCheck,
  type RateLimitOptions,
  type RateLimitResult,
  type RateLimitSpec,
} from "./lib/rateLimit.js";
import { handleMcpHttpRequest } from "./mcp/server.js";
import { createApiRouter } from "./routes/api.js";
import { edition, getOrgDailyEmbeddingTokens, recordActivationEvent, recordRequestLog, recordUsageSafe } from "./edition.js";
import { resolveWorkspaceId } from "./services/scope.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const STATIC_ASSET_EXTS = new Set([
  ".js",
  ".css",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".mp4",
  ".webm",
  ".ico",
  ".woff2",
  ".map",
]);

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // Cloudflare Turnstile widget on sign-up/sign-in and public forms (MNX-039)
  "script-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  // Sentry browser ingest (MNX-037), e.g. o123.ingest.us.sentry.io
  "connect-src 'self' https://*.paddle.com https://*.paddle.io https://*.sentry.io",
  "frame-src 'self' https://*.paddle.com https://challenges.cloudflare.com",
  "media-src 'self'",
].join("; ");

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

/**
 * Resolves whether an incoming Origin header is permitted by CORS policy (MNX-038).
 * Only the configured APP_ORIGIN, explicit CORS_ALLOWED_ORIGINS, and (outside production)
 * localhost/127.0.0.1 origins are allowed — never arbitrary third-party origins.
 */
export function resolveAllowedCorsOrigin(
  origin: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configuredAppOrigin = normalizeOrigin(env.APP_ORIGIN?.trim() || config.appOrigin);
  if (!origin) return "";
  const normalized = normalizeOrigin(origin);
  if (normalized === configuredAppOrigin) return normalized;

  const extra = (env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);
  if (extra.includes(normalized) || config.corsAllowedOrigins.includes(normalized)) {
    return normalized;
  }

  if (env.NODE_ENV !== "production") {
    try {
      const parsed = new URL(normalized);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      ) {
        return normalized;
      }
    } catch {
      return "";
    }
  }

  return "";
}

/**
 * JSON-RPC 429 for MCP limits that name a tool (MNX-074): Retry-After and
 * X-RateLimit-* headers, plus machine-readable details in `error.data`.
 */
function mcpRateLimitResponse(
  result: RateLimitResult,
  message: string,
  id: string | number | null,
  data: Record<string, unknown>,
): Response {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
  applyRateLimitHeaders(headers, result);
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32029,
        message,
        data: { ...data, retryAfterSeconds: result.retryAfterSeconds },
      },
      id,
    }),
    { status: 429, headers },
  );
}

export interface CreateAppOptions {
  rateLimit?: RateLimitOptions;
  maxBodyBytes?: number;
  /** Trust the X-Real-IP header set by Caddy (overrides TRUST_PROXY env var). */
  trustProxy?: boolean;
}

export function createApp(db: DbClient, options?: CreateAppOptions): Hono {
  const app = new Hono();
  const maxBodyBytes = options?.maxBodyBytes ?? INPUT_LIMITS.maxRequestBodyBytes;
  const rateLimitEnabled = options?.rateLimit?.enabled !== false;
  const rateLimiter =
    options?.rateLimit?.limiter ?? new TokenBucketLimiter({ now: options?.rateLimit?.now });

  if (typeof options?.trustProxy === "boolean") {
    const trustProxyVal = options.trustProxy;
    app.use("*", async (c, next) => {
      c.set("trustProxy" as never, trustProxyVal as never);
      await next();
    });
  }

  // ── Security Headers & Cookie Hardening (MNX-038) ───────────────────────
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("X-Content-Type-Options")) {
      c.res.headers.set("X-Content-Type-Options", "nosniff");
    }
    if (!c.res.headers.has("X-Frame-Options")) {
      c.res.headers.set("X-Frame-Options", "DENY");
    }
    if (!c.res.headers.has("Referrer-Policy")) {
      c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    if (!c.res.headers.has("Permissions-Policy")) {
      c.res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    }
    if (!c.res.headers.has("Content-Security-Policy")) {
      c.res.headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    }
    if (c.req.path.startsWith("/api/auth/") && !c.res.headers.has("Cache-Control")) {
      c.res.headers.set("Cache-Control", "no-store");
    }
    // Ensure Set-Cookie headers carry Secure whenever APP_ORIGIN uses HTTPS,
    // even if a reverse proxy omits X-Forwarded-Proto.
    const appOrigin = (process.env.APP_ORIGIN?.trim() || config.appOrigin).toLowerCase();
    if (appOrigin.startsWith("https://")) {
      const setCookie = c.res.headers.get("Set-Cookie");
      if (setCookie && !/;\s*secure\b/i.test(setCookie)) {
        c.res.headers.set("Set-Cookie", `${setCookie}; Secure`);
      }
    }
  });

  app.use(
    "*",
    cors({
      origin: (origin) => resolveAllowedCorsOrigin(origin),
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "Mcp-Session-Id",
        "Accept",
        "X-Memonix-Workspace",
        "X-MyMem-Workspace",
      ],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      exposeHeaders: [
        "Mcp-Session-Id",
        "Retry-After",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
      ],
    }),
  );

  // ── Request Body Size Limits (MNX-072) ──────────────────────────────────
  // Runs before telemetry middleware so oversized bodies are rejected with 413
  // without being cloned or buffered in memory.
  app.use(
    "/mcp",
    bodyLimit({
      maxSize: maxBodyBytes,
      onError: (c) =>
        c.json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32013,
              message: `Request body too large. Maximum allowed size is ${maxBodyBytes} bytes.`,
            },
            id: null,
          },
          413,
        ),
    }),
  );

  const apiBodyLimit = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) =>
      c.json(
        {
          error: `Request body too large. Maximum allowed size is ${maxBodyBytes} bytes.`,
        },
        413,
      ),
  });
  // File uploads (MNX-092) get their own, larger cap: the file plus multipart overhead.
  // The per-plan file size is checked again in services/docUpload.ts.
  const uploadBodyBytes = INPUT_LIMITS.maxUploadBytes + 1024 * 1024;
  const uploadBodyLimit = bodyLimit({
    maxSize: uploadBodyBytes,
    onError: (c) =>
      c.json({ error: `Upload too large. Maximum allowed size is ${INPUT_LIMITS.maxUploadBytes} bytes.` }, 413),
  });
  app.use("/api/*", (c, next) =>
    c.req.path === "/api/docs/upload" ? uploadBodyLimit(c, next) : apiBodyLimit(c, next),
  );

  app.use(
    "/webhooks/*",
    bodyLimit({
      maxSize: maxBodyBytes,
      onError: (c) =>
        c.json(
          {
            error: `Request body too large. Maximum allowed size is ${maxBodyBytes} bytes.`,
          },
          413,
        ),
    }),
  );

  // ── Request Telemetry & AI Crawler Monitoring Middleware ────────────────
  app.use("*", async (c, next) => {
    const reqPath = c.req.path;
    const method = c.req.method;
    if (method === "OPTIONS" || STATIC_ASSET_EXTS.has(extname(reqPath))) {
      await next();
      return;
    }

    const startedAt = performance.now();
    let mcpMethod: string | null = null;
    let mcpTool: string | null = null;

    if (reqPath === "/mcp" && method === "POST") {
      try {
        const body = (await c.req.raw.clone().json()) as {
          method?: string;
          params?: { name?: string };
        };
        if (typeof body?.method === "string") {
          mcpMethod = body.method;
          if (body.method === "tools/call" && typeof body.params?.name === "string") {
            mcpTool = body.params.name;
          }
        }
      } catch {
        // ignore non-JSON payloads
      }
    }

    await next();

    const durationMs = performance.now() - startedAt;
    const routeGroup: "mcp" | "api" | "public" | "health" =
      reqPath === "/mcp"
        ? "mcp"
        : reqPath.startsWith("/api")
          ? "api"
          : reqPath === "/health"
            ? "health"
            : "public";

    const userId = c.res.headers.get("X-Memonix-User-Id") || null;
    const orgId = c.res.headers.get("X-Memonix-Org-Id") || null;
    if (userId) c.res.headers.delete("X-Memonix-User-Id");
    if (orgId) c.res.headers.delete("X-Memonix-Org-Id");

    await recordRequestLog(db, {
      method,
      path: reqPath,
      routeGroup,
      statusCode: c.res.status,
      durationMs,
      userId,
      orgId,
      mcpMethod,
      mcpTool,
      userAgent: c.req.header("User-Agent"),
      country: c.req.header("CF-IPCountry"),
    });
    // MNX-044: first successful MCP request by this user (memoized, so one write per user).
    if (routeGroup === "mcp" && userId && c.res.status < 400) {
      await recordActivationEvent(db, userId, "first_mcp_call", {
        method: mcpMethod ?? null,
        tool: mcpTool ?? null,
      });
    }
  });

  // MNX-037: uptime monitors poll this, so it checks the database too and answers 503 when
  // Postgres is unreachable (a plain 200 would hide the outage that matters most).
  app.get("/health", async (c) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        db.query("SELECT 1"),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("db health check timed out")), 3000);
        }),
      ]);
      return c.json({ status: "ok", driver: db.driver, service: "memonix" });
    } catch (err) {
      console.error("[health] database check failed:", err);
      return c.json({ status: "error", driver: db.driver, service: "memonix", db: "unreachable" }, 503);
    } finally {
      clearTimeout(timer);
    }
  });

  // Public browser error-monitoring settings (MNX-037). A Sentry DSN is meant to be public.
  app.get("/api/monitoring/config", (c) => {
    const cfg = readWebMonitoringConfig();
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ sentryDsn: cfg.dsn || null, environment: cfg.environment, release: cfg.release || null });
  });

  // ── Streamable HTTP MCP Endpoint (Harness-Agnostic) ─────────────────────
  app.all("/mcp", async (c) => {
    const ip = getClientIp(c);
    const failSpec = options?.rateLimit?.limits?.mcpAuthFail ?? DEFAULT_RATE_LIMITS.mcpAuthFail;
    const ipBurstSpec = options?.rateLimit?.limits?.mcpIpBurst ?? DEFAULT_RATE_LIMITS.mcpIpBurst;

    // Pre-lookup per-IP limits (MNX-073): reject bad-token floods and IP bursts
    // BEFORE querying Postgres for the bearer token.
    let preIpBurstResult: RateLimitResult | null = null;
    if (rateLimitEnabled) {
      const failPeek = rateLimiter.peek(`mcp:authfail:ip:${ip}`, failSpec);
      if (!failPeek.allowed) {
        const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
        applyRateLimitHeaders(headers, failPeek);
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32029,
              message: `Too many unauthorized requests. Retry after ${failPeek.retryAfterSeconds}s.`,
            },
            id: null,
          }),
          { status: 429, headers },
        );
      }

      preIpBurstResult = rateLimiter.consume(`mcp:ip:${ip}:burst`, ipBurstSpec);
      if (!preIpBurstResult.allowed) {
        const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
        applyRateLimitHeaders(headers, preIpBurstResult);
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32029,
              message: `Rate limit exceeded. Retry after ${preIpBurstResult.retryAfterSeconds}s.`,
            },
            id: null,
          }),
          { status: 429, headers },
        );
      }
    }

    const authHeader = c.req.header("Authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const resolvedAuth = bearer ? await resolvePrincipalFromBearerWithMeta(db, bearer) : null;
    const principal = resolvedAuth?.principal ?? null;
    const tokenId = resolvedAuth?.tokenId ?? null;

    if (!principal) {
      if (rateLimitEnabled) {
        const failRl = rateLimiter.consume(`mcp:authfail:ip:${ip}`, failSpec);
        if (!failRl.allowed) {
          const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
          applyRateLimitHeaders(headers, failRl);
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              error: {
                code: -32029,
                message: `Too many unauthorized requests. Retry after ${failRl.retryAfterSeconds}s.`,
              },
              id: null,
            }),
            { status: 429, headers },
          );
        }
      }
      return c.json(
        {
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message: "Unauthorized: provide a valid Bearer token (Authorization: Bearer mnx_...)",
          },
          id: null,
        },
        401,
      );
    }

    // Capture MCP op metadata and request size before rate limiting (the
    // per-tool buckets need the tool name) and before delegating to transport.
    let mcpMethod: string | null = null;
    let mcpTool: string | null = null;
    let workspaceArg: string | null = null;
    let requestBytes = 0;
    let rpcId: string | number | null = null;
    // Count of tools/call per tool name, including JSON-RPC batches (MNX-074).
    const toolCallCounts = new Map<string, number>();

    if (c.req.method === "POST") {
      try {
        const rawText = await c.req.raw.clone().text();
        requestBytes = Buffer.byteLength(rawText, "utf8");
        type RpcBody = {
          id?: unknown;
          method?: string;
          params?: { name?: string; arguments?: { workspace?: unknown } };
        };
        const parsed = JSON.parse(rawText) as RpcBody | RpcBody[];
        for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
          if (msg?.method === "tools/call" && typeof msg.params?.name === "string") {
            toolCallCounts.set(msg.params.name, (toolCallCounts.get(msg.params.name) ?? 0) + 1);
          }
        }
        const body = Array.isArray(parsed) ? null : parsed;
        if (typeof body?.method === "string") {
          mcpMethod = body.method;
          if (typeof body.id === "string" || typeof body.id === "number") rpcId = body.id;
          if (body.method === "tools/call" && typeof body.params?.name === "string") {
            mcpTool = body.params.name;
          }
          if (typeof body.params?.arguments?.workspace === "string") {
            workspaceArg = body.params.arguments.workspace;
          }
        }
      } catch {
        // ignore non-JSON payloads
      }
    }

    let mcpRateResult: RateLimitResult | null = preIpBurstResult;
    if (rateLimitEnabled) {
      const tier = options?.rateLimit?.resolvePlanTier
        ? await options.rateLimit.resolvePlanTier(principal)
        : "free";
      const minuteSpec = options?.rateLimit?.limits?.mcpByPlan?.[tier] ?? MCP_PLAN_RATE_LIMITS[tier];
      const burstSpec =
        options?.rateLimit?.limits?.mcpBurstByPlan?.[tier] ?? MCP_PLAN_BURST_LIMITS[tier];
      const orgMinuteSpec =
        options?.rateLimit?.limits?.mcpOrgByPlan?.[tier] ?? MCP_ORG_RATE_LIMITS[tier];
      const orgBurstSpec =
        options?.rateLimit?.limits?.mcpOrgBurstByPlan?.[tier] ?? MCP_ORG_BURST_LIMITS[tier];

      const tokenKey = hasApiTokenPrefix(bearer)
        ? `mcp:token:${hashApiToken(bearer)}`
        : `mcp:session:${principal.userId}`;

      const checks: RateLimitCheck[] = [
        { key: tokenKey, spec: minuteSpec },
        { key: `${tokenKey}:burst`, spec: burstSpec },
        { key: `mcp:org:${principal.orgId}`, spec: orgMinuteSpec },
        { key: `mcp:org:${principal.orgId}:burst`, spec: orgBurstSpec },
      ];

      // Expensive (embedding) write tools: own per-token buckets plus a daily
      // per-org embedding-token ceiling (MNX-074). Reads are unaffected.
      const expensiveCalls: Array<{ tool: string; count: number; spec: RateLimitSpec }> = [];
      for (const [tool, count] of toolCallCounts) {
        const spec =
          options?.rateLimit?.limits?.mcpExpensiveTools?.[tool] ??
          (Object.hasOwn(MCP_EXPENSIVE_TOOL_LIMITS, tool) ? MCP_EXPENSIVE_TOOL_LIMITS[tool] : undefined);
        if (spec) expensiveCalls.push({ tool, count, spec });
      }

      if (expensiveCalls.length > 0) {
        for (const { tool, count, spec } of expensiveCalls) {
          const key = `${tokenKey}:tool:${tool}`;
          const peek = rateLimiter.peek(key, spec, count);
          if (!peek.allowed) {
            return mcpRateLimitResponse(
              peek,
              `Rate limit exceeded for ${tool}: at most ${spec.capacity} calls per ${Math.round(
                spec.windowMs / 1000,
              )}s per token. Retry after ${peek.retryAfterSeconds}s. Read tools still work.`,
              rpcId,
              { tool, limit: spec.capacity, windowSeconds: Math.round(spec.windowMs / 1000) },
            );
          }
          checks.push({ key, spec, cost: count });
        }

        const ceiling =
          options?.rateLimit?.limits?.embeddingDailyTokensByPlan?.[tier] ??
          EMBEDDING_DAILY_TOKEN_CEILINGS[tier];
        const nowMs = Date.now();
        const used = await getOrgDailyEmbeddingTokens(db, principal.orgId, new Date(nowMs));
        if (used >= ceiling) {
          const retryAfterSeconds = secondsUntilUtcMidnight(nowMs);
          const tool = expensiveCalls[0].tool;
          return mcpRateLimitResponse(
            {
              allowed: false,
              limit: ceiling,
              remaining: 0,
              retryAfterSeconds,
              resetAtMs: nowMs + retryAfterSeconds * 1000,
            },
            `Daily embedding limit reached for this organization (${used.toLocaleString(
              "en-US",
            )} of ${ceiling.toLocaleString("en-US")} tokens today), so ${tool} is paused until 00:00 UTC. Retry after ${retryAfterSeconds}s. Read tools still work.`,
            rpcId,
            { tool, dailyEmbeddingTokens: used, dailyEmbeddingTokenLimit: ceiling },
          );
        }
      }

      const authRateResult = rateLimiter.consumeAll(checks);

      if (!authRateResult.allowed) {
        const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
        applyRateLimitHeaders(headers, authRateResult);
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32029,
              message: `Rate limit exceeded. Retry after ${authRateResult.retryAfterSeconds}s.`,
            },
            id: null,
          }),
          { status: 429, headers },
        );
      }

      if (
        !mcpRateResult ||
        authRateResult.remaining < mcpRateResult.remaining ||
        (authRateResult.remaining === mcpRateResult.remaining &&
          authRateResult.limit < mcpRateResult.limit)
      ) {
        mcpRateResult = authRateResult;
      }
    }

    const mcpStartedAt = performance.now();
    const res = await handleMcpHttpRequest(db, principal, c.req.raw);
    const mcpDurationMs = performance.now() - mcpStartedAt;

    const headers = new Headers(res.headers);
    if (mcpRateResult) applyRateLimitHeaders(headers, mcpRateResult);
    headers.set("X-Memonix-User-Id", principal.userId);
    headers.set("X-Memonix-Org-Id", principal.orgId);

    const contentType = headers.get("content-type") ?? "";
    let responseBody: BodyInit | null = res.body;
    let responseBytes = 0;
    let usageStatus: "ok" | "error" = res.status >= 400 ? "error" : "ok";

    if (!contentType.includes("text/event-stream")) {
      const buf = await res.arrayBuffer();
      responseBytes = buf.byteLength;
      responseBody = buf;
      if (usageStatus === "ok" && contentType.includes("application/json") && buf.byteLength > 0) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(buf)) as {
            error?: unknown;
            result?: { isError?: boolean };
          };
          if (parsed?.error || parsed?.result?.isError === true) {
            usageStatus = "error";
          }
        } catch {
          // ignore non-JSON bodies
        }
      }
    }

    const targetWorkspaceId = workspaceArg
      ? (await resolveWorkspaceId(db, principal.orgId, workspaceArg, principal.workspaceIds)) ??
        principal.defaultWorkspaceId
      : principal.defaultWorkspaceId;

    const op = mcpTool
      ? `mcp:${mcpTool}`
      : mcpMethod
        ? `mcp:${mcpMethod}`
        : `mcp:${c.req.method.toLowerCase()}`;

    await recordUsageSafe(db, {
      orgId: principal.orgId,
      workspaceId: targetWorkspaceId,
      userId: principal.userId,
      tokenId,
      op,
      category: "mcp",
      bytes: requestBytes + responseBytes,
      estCost: 0,
      durationMs: mcpDurationMs,
      status: usageStatus,
      metadata: {
        mcpMethod,
        mcpTool,
        statusCode: res.status,
      },
    });

    return new Response(responseBody, { status: res.status, statusText: res.statusText, headers });
  });

  // Hosted-cloud routes (webhooks, SEO and security.txt files); none in the open-source core.
  for (const hook of edition().appRoutes) hook(app, { db });

  // MNX-037: last-resort handler for errors outside the API router (MCP transport, static
  // files, webhooks). The API router has its own onError, which reports to Sentry as well.
  app.onError((err, c) => {
    console.error("[app] Unhandled error:", err);
    captureError(err, { route: c.req.routePath || c.req.path, method: c.req.method });
    return c.json({ error: "Internal server error" }, 500);
  });

  // ── REST API for Web UI ─────────────────────────────────────────────────
  app.route(
    "/api",
    createApiRouter(db, {
      rateLimit: rateLimitEnabled
        ? { ...options?.rateLimit, limiter: rateLimiter }
        : { enabled: false },
    }),
  );

  // Alias for Google OAuth callback when GOOGLE_REDIRECT_URI is set to ${APP_ORIGIN}/auth/google/callback
  app.get("/auth/google/callback", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`/api/auth/oauth/google/callback${url.search}`, 302);
  });

  // Pre-MNX-054 hook URL: installs and old docs still curl it.
  app.get("/integrations/mymem-hook.mjs", (c) => c.redirect("/integrations/memonix-hook.mjs", 301));

  // ── Serve Built Web UI in Production ────────────────────────────────────
  const webDistDir = resolve(process.cwd(), "apps/web/dist");
  if (existsSync(webDistDir)) {
    app.get("*", (c) => {
      // An unknown API path is a 404, not the web app (e.g. a hosted-cloud route on a self-hosted server).
      if (c.req.path.startsWith("/api/")) return c.json({ error: "Not found" }, 404);
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const safePath = resolve(webDistDir, reqPath.replace(/^\/+/, ""));
      const isInsideDist = safePath === webDistDir || safePath.startsWith(`${webDistDir}/`);
      const fileExists = isInsideDist && existsSync(safePath) && statSync(safePath).isFile();
      if (!fileExists && STATIC_ASSET_EXTS.has(extname(reqPath).toLowerCase())) {
        return c.text("Not Found", 404);
      }
      const target = fileExists ? safePath : join(webDistDir, "index.html");
      const content = readFileSync(target);
      const mime = MIME_TYPES[extname(target)] ?? "application/octet-stream";
      const rangeHeader = c.req.header("Range");
      if (rangeHeader && rangeHeader.startsWith("bytes=")) {
        const total = content.byteLength;
        const [rawStart, rawEnd] = rangeHeader.slice(6).split("-");
        const start = rawStart ? Number.parseInt(rawStart, 10) : 0;
        const end = rawEnd ? Math.min(Number.parseInt(rawEnd, 10), total - 1) : total - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
          const slice = content.subarray(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              "Content-Type": mime,
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Accept-Ranges": "bytes",
              "Content-Length": String(slice.byteLength),
            },
          });
        }
      }
      return new Response(content, {
        headers: {
          "Content-Type": mime,
          "Accept-Ranges": "bytes",
          "Content-Length": String(content.byteLength),
        },
      });
    });
  }

  return app;
}
