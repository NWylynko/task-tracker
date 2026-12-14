# task-tracker

A personal issue tracker for one person and their autonomous coding agents.
You use the web app; agents use the MCP server at `/mcp` to triage, claim,
move and comment on tickets and to track their branches and PRs. Every page
updates live as agents work.

![The board: tickets grouped by stage, with labels, PRs and the agent working each one](docs/screenshots/board.png)

| A ticket an agent is working                                                                     | In dark mode                                                    | On a phone                                                               |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ![A ticket with its latest progress, claim and a stacked pair of PRs](docs/screenshots/item.png) | ![The same ticket in dark mode](docs/screenshots/item-dark.png) | ![Answering an agent's questions on a phone](docs/screenshots/phone.png) |

## How it works

- **A pipeline agents own.** Tickets move from `backlog` through `triaged`,
  `todo`, `in_progress`, `in_pr` and `in_review` to `live`. Agents move them
  as they work; you watch, answer questions and review.
- **Questions gate the work.** An agent that needs a decision asks you on
  the ticket. A ticket with open questions can't reach `todo`, so nothing
  starts on a guess.
- **Claims, branches and stacks.** An agent claims a ticket before starting,
  records its branch and PR (including PRs stacked on other tickets' PRs) and
  posts short progress updates, so you can see who is doing what and where
  it got to.
- **Holds.** Park a ticket that's blocked outside the tracker, or cancel it,
  without losing its stage.

The design is in [docs/plan.md](docs/plan.md). The guide agents follow is
[skill/SKILL.md](skill/SKILL.md).

## Connecting an agent

Agents sign in with OAuth, and you approve each connection with a code, so
nothing is shared ahead of time and every agent can be revoked on its own.

**Claude Code:**

```sh
claude mcp add --transport http tracker https://tracker.example.com/mcp
```

Then run `/mcp` in Claude Code and choose to authenticate. A browser opens on
the tracker's connect page and shows a code:

![The connect page showing a code to approve](docs/screenshots/connect.png)

Open **Settings → Agents** in the tracker (signed in through Cloudflare
Access), enter the code, name the connection (for example `laptop`) and
approve it. The browser returns to Claude Code and the agent is connected.

![Approving the connection in Settings](docs/screenshots/approve.png)

**Claude (web, desktop and mobile apps):** in Settings → Connectors, add a
custom connector with the URL `https://tracker.example.com/mcp`, then connect
it. The same code appears; approve it in Settings → Agents.

Each agent passes its own name (such as `fixer-2`) on every change, and the
history shows it with the connection it came through ("fixer-2 via laptop").
Settings → Agents lists the connections, with when each was last used, and
revokes them; a revoked agent's next call fails.

**What agents get:**

- Server instructions on connect, covering the pipeline and the rules.
- 26 tools: `find_work`, `claim_item`, `record_work`, `post_progress`,
  `ask_questions`, `move_item` and the rest. Each returns short markdown plus
  structured data, including the stages the ticket can move to and why the
  others are refused.
- Resources: tickets as `tracker://items/APP-42` (mention them with `@` in
  Claude Code), `tracker://projects` and `tracker://guide`.
- Prompts: `work-ticket` and `triage-backlog`, which show up in Claude Code
  as `/mcp__tracker__work-ticket` and `/mcp__tracker__triage-backlog`.
- The guide, SKILL.md, through the `get_guide` tool, the `tracker://guide`
  resource, the MCP Skills extension, and at `/skill.md`. To install it as a
  Claude Code skill:

  ```sh
  curl --create-dirs -o ~/.claude/skills/task-tracker/SKILL.md https://tracker.example.com/skill.md
  ```

## Deploying

You need:

- a container host (the manifests are for Kubernetes),
- Postgres 18 (the version development and CI run against),
- a Cloudflare zone for the hostname, with Cloudflare Access in front of it
  (Cloudflare Tunnel is the easiest way to reach the cluster).

The image is `ghcr.io/nwylynko/task-tracker`, built by CI for `linux/amd64`.
`main`, `latest` and `sha-<commit>` tags are added only after every check
passes; pin a digest in production.

### 1. Database

Create a database and a user that owns it. Migrations run from the image
before each release (in Kubernetes, as an init container), so there is
nothing else to set up. Back the database up as you would any Postgres.

### 2. Configuration

Every variable is documented in [.env.example](.env.example). In Kubernetes,
the manifests read a Secret named `task-tracker` and a ConfigMap named
`task-tracker-config`, which you create yourself:

```sh
kubectl -n tracker create secret generic task-tracker \
  --from-literal=DATABASE_URL='postgres://tracker:…@postgres:5432/tracker' \
  --from-literal=BETTER_AUTH_SECRET="$(openssl rand -base64 32)"

kubectl -n tracker create configmap task-tracker-config \
  --from-literal=PUBLIC_URL=https://tracker.example.com \
  --from-literal=CF_ACCESS_TEAM_DOMAIN=yourteam.cloudflareaccess.com \
  --from-literal=CF_ACCESS_AUD=… \
  --from-literal=OWNER_NAME=Owner
```

`PUBLIC_URL` must be the exact public origin. It is the OAuth issuer and the
address agents connect to, and `/mcp` refuses requests whose `Host` header
doesn't match it (Cloudflare Tunnel and most proxies pass it through
unchanged).

### 3. Kubernetes

[deploy/k8s](deploy/k8s) is a kustomize base: a Deployment (one replica, a
migration init container, probes, a read-only root filesystem, non-root) and
a Service. Use it from your own overlay:

```yaml
# kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: tracker
resources:
  - https://github.com/NWylynko/task-tracker//deploy/k8s?ref=main
images:
  - name: ghcr.io/nwylynko/task-tracker
    digest: sha256:…
```

```sh
kubectl apply -k .
```

Point a Cloudflare Tunnel public hostname at
`http://task-tracker.tracker.svc.cluster.local`. If you use an Ingress
instead, start from
[ingress.example.yaml](deploy/k8s/ingress.example.yaml); live updates and MCP
stream their responses, so turn proxy buffering off.

**Other hosts:** run the image with the same variables, and run
`node migrate.mjs` in it once before each new version starts:

```sh
docker run --rm --env-file tracker.env ghcr.io/nwylynko/task-tracker:main node migrate.mjs
docker run -d -p 3000:3000 --env-file tracker.env ghcr.io/nwylynko/task-tracker:main
```

`/healthz` answers when the server is up, with the commit it was built from
(`{"status":"ok","version":"<short sha>","builtAt":"<iso>"}`; `dev` outside
an image build); `/readyz` also checks the database. Settings shows the same
version, linked to the commit.

### 4. Cloudflare Access

The web app is for you alone, so Access protects the whole hostname. Agents
can't sign in to Access, so the few paths they use bypass it and are
protected by the tracker's own OAuth instead. In Zero Trust → Access
controls → Applications, create two self-hosted applications:

1. **task-tracker:** the hostname `tracker.example.com`, with an Allow
   policy for your own email. From its overview, copy the Audience (AUD) tag
   into `CF_ACCESS_AUD`; your team domain (`yourteam.cloudflareaccess.com`)
   goes in `CF_ACCESS_TEAM_DOMAIN`.
2. **task-tracker agents:** the same hostname with the paths below, and a
   policy with the action **Bypass** that includes **Everyone**. A more
   specific path takes precedence over the first application, and each path
   covers everything under it.

| Path                                      | Used for                                                       |
| ----------------------------------------- | -------------------------------------------------------------- |
| `/mcp`                                    | The MCP server (bearer tokens)                                 |
| `/.well-known/oauth-protected-resource`   | OAuth discovery                                                |
| `/.well-known/oauth-authorization-server` | OAuth discovery                                                |
| `/api/auth`                               | Client registration, authorization and tokens                  |
| `/connect`                                | The page that shows the code, on whatever device is connecting |
| `/_next/static`                           | That page's scripts and styles                                 |
| `/skill.md`                               | The agent guide                                                |
| `/healthz`, `/readyz`                     | Health checks                                                  |

The tracker verifies the Access token itself on every other request and
refuses anything without one, so a bypass that is too broad can't open up
the app; one that is too narrow only stops agents connecting.

The tracker's Content Security Policy blocks scripts from other origins, so
leave Rocket Loader and Web Analytics off for this hostname.

## Security

- **You:** Cloudflare Access in front, plus the tracker's own check of the
  Access token (signature, audience, issuer and expiry) in the proxy and
  again in every server action and route handler.
- **Agents:** OAuth 2.1 with PKCE, dynamic client registration limited to
  Claude's callback and loopback redirects, and a code you type to approve
  each connection. Access tokens last an hour and work only for `/mcp`;
  refresh tokens rotate, and replaying a used one revokes them all. Only hashes
  of tokens are stored. Registration, authorization and token requests are
  rate-limited per IP.
- **Browsers:** a Content Security Policy and the usual hardening headers.
  The policy allows inline scripts because pages are prerendered as static
  shells that can't carry a per-request nonce; React escapes content and
  markdown is rendered without raw HTML.
- **The repository** is public and holds no secrets; gitleaks scans every
  push.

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
a stub that signs tokens with a throwaway key. They include an agent signing
in and working a ticket over MCP, and an [axe](https://github.com/dequelabs/axe-core)
check of every screen against WCAG 2.2 AA in light and dark mode.

`pnpm build && pnpm screenshots` regenerates the screenshots in this README
from the demo seed.
