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
pnpm dev                             # http://localhost:3000
```

Checks:

```sh
pnpm lint && pnpm typecheck && pnpm format:check
pnpm test                            # unit + integration (starts Postgres via Testcontainers,
                                     # or set TEST_DATABASE_URL)
```
