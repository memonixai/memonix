import { crc32, deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/schema.js";
import { DEV_MCP_TOKEN, ensureSeedData } from "./db/seed.js";
import { parseSkillFrontmatter } from "./services/skillUpload.js";

function makeZip(files: Array<{ name: string; data: Buffer | string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const body = deflateRawSync(raw);
    const crc = crc32(raw) >>> 0;
    const name = Buffer.from(f.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const SKILL_MD = `---
name: deploy-droplet
description: >
  Deploy the app to the droplet: pull main,
  rebuild containers and check health.
tags: [ops, deploy]
---

# Deploy to the droplet

Run \`bash deploy/deploy.sh\` on the droplet, then check /health.
`;

describe("MNX-092 SKILL.md frontmatter", () => {
  it("reads name, folded description and inline or dash lists", () => {
    const { frontmatter, body } = parseSkillFrontmatter(SKILL_MD);
    expect(frontmatter).toEqual({
      name: "deploy-droplet",
      description: "Deploy the app to the droplet: pull main, rebuild containers and check health.",
      tags: ["ops", "deploy"],
    });
    expect(body.startsWith("\n# Deploy")).toBe(true);

    const dash = parseSkillFrontmatter(`---\nname: "quoted: name"\ndescription: 'it''s fine' # comment\ntags:\n  - a\n  - "b"\n---\nbody`);
    expect(dash.frontmatter).toEqual({ name: "quoted: name", description: "it's fine", tags: ["a", "b"] });
    expect(parseSkillFrontmatter("# no frontmatter").frontmatter).toEqual({});
  });
});

describe("MNX-092 POST /api/skills/upload", () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory" });
    await runMigrations(db);
    await ensureSeedData(db);
    app = createApp(db, { rateLimit: { enabled: false } });
  });

  afterAll(async () => {
    await db.close();
  });

  function upload(files: Array<{ data: Buffer | string; name: string }>, fields: Record<string, string | string[]> = {}) {
    const form = new FormData();
    for (const f of files) {
      form.append("file", new Blob([typeof f.data === "string" ? f.data : new Uint8Array(f.data)]), f.name);
    }
    for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) form.append(k, x);
    return app.request("/api/skills/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` },
      body: form,
    });
  }

  async function getSkill(slug: string) {
    const res = await app.request(`/api/skills/${slug}`, { headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}` } });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      skill: { name: string; description: string; content: string; tags: string[]; version: number };
      files: Array<{ path: string; content: string; mimeType: string }>;
    };
  }

  it("uploads a single SKILL.md with an API token, using its frontmatter", async () => {
    const res = await upload([{ data: SKILL_MD, name: "SKILL.md" }], { scope: "project" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { created: boolean; source: string; skill: { slug: string; version: number } };
    expect(body).toMatchObject({ created: true, source: "markdown", skill: { slug: "deploy-droplet", version: 1 } });
    const { skill } = await getSkill("deploy-droplet");
    expect(skill.content).toBe(SKILL_MD);
    expect(skill.description).toBe("Deploy the app to the droplet: pull main, rebuild containers and check health.");
    expect(skill.tags).toEqual(["ops", "deploy"]);
  });

  it("uploads a skill folder with files, skipping binaries and OS junk; re-upload bumps the version", async () => {
    const folder = [
      { name: "release-notes/SKILL.md", data: "---\nname: release-notes\ndescription: Write release notes from git log.\n---\n\nSteps here.\n" },
      { name: "release-notes/scripts/collect.sh", data: "#!/bin/sh\ngit log --oneline\n" },
      { name: "release-notes/references/style.md", data: "# Style\nShort bullets.\n" },
      { name: "release-notes/assets/logo.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]) },
      { name: "release-notes/assets/bundle.zip", data: makeZip([{ name: "a.txt", data: "inner" }]) },
      { name: "release-notes/.DS_Store", data: "junk" },
    ];
    const asUpload = () => folder.map((f) => ({ data: f.data, name: f.name.split("/").pop()! }));
    const paths = folder.map((f) => f.name);
    const res = await upload(asUpload(), { paths });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      source: string;
      files: Array<{ path: string; mimeType: string }>;
      skipped: Array<{ path: string; reason: string }>;
    };
    expect(body.source).toBe("folder");
    expect(body.files).toEqual([
      { path: "references/style.md", mimeType: "text/markdown" },
      { path: "scripts/collect.sh", mimeType: "text/x-shellscript" },
    ]);
    expect(body.skipped).toEqual([
      { path: "assets/logo.png", reason: "binary" },
      { path: "assets/bundle.zip", reason: "binary" },
    ]);
    const got = await getSkill("release-notes");
    expect(got.files.map((f) => f.path)).toEqual(["references/style.md", "scripts/collect.sh"]);
    expect(got.files[1].content).toContain("git log --oneline");

    const again = await upload(asUpload(), { paths, changelog: "re-upload" });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { skill: { version: number } }).skill.version).toBe(2);
  });

  it("MNX-093 sync=true leaves an unchanged skill alone and drops files removed locally", async () => {
    const files = [
      { data: "---\nname: sync-me\ndescription: A skill pushed by the CLI.\n---\n\nBody.\n", name: "SKILL.md" },
      { data: "one\n", name: "a.md" },
      { data: "two\n", name: "b.md" },
    ];
    const paths = ["sync-me/SKILL.md", "sync-me/refs/a.md", "sync-me/refs/b.md"];
    const first = await upload(files, { paths, sync: "true", scope: "project" });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ created: true, unchanged: false, skill: { version: 1 } });

    const again = await upload(files, { paths, sync: "true", scope: "project" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ created: false, unchanged: true, skill: { version: 1 } });

    // Changing the scope is a change.
    const rescoped = await upload(files, { paths, sync: "true", scope: "team" });
    expect(await rescoped.json()).toMatchObject({ unchanged: false, skill: { version: 2 } });

    const fewer = await upload(files.slice(0, 2), { paths: paths.slice(0, 2), sync: "true", scope: "team" });
    expect(await fewer.json()).toMatchObject({ unchanged: false, skill: { version: 3 } });
    expect((await getSkill("sync-me")).files.map((f) => f.path)).toEqual(["refs/a.md"]);

    // Without sync, a re-upload still makes a new version.
    const plain = await upload(files.slice(0, 2), { paths: paths.slice(0, 2), scope: "team" });
    expect(await plain.json()).toMatchObject({ unchanged: false, skill: { version: 4 } });
  });

  it("accepts a folder upload with relative paths, and name/description fields override", async () => {
    const res = await upload(
      [
        { data: "# Lint fixer\n\nFix lint errors across the repo before committing.\n", name: "SKILL.md" },
        { data: "eslint --fix .\n", name: "fix.sh" },
      ],
      { paths: ["lint-fixer/SKILL.md", "lint-fixer/bin/fix.sh"], tags: "lint, ci" },
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { source: string; skill: { name: string; description: string; tags: string[] } };
    expect(body.source).toBe("folder");
    // No frontmatter: name from the folder, description from the first paragraph.
    expect(body.skill.name).toBe("lint-fixer");
    expect(body.skill.description).toBe("Fix lint errors across the repo before committing.");
    expect(body.skill.tags).toEqual(["lint", "ci"]);
    expect((await getSkill("lint-fixer")).files.map((f) => f.path)).toEqual(["bin/fix.sh"]);

    const override = await upload([{ data: SKILL_MD, name: "SKILL.md" }], { name: "Deploy Droplet Custom", description: "Custom text." });
    expect(override.status).toBe(201);
    expect(((await override.json()) as { skill: { slug: string } }).skill.slug).toBe("deploy-droplet-custom");
  });

  it("redacts secrets in uploaded SKILL.md and files", async () => {
    const res = await upload(
      [
        { data: "---\nname: secret-skill\ndescription: Has a key in it.\n---\nUse sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop here.\n", name: "SKILL.md" },
        { data: "GITHUB_TOKEN=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij\n", name: "env.txt" },
      ],
      { paths: ["SKILL.md", "env.txt"] },
    );
    expect(res.status).toBe(201);
    const got = await getSkill("secret-skill");
    expect(got.skill.content).not.toContain("sk-ant-api03-ABCDEFGHIJ");
    expect(got.files[0].content).not.toContain("ghp_ABCDEFGHIJ");
  });

  it("rejects bad uploads: not multipart, wrong type, zip archives, no SKILL.md, no name, too many files", async () => {
    const json = await app.request("/api/skills/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${DEV_MCP_TOKEN}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(415);
    expect((await upload([])).status).toBe(400);
    expect((await upload([{ data: Buffer.from("MZ\x00\x01"), name: "tool.exe" }])).status).toBe(415);
    // Zip archives are refused, by content or by name.
    const zipped = makeZip([{ name: "SKILL.md", data: "---\nname: zipped\ndescription: in a zip\n---\nbody text" }]);
    const zipRes = await upload([{ data: zipped, name: "skill.zip" }]);
    expect(zipRes.status).toBe(415);
    expect(((await zipRes.json()) as { error: string }).error).toMatch(/Zip archives aren't accepted/);
    expect((await upload([{ data: zipped, name: "SKILL.md" }])).status).toBe(415);
    expect((await upload([{ data: "# not really a zip", name: "x.zip" }])).status).toBe(415);
    // A folder without SKILL.md.
    expect((await upload([{ data: "# hi there friend", name: "README.md" }, { data: "x", name: "a.txt" }])).status).toBe(422);
    expect((await upload([{ data: Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]), name: "SKILL.md" }])).status).toBe(415);
    // No frontmatter name, file named SKILL.md, no heading → no name.
    const noName = await upload([{ data: "just some text without a heading or frontmatter", name: "SKILL.md" }]);
    expect(noName.status).toBe(422);
    expect(((await noName.json()) as { error: string }).error).toMatch(/no name/);

    const many = [
      { data: "---\nname: many\ndescription: many files\n---\nbody text", name: "SKILL.md" },
      ...Array.from({ length: 51 }, (_, k) => ({ data: `file ${k}`, name: `f${k}.md` })),
    ];
    expect((await upload(many, { paths: many.map((f) => f.name) })).status).toBe(413);
  });
});
