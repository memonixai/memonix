/**
 * Error monitoring (MNX-037). Sentry runs only when SENTRY_DSN is set; without it every
 * function here is a no-op, so self-hosters and tests send nothing anywhere.
 *
 * Privacy: Memonix stores users' private memories, sessions and tokens, so events carry
 * no request bodies, cookies, auth headers, query strings or user identity beyond an
 * opaque id, and every string left in an event goes through redactSecrets().
 */
import * as Sentry from "@sentry/node";
import { redactSecrets } from "./redactor.js";

export interface MonitoringConfig {
  dsn: string;
  environment: string;
  release: string;
}

export function readMonitoringConfig(env: NodeJS.ProcessEnv = process.env): MonitoringConfig {
  return {
    dsn: env.SENTRY_DSN?.trim() || "",
    environment: env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV?.trim() || "development",
    release: env.SENTRY_RELEASE?.trim() || env.GIT_SHA?.trim() || "",
  };
}

/** The browser SDK's settings: the public DSN is meant to be shipped to clients. */
export function readWebMonitoringConfig(env: NodeJS.ProcessEnv = process.env): MonitoringConfig {
  const server = readMonitoringConfig(env);
  return { ...server, dsn: env.SENTRY_WEB_DSN?.trim() || server.dsn };
}

let enabled = false;

export function isMonitoringEnabled(): boolean {
  return enabled;
}

const SENSITIVE_HEADER = /^(authorization|cookie|set-cookie|x-[a-z0-9-]*-token|x-api-key|x-(?:mymem|memonix)-[a-z-]+|paddle-signature|x-support-webhook-secret)$/i;

function scrubString(value: string): string {
  return redactSecrets(value).text;
}

function scrubDeep(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[Truncated]";
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = /password|secret|token|api[_-]?key|authorization|cookie/i.test(k) ? "[Filtered]" : scrubDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Strips anything that could hold user content or credentials from an event. Exported for tests. */
export function scrubEvent<T extends Sentry.ErrorEvent>(event: T): T {
  if (event.request) {
    const req = event.request;
    delete req.data;
    delete req.cookies;
    delete req.query_string;
    if (req.url) req.url = req.url.split("?")[0];
    if (req.headers) {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (!SENSITIVE_HEADER.test(k)) headers[k] = scrubString(String(v));
      }
      req.headers = headers;
    }
  }
  if (event.user) event.user = event.user.id ? { id: String(event.user.id) } : undefined;
  if (event.message) event.message = scrubString(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubString(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) {
      delete frame.vars;
    }
  }
  if (event.extra) event.extra = scrubDeep(event.extra) as typeof event.extra;
  if (event.contexts) event.contexts = scrubDeep(event.contexts) as typeof event.contexts;
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((b) => ({
      ...b,
      message: b.message ? scrubString(b.message) : b.message,
      data: b.data ? (scrubDeep(b.data) as typeof b.data) : b.data,
    }));
  }
  return event;
}

export function initMonitoring(cfg: MonitoringConfig = readMonitoringConfig()): boolean {
  if (!cfg.dsn || enabled) return enabled;
  Sentry.init({
    dsn: cfg.dsn,
    environment: cfg.environment,
    release: cfg.release || undefined,
    // Collect nothing that could hold user content or credentials; beforeSend scrubs again.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ["user-agent", "content-type", "accept"] }, response: false },
      httpBodies: [],
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    // Errors only: no performance tracing or profiling on the free tier.
    tracesSampleRate: 0,
    // Default integrations include HTTP/console breadcrumbs; keep them, they are scrubbed.
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => {
      // Outgoing HTTP breadcrumbs can carry provider URLs with keys in the query string.
      if (crumb.data && typeof crumb.data.url === "string") crumb.data.url = crumb.data.url.split("?")[0];
      return crumb;
    },
  });
  enabled = true;
  return true;
}

export interface ErrorContext {
  route?: string;
  method?: string;
  userId?: string | null;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export function captureError(err: unknown, ctx: ErrorContext = {}): string | undefined {
  if (!enabled) return undefined;
  return Sentry.withScope((scope) => {
    if (ctx.route) scope.setTag("route", ctx.route);
    if (ctx.method) scope.setTag("method", ctx.method);
    if (ctx.userId) scope.setUser({ id: ctx.userId });
    for (const [k, v] of Object.entries(ctx.tags ?? {})) scope.setTag(k, v);
    if (ctx.extra) scope.setExtras(ctx.extra);
    return Sentry.captureException(err);
  });
}

export function captureMessage(message: string, level: Sentry.SeverityLevel = "info"): string | undefined {
  if (!enabled) return undefined;
  return Sentry.captureMessage(message, level);
}

export async function flushMonitoring(timeoutMs = 2000): Promise<boolean> {
  if (!enabled) return true;
  return Sentry.flush(timeoutMs);
}
