# memonix

Push folders of agent skills (`SKILL.md`) and docs to [Memonix](https://memonix.dev), the shared
memory and skills hub for coding agents, and pull skills back. No dependencies; Node 20+.

```sh
export MEMONIX_TOKEN=mnx_…          # Settings → API tokens
npx memonix push skills ./.agents/skills --scope project --project my-app
npx memonix push docs ./docs --project my-app --tier reference
npx memonix pull skills ./skills --project my-app
```

## Commands

| Command | What it does |
| --- | --- |
| `memonix push skills <dir>` | Every folder under `<dir>` that holds a `SKILL.md` is one skill, uploaded with all its files (scripts, references…). The name and description come from the `SKILL.md` frontmatter, else from the folder name and first paragraph. A `SKILL.md` nested inside another skill's folder stays part of that skill. Binary files are skipped. |
| `memonix push docs <dir>` | Each `.md` / `.markdown` / `.pdf` file (change with `--ext md,txt,pdf,html,docx,epub`) becomes a searchable doc. Large files are split into parts on the server. |
| `memonix pull skills <dir>` | Writes each skill to `<dir>/<slug>/SKILL.md` plus its files. Filter with `--project`, `--scope` or `--query`. |
| `memonix whoami` | Checks the token and lists your projects. |

## Options

| Option | |
| --- | --- |
| `--token`, `MEMONIX_TOKEN` | API token (`mnx_…`). |
| `--url`, `MEMONIX_URL` | Server, default `https://memonix.dev`. Use your own URL when self-hosting. |
| `--project <slug>` | Project to file into or pull from (it is created if it doesn't exist). |
| `--scope` | `private`, `project`, `team` or `workspace`. |
| `--team`, `--workspace` | Team or workspace slug, for those scopes. |
| `--tier <tier>` | Docs tier, such as `reference`, `runbook` or `spec`. |
| `--prefix <uri>` | Docs source URI prefix, default `memonix-push://<project>/`. |
| `--prune` | `push docs`: delete docs this folder pushed earlier whose file is gone. |
| `--dry-run` | Print what would change and change nothing. |
| `--no-git` | Don't ask git which files are ignored; use the built-in `.gitignore` matcher. |

## Re-running is safe

`push` is idempotent: run it as often as you like.

- **Skills** are matched by slug (from the name). If the `SKILL.md`, its files, scope and project
  are the same as on the server, nothing happens: no new version. Files you deleted locally are
  removed from the skill.
- **Docs** are matched by path: the source URI is the prefix plus the file's path from the git
  root (or the current folder outside git). A file whose bytes and tier haven't changed is skipped
  without uploading; a changed one replaces the doc at that path.

Files ignored by `.gitignore` are never pushed, nor are `.git`, `node_modules` and OS junk files.

Exit codes: `0` success, `1` some items failed (the rest still ran), `2` usage error.

## In CI (GitHub Actions)

Keep the hub in step with the repo on every push to `main`:

```yaml
name: Sync Memonix
on:
  push:
    branches: [main]
    paths: [".agents/skills/**", "docs/**"]
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npx -y memonix push skills ./.agents/skills --scope project --project my-app
        env: { MEMONIX_TOKEN: "${{ secrets.MEMONIX_TOKEN }}" }
      - run: npx -y memonix push docs ./docs --project my-app --tier reference --prune
        env: { MEMONIX_TOKEN: "${{ secrets.MEMONIX_TOKEN }}" }
```

## License

Apache-2.0
