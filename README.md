# task-tracker

A personal issue tracker for one person and their autonomous coding agents.
You use the web app; agents use the MCP server at `/mcp` to triage, claim,
move and comment on tickets and to track their branches and PRs.

> Work in progress. See [docs/plan.md](docs/plan.md) for the design.

## Local development

Requirements: Node 24, pnpm (via `corepack enable`), Docker.

```sh
docker compose up -d                 # Postgres 18 on localhost:5432
cp .env.example .env.local           # AUTH_DEV_BYPASS=true skips Cloudflare Access
pnpm install
pnpm db:migrate
pnpm db:seed                         # optional: a demo project to click around in
pnpm dev                             # http://localhost:3000
```

Press <kbd>⌘K</kbd> to search, or <kbd>C</kbd> to create an item.

Checks:

```sh
pnpm lint && pnpm typecheck && pnpm format:check
pnpm test                            # unit + integration (starts Postgres via Testcontainers,
                                     # or set TEST_DATABASE_URL)
pnpm exec playwright install chromium
pnpm build && pnpm test:e2e          # browser tests against the production build
```

The end-to-end tests reset a database named `tracker_e2e` on the local
Postgres (override with `E2E_DATABASE_URL`) and replace Cloudflare Access with
a stub that signs tokens with a throwaway key.
