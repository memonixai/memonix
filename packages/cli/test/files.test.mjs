import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { findSkills, isIgnored, listFiles, parseGitignore, readFrontmatter, slugify } from "../lib/files.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "memonix-cli-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

test(".gitignore matcher: basename, anchored, dir-only, ** and negation", () => {
  const stack = [{ base: "", rules: parseGitignore("# c\n*.log\n/build\ncache/\ndocs/**/draft-*.md\n!keep.log\n") }];
  assert.equal(isIgnored("a/b/x.log", false, stack), true);
  assert.equal(isIgnored("a/keep.log", false, stack), false);
  assert.equal(isIgnored("build", true, stack), true);
  assert.equal(isIgnored("src/build", true, stack), false);
  assert.equal(isIgnored("x/cache", true, stack), true);
  assert.equal(isIgnored("x/cache", false, stack), false);
  assert.equal(isIgnored("docs/draft-1.md", false, stack), true);
  assert.equal(isIgnored("docs/a/b/draft-2.md", false, stack), true);
  assert.equal(isIgnored("docs/final.md", false, stack), false);
  const nested = [...stack, { base: "sub", rules: parseGitignore("secret.md\n") }];
  assert.equal(isIgnored("sub/secret.md", false, nested), true);
  assert.equal(isIgnored("other/secret.md", false, nested), false);
});

test("listFiles without git honours nested .gitignore files and skips junk", () => {
  const root = tree({
    ".gitignore": "*.tmp\nignored/\n",
    "a.md": "a",
    "b.tmp": "b",
    "ignored/c.md": "c",
    "sub/.gitignore": "private.md\n",
    "sub/private.md": "p",
    "sub/public.md": "p",
    "node_modules/x/readme.md": "x",
    ".DS_Store": "junk",
  });
  assert.deepEqual(listFiles(root, { useGit: false }), [".gitignore", "a.md", "sub/.gitignore", "sub/public.md"]);
});

test("findSkills groups files under each SKILL.md folder; nested SKILL.md stays in the outer skill", () => {
  const files = [
    "README.md",
    "deploy/SKILL.md",
    "deploy/scripts/run.sh",
    "deploy/examples/inner/SKILL.md",
    "review/skill.md",
    "review/refs/style.md",
  ];
  const skills = findSkills("/tmp/skills", files);
  assert.deepEqual(skills, [
    { dir: "deploy", name: "deploy", files: ["SKILL.md", "scripts/run.sh", "examples/inner/SKILL.md"] },
    { dir: "review", name: "review", files: ["skill.md", "refs/style.md"] },
  ]);
  // A folder that is itself a skill.
  assert.deepEqual(findSkills("/tmp/my-skill", ["SKILL.md", "a.md"]), [
    { dir: ".", name: "my-skill", files: ["SKILL.md", "a.md"] },
  ]);
});

test("frontmatter and slug match the server's rules", () => {
  assert.deepEqual(readFrontmatter('---\nname: "Deploy Droplet"\ndescription: Ship it. # note\n---\nbody'), {
    name: "Deploy Droplet",
    description: "Ship it.",
  });
  assert.deepEqual(readFrontmatter("# no frontmatter"), {});
  assert.equal(slugify("  Deploy Droplet!! v2 "), "deploy-droplet-v2");
});
