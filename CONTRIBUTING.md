# Contributing to Memonix

Thanks for helping. Bug reports, docs fixes and pull requests are all welcome.

## Set up

```bash
npm install
npm run dev          # API on :8787 (embedded PGlite), web UI on :5173
```

Node 20 or newer. No Docker or external services are needed for development: the server uses an
embedded PGlite database and local embeddings by default.

## Before you open a pull request

```bash
npm run typecheck && npm test && npm run build
```

- Keep pull requests small and focused, with a short description of what changed and why.
- Add or update tests in `apps/server/src/*.test.ts` for behaviour changes.
- Never commit secrets, `.env` files or real personal data. Test fixtures use `@example.com`
  addresses and the documentation IP ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24).

## Sign your commits (DCO)

Contributions to the Apache-2.0 core are accepted under the
[Developer Certificate of Origin](https://developercertificate.org/). Sign off each commit to confirm
you wrote the change or have the right to submit it:

```bash
git commit -s -m "fix: describe the change"
```

This adds a `Signed-off-by: Your Name <you@example.com>` line. Pull requests without it can't be merged.

## Enterprise (`ee`) files

The files listed in [LICENSING.md](./LICENSING.md) are under the Memonix Commercial License. Changes
to them need a contributor licence agreement in addition to the DCO; open an issue first and we'll
send it to you.

## How the code is laid out

- `apps/server`: the MCP server and REST API (Hono, Postgres/pgvector or PGlite).
- `apps/web`: the dashboard (React + Vite).
- `packages/shared`: types and plan definitions shared by both.
- `packages/cli`: the `memonix` CLI.
- `apps/server/src/edition.ts` and `apps/web/src/edition.ts`: extension points with the community
  defaults. Core code calls these instead of any hosted-service module.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the schema, scoping model and MCP tools.
