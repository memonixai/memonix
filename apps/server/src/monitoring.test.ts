import type { ErrorEvent } from "@sentry/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY, createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import {
  captureError,
  isMonitoringEnabled,
  readMonitoringConfig,
  readWebMonitoringConfig,
  scrubEvent,
} from "./lib/monitoring.js";

describe("Monitoring (MNX-037)", () => {
  let db: DbClient;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("is off without SENTRY_DSN and capture is a no-op", () => {
    expect(readMonitoringConfig({}).dsn).toBe("");
    expect(isMonitoringEnabled()).toBe(false);
    expect(captureError(new Error("x"))).toBeUndefined();
  });

  it("reads environment and release, and lets the web use its own DSN", () => {
    const env = { SENTRY_DSN: "https://a@o1.ingest.sentry.io/1", NODE_ENV: "production", GIT_SHA: "abc123" };
    expect(readMonitoringConfig(env)).toEqual({
      dsn: "https://a@o1.ingest.sentry.io/1",
      environment: "production",
      release: "abc123",
    });
    expect(readWebMonitoringConfig({ ...env, SENTRY_WEB_DSN: "https://b@o1.ingest.sentry.io/2" }).dsn).toBe(
      "https://b@o1.ingest.sentry.io/2",
    );
    expect(readWebMonitoringConfig(env).dsn).toBe(env.SENTRY_DSN);
  });

  it("scrubs bodies, cookies, auth headers, query strings, user identity and secrets", () => {
    const event = scrubEvent({
      type: undefined,
      message: "failed with key sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
      request: {
        url: "https://memonix.dev/api/memories?q=private+thought",
        query_string: "q=private+thought",
        data: '{"content":"my private memory"}',
        cookies: { mymem_session: "s" },
        headers: {
          Authorization: "Bearer mm_live_secret",
          Cookie: "mymem_session=s",
          "X-MyMem-Workspace": "ws_1",
          "X-GITHUB-TOKEN": "ghp_x",
          "User-Agent": "vitest",
        },
      },
      user: { id: "usr_1", email: "someone@example.com", ip_address: "203.0.113.4" },
      extra: { password: "hunter2", note: "ok" },
      exception: { values: [{ type: "Error", value: "boom", stacktrace: { frames: [{ vars: { content: "x" } }] } }] },
    } as ErrorEvent);

    expect(event.request?.data).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
    expect(event.request?.url).toBe("https://memonix.dev/api/memories");
    expect(event.request?.headers).toEqual({ "User-Agent": "vitest" });
    expect(event.user).toEqual({ id: "usr_1" });
    expect(event.message).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(event.extra).toEqual({ password: "[Filtered]", note: "ok" });
    expect(event.exception?.values?.[0].stacktrace?.frames?.[0].vars).toBeUndefined();
  });

  it("/health checks the database and answers 503 when it is down", async () => {
    const app = createApp(db, { rateLimit: { enabled: false } });
    const ok = await app.request("/health");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "ok", service: "memonix" });

    const broken = { ...db, query: async () => Promise.reject(new Error("connection refused")) } as DbClient;
    const down = await createApp(broken, { rateLimit: { enabled: false } }).request("/health");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ status: "error", db: "unreachable" });
  });

  it("serves the public browser config and allows Sentry ingest in the CSP", async () => {
    const app = createApp(db, { rateLimit: { enabled: false } });
    const res = await app.request("/api/monitoring/config");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sentryDsn: string | null };
    expect(body).toHaveProperty("sentryDsn");
    expect(CONTENT_SECURITY_POLICY).toContain("https://*.sentry.io");
  });
});
