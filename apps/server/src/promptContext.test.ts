// MNX-094: per-prompt context lookup (POST /api/context/lookup) and the hook's `prompt` mode.
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { promptTerms } from "./services/contextLookup.js";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/public/integrations/memonix-hook.mjs");

describe("MNX-094 prompt context lookup", () => {
  let db: DbClient;
  let server: ServerType;
  let url = "";
  const sessionId = `test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const cacheFile = join(
    tmpdir(),
    `memonix-prompt-${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}.json`,
  );

  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${url}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" },
    });

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    const app = createApp(db, { rateLimit: { enabled: false } });
    await new Promise<void>((done) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => {
        url = `http://127.0.0.1:${info.port}`;
        done();
      });
    });
    const skill = await call("/api/skills", {
      method: "POST",
      body: JSON.stringify({
        name: "rotate-kubernetes-certificates",
        description: "Rotate the Kubernetes cluster certificates before they expire.",
        content: "Run kubeadm certs renew all, then restart the control plane.",
        scope: "org",
      }),
    });
    expect(skill.status).toBeLessThan(300);
    const memory = await call("/api/memories", {
      method: "POST",
      body: JSON.stringify({
        content: "Kubernetes certificates expire after one year; renew them in March.",
        kind: "gotcha",
        scope: "org",
      }),
    });
    expect(memory.status).toBeLessThan(300);
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await db.close();
    rmSync(cacheFile, { force: true });
  });

  function hook(prompt: string, extraEnv: Record<string, string> = {}) {
    return new Promise<{ code: number; out: string; err: string; ms: number }>((done) => {
      const started = Date.now();
      const child = execFile(
        process.execPath,
        [HOOK, "prompt"],
        {
          env: {
            ...process.env,
            MEMONIX_URL: `${url}/mcp`,
            MEMONIX_API_KEY: DEV_MCP_TOKEN,
            ...extraEnv,
          },
        },
        (err, stdout, stderr) =>
          done({
            code: err ? ((err as { code?: number }).code ?? 1) : 0,
            out: stdout,
            err: stderr,
            ms: Date.now() - started,
          }),
      );
      child.stdin?.end(JSON.stringify({ session_id: sessionId, cwd: tmpdir(), prompt }));
    });
  }

  it("treats slash commands and filler as trivial", () => {
    expect(promptTerms("/clear")).toBeNull();
    expect(promptTerms("ok")).toBeNull();
    expect(promptTerms("yes please continue")).toBeNull();
    expect(promptTerms("rotate the kubernetes certificates")).toEqual(["rotate", "kubernetes", "certificates"]);
  });

  it("names the matching skill and memory, within the budget", async () => {
    const res = await call("/api/context/lookup", {
      method: "POST",
      body: JSON.stringify({ prompt: "How do I rotate the kubernetes certificates?" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.enabled).toBe(true);
    expect(body.context).toContain("rotate-kubernetes-certificates");
    expect(body.context).toContain("renew them in March");
    expect(body.items.map((i: { key: string }) => i.key)).toContain("skill:rotate-kubernetes-certificates");
    expect(body.context.length).toBeLessThanOrEqual(300 * 4 + 120);

    const tiny = await (
      await call("/api/context/lookup", {
        method: "POST",
        body: JSON.stringify({ prompt: "How do I rotate the kubernetes certificates?", max_tokens: 50 }),
      })
    ).json();
    expect(tiny.items.length).toBeLessThan(body.items.length);
  });

  it("skips trivial prompts and excluded items", async () => {
    const trivial = await (
      await call("/api/context/lookup", { method: "POST", body: JSON.stringify({ prompt: "yes continue" }) })
    ).json();
    expect(trivial).toMatchObject({ skipped: "trivial", context: "" });

    const all = await (
      await call("/api/context/lookup", {
        method: "POST",
        body: JSON.stringify({ prompt: "rotate kubernetes certificates" }),
      })
    ).json();
    const excluded = await (
      await call("/api/context/lookup", {
        method: "POST",
        body: JSON.stringify({
          prompt: "rotate kubernetes certificates",
          exclude: all.items.map((i: { key: string }) => i.key),
        }),
      })
    ).json();
    expect(excluded).toMatchObject({ skipped: "no_match", items: [] });
  });

  it("stores the on/off switch and budget per user", async () => {
    expect(await (await call("/api/settings/prompt-context")).json()).toEqual({ enabled: true, maxTokens: 300 });
    const bad = await call("/api/settings/prompt-context", { method: "PUT", body: JSON.stringify({ maxTokens: 5 }) });
    expect(bad.status).toBe(400);
    const off = await call("/api/settings/prompt-context", { method: "PUT", body: JSON.stringify({ enabled: false }) });
    expect(await off.json()).toEqual({ enabled: false, maxTokens: 300 });
    const res = await (
      await call("/api/context/lookup", {
        method: "POST",
        body: JSON.stringify({ prompt: "rotate kubernetes certificates" }),
      })
    ).json();
    expect(res).toMatchObject({ enabled: false, skipped: "disabled" });
    await call("/api/settings/prompt-context", { method: "PUT", body: JSON.stringify({ enabled: true }) });
  });

  it("hook: injects the skill as additionalContext once per session", async () => {
    const first = await hook("Please rotate the kubernetes certificates on staging");
    expect(first.code).toBe(0);
    const out = JSON.parse(first.out);
    expect(out.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(out.hookSpecificOutput.additionalContext).toContain("rotate-kubernetes-certificates");

    // Same items again in this session: nothing new to add.
    const second = await hook("kubernetes certificates rotation, step two");
    expect(second.code).toBe(0);
    expect(second.out).toBe("");

    // Trivial prompts never reach the server.
    expect((await hook("/compact")).out).toBe("");
  });

  it("hook: an unreachable server never blocks the prompt", async () => {
    const r = await hook("rotate kubernetes certificates again", {
      MEMONIX_URL: "http://127.0.0.1:9/mcp",
      MEMONIX_PROMPT_TIMEOUT_MS: "300",
    });
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
    expect(r.ms).toBeLessThan(3000);
  });

  it("answers fast (p95 under 500 ms)", async () => {
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const res = await call("/api/context/lookup", {
        method: "POST",
        body: JSON.stringify({ prompt: `rotate kubernetes certificates attempt ${i}` }),
      });
      const body = await res.json();
      times.push(body.took_ms);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.ceil(times.length * 0.95) - 1]).toBeLessThan(500);
  });
});
