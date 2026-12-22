// MNX-093: the `memonix` CLI (packages/cli) against a real HTTP server.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/cli/bin/memonix.mjs");

function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "memonix-push-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

describe("MNX-093 memonix CLI", () => {
  let db: DbClient;
  let server: ServerType;
  let url = "";
  const dirs: string[] = [];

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
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await db.close();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  function cli(...args: string[]) {
    return new Promise<{ code: number; out: string }>((done) => {
      execFile(
        process.execPath,
        [CLI, ...args, "--url", url, "--no-git"],
        { env: { ...process.env, MEMONIX_TOKEN: DEV_MCP_TOKEN, MEMONIX_URL: "" } },
        (err, stdout, stderr) => done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
      );
    });
  }

  it("pushes skill folders, then a re-run changes nothing; pull writes them back", async () => {
    const root = tree({
      ".gitignore": "*.secret\n",
      "deploy-app/SKILL.md": "---\nname: deploy-app\ndescription: Deploy the app to prod.\n---\n\nRun the deploy script.\n",
      "deploy-app/scripts/deploy.sh": "#!/bin/sh\necho deploy\n",
      "deploy-app/notes.secret": "do not push\n",
      "review-pr/SKILL.md": "---\nname: review-pr\ndescription: Review a pull request.\n---\n\nRead the diff first.\n",
    });
    dirs.push(root);

    const dry = await cli("push", "skills", root, "--scope", "project", "--dry-run");
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/would create\s+deploy-app/);
    expect(dry.out).toContain("Dry run: 2 create");

    const first = await cli("push", "skills", root, "--scope", "project");
    expect(first.code).toBe(0);
    expect(first.out).toContain("2 create");
    const versions = await db.query<{ slug: string; version: number }>(
      `SELECT slug, version FROM skills WHERE slug IN ('deploy-app', 'review-pr') ORDER BY slug`,
    );
    expect(versions.rows).toEqual([
      { slug: "deploy-app", version: 1 },
      { slug: "review-pr", version: 1 },
    ]);
    const files = await db.query<{ path: string }>(
      `SELECT f.path FROM skill_files f JOIN skills s ON s.id = f.skill_id WHERE s.slug = 'deploy-app'`,
    );
    expect(files.rows.map((r) => r.path)).toEqual(["scripts/deploy.sh"]);

    const again = await cli("push", "skills", root, "--scope", "project");
    expect(again.out).toContain("2 unchanged");
    const dryAgain = await cli("push", "skills", root, "--scope", "project", "--dry-run");
    expect(dryAgain.out).toContain("2 unchanged");
    const after = await db.query<{ version: number }>(`SELECT version FROM skills WHERE slug = 'deploy-app'`);
    expect(after.rows[0].version).toBe(1);

    writeFileSync(join(root, "review-pr/SKILL.md"), "---\nname: review-pr\ndescription: Review a pull request.\n---\n\nRead the diff, then the tests.\n");
    const changed = await cli("push", "skills", root, "--scope", "project");
    expect(changed.out).toMatch(/update\s+review-pr\s+→ review-pr v2/);
    expect(changed.out).toContain("1 unchanged");

    const out = mkdtempSync(join(tmpdir(), "memonix-pull-"));
    dirs.push(out);
    const pulled = await cli("pull", "skills", out, "--query", "deploy-app");
    expect(pulled.code).toBe(0);
    expect(readFileSync(join(out, "deploy-app/SKILL.md"), "utf8")).toContain("Run the deploy script.");
    expect(readFileSync(join(out, "deploy-app/scripts/deploy.sh"), "utf8")).toContain("echo deploy");
    const pulledAgain = await cli("pull", "skills", out, "--query", "deploy-app");
    expect(pulledAgain.out).toMatch(/unchanged\s+deploy-app\//);
  });

  it("pushes docs by path, skips unchanged files, updates changed ones and prunes removed ones", async () => {
    const root = tree({
      "guide.md": "# Guide\n\nHow the queue worker restarts after a crash.\n",
      "ops/runbook.md": "# Runbook\n\nPage the on-call engineer, then check the dashboard.\n",
      "ops/image.png": "not a doc",
    });
    dirs.push(root);
    const args = ["push", "docs", root, "--project", "cli-proj", "--tier", "reference", "--prefix", "memonix-push://cli-test/"];

    const first = await cli(...args);
    expect(first.code).toBe(0);
    expect(first.out).toContain("2 create");
    const again = await cli(...args);
    expect(again.out).toContain("2 unchanged");
    const count = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM documents WHERE starts_with(source_uri, 'memonix-push://cli-test/')`,
    );
    expect(count.rows[0].n).toBe(2);

    writeFileSync(join(root, "guide.md"), "# Guide\n\nHow the queue worker restarts, and how to drain it.\n");
    rmSync(join(root, "ops/runbook.md"));
    const dry = await cli(...args, "--prune", "--dry-run");
    expect(dry.out).toMatch(/would update\s+guide\.md/);
    expect(dry.out).toMatch(/would delete\s+ops\/runbook\.md/);
    const synced = await cli(...args, "--prune");
    expect(synced.code).toBe(0);
    expect(synced.out).toContain("1 update");
    expect(synced.out).toContain("1 delete");
    const left = await db.query<{ source_uri: string }>(
      `SELECT source_uri FROM documents WHERE starts_with(source_uri, 'memonix-push://cli-test/')`,
    );
    expect(left.rows).toHaveLength(1);
    expect(left.rows[0].source_uri).toMatch(/^memonix-push:\/\/cli-test\/.*\/guide\.md$/);
  });

  it("explains a bad token and a bad command", async () => {
    const bad = await new Promise<{ code: number; out: string }>((done) => {
      execFile(
        process.execPath,
        [CLI, "whoami", "--url", url, "--token", "mnx_wrong"],
        (err, stdout, stderr) => done({ code: (err as { code?: number } | null)?.code ?? 0, out: stdout + stderr }),
      );
    });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("check the token");
    const usage = await cli("push", "nothing", "x");
    expect(usage.code).toBe(2);
  });
});
