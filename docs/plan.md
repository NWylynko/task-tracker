# task-tracker: plan

A personal issue tracker for one owner and their autonomous coding agents.
The browser UI is for the owner. The MCP server at `/mcp` is for agents, and
it's just as important as the UI. Agents triage, claim, move, comment on and
track the branches and PRs of tickets themselves. There is no GitHub
integration: agents own ticket state.

Examples here use the project key `APP`.

---

## 1. Data model

Postgres, Drizzle ORM, Drizzle Kit migrations in `drizzle/`. IDs are UUIDv7
(time-ordered). Every table has `created_at`, and mutable tables have
`updated_at`.

| Table                    | Purpose and key columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`               | `key` (unique, `^[A-Z][A-Z0-9]{1,9}$`), `name`, `description` (md), `repos` (text[]: the repos agents work in for this project), `website` (nullable, https), `next_number`, `ordering` (`priority` or `rank`), `archived_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `items`                  | `project_id`, `number` (unique per project; `APP-42` = key + number, never reused), `title`, `description` (md), `type` (`bug`, `feature`, `improvement`), `priority` (`urgent`, `high`, `medium`, `low`, `none`), `status` (pipeline stage, below), `parent_id` (self-reference), `owner` (the owner's to do by hand, so agents skip it), **hold** (`hold_kind` `parked` or `canceled`, `hold_reason`, `held_at`, `held_by`), **claim** (`claimed_by` agent name, `claimed_at`, `claim_connection_id`, `claim_session_url`, `claim_session_claimed_at`), `status_changed_at`, `revision` (increments on every change, for optimistic concurrency), `search` (generated `tsvector`) |
| `labels`                 | `name` (unique), `color`. Labels are global, not per project: one owner, shared vocabulary (`ui`, `infra`, ...)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `item_labels`            | `item_id`, `label_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `item_relations`         | `from_item_id`, `to_item_id`, `kind`: `blocks` (from blocks to), `related` (symmetric, stored once), `duplicate` (from duplicates to). No self-relations; can cross projects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `questions`              | `item_id`, `body` (md), `options` (text[], ready-made answers), `recommended` (1-based), `asked_by`, `answer` (md, null = open), `answered_by`, `answered_at`, `withdrawn_reason`, `withdrawn_by`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `work_records`           | One row per branch: `item_id` (its first ticket), `repo` (`owner/name`), `branch`, `pr_number`, `pr_url`, `pr_title` (PR fields null until a PR exists), `state` (`open`, `merged`, `closed`), `stacked_on_id` (another work record, possibly on another ticket; null = targets the default branch). Unique `(repo, branch)` and `(repo, pr_number)`, the repo in any case                                                                                                                                                                                                                                                                                                          |
| `work_record_more_items` | `work_record_id`, `item_id`: the further tickets of a branch that finishes several. The view `work_record_items` lists every (branch, ticket) pair, the first ticket included; read through it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `comments`               | `item_id`, `kind` (`discussion` or `progress`), `body` (md), `work_record_id` (progress updates point at the branch or PR), author, `edited_at`, `deleted_at`, `search` (tsvector)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `activity`               | Append-only history: `item_id`, `actor`, `kind` (`created`, `field_changed`, `moved`, `held`, `hold_lifted`, `claimed`, `released`, `question_*`, `relation_*`, `work_*`, ...), `data` (jsonb with from and to values), written in the same transaction as the change                                                                                                                                                                                                                                                                                                                                                                                                               |
| `agent_connections`      | One per approved OAuth grant: `name` (set when the owner approves it, e.g. `bot-3`), `client_name`, `approved_at`, `last_used_at`, `revoked_at`. better-auth owns its own OAuth tables beside it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

**Actors.** Every change records who made it: either `owner` (email from the
Cloudflare Access token) or `agent` (the agent's name plus the connection it
came through). Activity shows it as `bot-3 / claude-fixer`.

**Triage** rewrites the same item instead of creating a new one. The original
report stays in the activity history, and a raw issue can be split into
sub-items.

---

## 2. Pipeline rules

Stages, in order: `backlog` → `triaged` → `todo` → `in_progress` → `in_pr` →
`in_review` → `live`.

The rules live in one pure module (`src/server/domain/pipeline.ts`), which
unit tests cover exhaustively. The service layer enforces them in
transactions, so the web UI and MCP can't drift apart.

1. **Question gate.** An item with an unanswered question can't move from
   `backlog` or `triaged` to `todo` or any later stage. Questions can be asked
   at any stage. A question on a ticket already past Todo blocks nothing: it
   shows on the ticket and in the list's open-question badge and filter.
   Answers are the owner's (see 4.3).
2. **Holds freeze the stage.** Park and Cancel are holds with a required
   reason, not stages. A held item keeps its `status`, drops out of the stage
   views and `find_work`, and can't be moved or claimed until the hold is
   lifted. Putting a hold on releases any claim. Lifting a Park returns the
   item to where it was, because its stage never changed. Lifting a Cancel
   works the same way: the item stays at its current stage. If things have
   changed, an agent or the owner moves it back by hand; nothing is
   automatic. Cancel takes an optional `duplicateOf`, which also records the
   duplicate relation.
3. **One claim per ticket.** A claim is atomic: a conditional `UPDATE ...
WHERE claimed_by IS NULL`. An agent can't move or re-claim a ticket that
   another agent has claimed, though it can still comment. The owner can
   always act on a ticket and release a claim. When an agent moves an
   unclaimed ticket to `in_progress`, the move claims it for that agent.
   Moving a ticket to `live` releases the claim.
4. **Claims don't expire on their own.** After `CLAIM_STALE_HOURS` (default 4)
   with no activity from the claiming agent, the UI and `get_item` flag the
   claim as stale. The owner releases it with one click.
5. **Moves can skip stages and go backwards** (for example, `in_review` →
   `in_progress` when changes are requested). Each move is recorded with an
   optional note.
6. **Rule violations are explained.** Every refusal is a `DomainError` with a
   code, a reason and the next step, for example: "APP-42 has 2 unanswered
   questions (Q1, Q2). It can't move to Todo until the owner answers them.
   Work on something else or withdraw a question that no longer applies." The
   UI shows the error as a toast and MCP returns it as `isError`.

---

## 3. Architecture

```
Browser ── Cloudflare Access ─┐
                              ├─► Next.js 16.5 (App Router, standalone, 1 replica)
Agents (MCP) ── /mcp (bypass) ┘     ├─ proxy.ts          verifies the CF Access JWT, except on public paths
                                    ├─ Server Components  reads   ─┐
                                    ├─ Server Actions     writes  ─┼─► src/server/domain  (single service layer,
                                    ├─ /mcp route         MCP     ─┘     zod-validated, transactional, emits events)
                                    ├─ /api/auth/*        OAuth AS (better-auth)        │
                                    ├─ /api/events        SSE  ◄── LISTEN ◄── Postgres NOTIFY ◄┘
                                    └─ /skill.md, /healthz, /readyz
```

- **One domain layer** (`src/server/domain/*`) takes `(actor, input)`,
  validates input with zod, runs one transaction, writes activity, and sends
  `pg_notify`. Server Actions and MCP tools are thin adapters over it, which
  is what gives the MCP server parity with the UI.
- **Reads** happen in Server Components that stream behind `<Suspense>`
  (Cache Components is on). Item data isn't cached with `use cache`: it
  changes constantly and has to be fresh.
- **Real-time.** Each mutation sends `pg_notify('tracker', {projectId,
itemKey, kind})` inside its transaction, so the event fires only on commit.
  Each Node process holds one `LISTEN` connection (postgres.js) and fans
  events out to SSE clients at `/api/events`, with a heartbeat every 25 s to
  stay under Cloudflare's idle timeout. A client hook refreshes the page
  (`router.refresh()`, throttled) when an event touches what's on screen.
  This works across replicas, because the events go through Postgres.
- **Stopping.** On SIGTERM Next.js waits for every open request, so a request
  that only waits for something to happen (`/api/events`, `/connect/wait`)
  ends on `stoppingSignal()` (`src/server/stopping.ts`), and its page asks
  another replica. Requests that are doing work finish.
  `/mcp` holds no streams: the server says its lists don't change.
  Connections that never carried a request are closed, and every answer from
  then on ends its connection, because a proxy would keep both open.
  Before that, the `preStop` hook in `deploy/k8s` sends SIGUSR2 and waits 10 s:
  answers already end their connections, so a proxy has moved to another
  replica by the time SIGTERM closes what is left. A request sent on a
  connection as it closes is lost, and proxies don't send a `POST` again.
  For the same reason the image keeps an idle connection for 100 s
  (`KEEP_ALIVE_TIMEOUT`), longer than `cloudflared`'s 90 s, so the proxy closes it.
- **Search.** Postgres full-text search: a weighted `tsvector` (key and title
  weighted A, description B, comments and questions C), GIN indexes and
  `websearch_to_tsquery` (quotes, `-exclude`, `OR`), plus `pg_trgm` for
  fuzzy and prefix title matches in the command palette. An exact key such as
  `APP-42` jumps straight to that item.
- **Markdown.** `react-markdown` with `remark-gfm`, Shiki for code blocks and
  `mdast-util-find-and-replace` to turn ticket keys into links, all rendered
  on the server. Raw HTML is never rendered. Editing uses a textarea with
  Write and Preview tabs.
- **Logging.** `pino`, as structured JSON. Tokens and request bodies are never
  logged.

### Libraries

| Need                       | Library                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| UI                         | shadcn/ui (Tailwind v4), `lucide-react`, `next-themes` (dark mode), `sonner` (toasts), `cmdk` (via shadcn Command) |
| URL state for filters      | `nuqs`                                                                                                             |
| DB                         | `drizzle-orm`, `drizzle-kit`, `postgres` (postgres.js, which supports LISTEN)                                      |
| Validation                 | `zod` v4 (shared by actions, MCP schemas and env)                                                                  |
| MCP                        | `@modelcontextprotocol/server` v2 (`createMcpHandler` web-standard handler, `requireBearerAuth`, Skills extension) |
| OAuth authorization server | `better-auth` + `@better-auth/oauth-provider`                                                                      |
| Cloudflare Access JWT      | `jose` (remote JWKS)                                                                                               |
| Markdown                   | `react-markdown`, `remark-gfm`, `@shikijs/rehype`, `mdast-util-find-and-replace`                                   |
| Tests                      | `vitest`, `@testcontainers/postgresql`, `@playwright/test`, `@modelcontextprotocol/client`                         |

---

## 4. Auth

### 4.1 Web app (Cloudflare Access)

- `proxy.ts` verifies `Cf-Access-Jwt-Assertion` (falling back to the
  `CF_Authorization` cookie) with `jose` against
  `https://$CF_ACCESS_TEAM_DOMAIN/cdn-cgi/access/certs`, and checks `iss`,
  `aud` (= `CF_ACCESS_AUD`) and expiry. It fails closed with 403. The
  verified email becomes the owner actor.
- One service token, named by `CF_ACCESS_REVIEW_AGENT_CLIENT_ID`, becomes a
  reader instead (TT-53). `getOwner()` refuses a reader and is the default;
  `getViewer()` lets one in, for pages and reads. The proxy also stops a
  reader's writes and any `/api` route not opened to it (`auth/reader.ts`).
- Server Actions and route handlers verify again through the data access
  layer, so the proxy isn't the only gate (the Next.js docs recommend this).
- Public paths (Cloudflare Access must **bypass** these; the README shows the
  policy): `/mcp`, `/.well-known/oauth-*`, `/api/auth/*`, `/connect`,
  `/skill.md`, `/healthz`, `/readyz`.
- `/api/overview` takes only `OVERVIEW_TOKEN` (TT-87). Its caller is inside the
  cluster, so the proxy lets it through without an Access JWT, but Cloudflare
  doesn't bypass it.
- Local dev: `AUTH_DEV_BYPASS=true` acts as `DEV_OWNER_EMAIL`. The app
  refuses to start with it when `NODE_ENV=production`. E2E tests use the real
  verification path with a locally signed JWT and a test JWKS URL.

### 4.2 Agents: OAuth 2.1 with PIN approval (following agentic-dev-machines)

I followed `packages/external-mcp` and `src/external_mcp.rs` in
agentic-dev-machines. The user experience and security properties stay the
same, but the protocol runs on a maintained library instead of being
hand-rolled:

1. The MCP client calls `/mcp` and gets 401 with
   `WWW-Authenticate: Bearer resource_metadata=...`. It reads the RFC 9728 and
   RFC 8414 metadata and registers itself dynamically (public client, no
   secret).
2. Redirect URIs are limited to Claude's hosted callback and loopback
   addresses on any port (RFC 8252), the same as ADM. More can be allowed
   with `MCP_EXTRA_REDIRECT_URIS`.
3. `/api/auth/oauth2/authorize` requires PKCE S256 and a `resource` equal to
   `$PUBLIC_URL/mcp`. It hands off to the public **`/connect`** page, which
   shows an 8-character code such as `KQ7M-3XHP` (from ADM's alphabet with no
   look-alike characters), names the client and its redirect host, and
   long-polls for up to 50 s at a time. The code expires after 10 minutes.
4. The owner opens **Settings → Agents** (behind Cloudflare Access), types
   the code, names the connection (e.g. `bot-3`) and approves or denies it.
   As in ADM, typing the code ties the approval to the request the owner
   started. There is deliberately no one-click approval from a list.
5. `/connect` continues the flow. The authorization code is single-use and
   valid for 60 s, and replaying it revokes the grant. Access tokens are
   opaque, last 1 h and are bound to the `/mcp` resource. Refresh tokens
   rotate, and reusing a spent one revokes the grant. Only hashes are stored.
6. Settings → Agents lists the connections (name, client, approved, last
   used). Revoking one makes its next MCP call return 401.
7. Rate limits per client IP (`cf-connecting-ip`) match ADM's: register
   10/min, authorize 30/min, token 60/min.

**How it fits better-auth.** better-auth's OAuth provider handles the
protocol: metadata, dynamic registration, PKCE, codes, tokens, rotation and
revocation. There is a single owner user. The PIN approval is better-auth's
login step: once a code is approved, `/connect` asks the provider for the
authorization code through a short-lived session that exists only on the
server and expires with the code (the provider redeems a code only while
its session lives), so every new connection needs a fresh PIN. Tokens carry
the connection as their `referenceId` and are stored as SHA-256 hashes.
`/mcp` checks tokens with the MCP SDK's `requireBearerAuth`, with
`expectedResource` set.

### 4.3 Who may answer questions

`answer_question` exists over MCP, because the owner may relay answers through
Claude on their phone. Its description and SKILL.md say to use it only to
pass on the owner's own words from the current conversation, and activity
records that an agent relayed the answer. Agents can **withdraw** their own
questions (for example, if they found the answer in the code) with a required
reason. That is visible in the ticket's history.

---

## 5. MCP server design

`src/app/mcp/route.ts` uses `createMcpHandler` from SDK v2. It's stateless
(a fresh server per request) and serves both 2026-07-28 and 2025-era clients
through the legacy fallback. Host and Origin headers are validated.

**Naming.** Tool names are snake_case; their fields are camelCase, the
same as the domain layer's inputs, so a tool's input is the domain schema
plus `agent`.

**Identity.** The connection comes from the token. Each agent passes its own
name as `agent` on every write tool. The name is required for claiming and
defaults to the connection name elsewhere.

**Server instructions** (sent on initialize, about 15 lines) cover the
pipeline, the question gate, holds, claim before starting, recording
branches and PRs, posting progress updates often, and `get_guide` for the
full guide.

**Response design.** Each tool returns short markdown text plus typed
`structuredContent` (with an `outputSchema`). Every item payload includes its
`url`, and `allowedMoves`, which lists each stage with either `ok` or the
reason it's blocked, so an agent never has to guess the rules. Errors are
actionable `isError` results.

### Tools (around 23, grouped by how an agent works)

| Tool                           | What it does                                                                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Orient**                     |                                                                                                                                                                                                                                                      |
| `get_guide`                    | Returns the full SKILL.md, for clients that don't read resources                                                                                                                                                                                     |
| `list_projects`                | Projects with keys, repos, website, and counts per stage                                                                                                                                                                                             |
| `find_work`                    | Tickets ready to pick up: `todo`, unclaimed, not held, no open questions, not blocked by an unfinished `blocks` relation. Sorted by priority, then age, or by rank for a ranked project. Filter by project                                           |
| `my_work`                      | Everything claimed by `agent`, with its work records and latest progress. Used to resume after losing context                                                                                                                                        |
| `search_items`                 | Full-text query plus filters (project, status, type, priority, label, claimedBy, owner, held, hasOpenQuestions, parent, updatedSince) with cursor pagination                                                                                         |
| `get_item`                     | The full ticket: fields, description, parent, sub-items, relations, questions, work records with their stacks, claim (stale flag), hold, latest progress, recent discussion, `allowedMoves`                                                          |
| `get_history`                  | Paged activity, comments and older progress updates                                                                                                                                                                                                  |
| **Triage**                     |                                                                                                                                                                                                                                                      |
| `create_item`                  | Raw issue or ticket. Defaults to `backlog`. Can set a parent, labels and relations                                                                                                                                                                   |
| `triage_item`                  | One atomic step: rewrite the title and description, set type, priority and labels, add questions, create sub-items and move to `triaged`. It moves straight to `todo` if `ready: true` and there are no open questions                               |
| `update_item`                  | Edit fields, labels and parent. Optional `ifRevision` guards against overwriting a concurrent change                                                                                                                                                 |
| `link_items` / `unlink_items`  | `blocks`, `related`, `duplicate`                                                                                                                                                                                                                     |
| **Questions**                  |                                                                                                                                                                                                                                                      |
| `ask_questions`                | One or more questions for the owner, each optionally with answer options                                                                                                                                                                             |
| `withdraw_question`            | Withdraw your own question, with a reason                                                                                                                                                                                                            |
| `answer_question`              | Relay the owner's answer (see 4.3)                                                                                                                                                                                                                   |
| **Work**                       |                                                                                                                                                                                                                                                      |
| `claim_item`                   | Claim with your `agent` name. `start: true` also moves to `in_progress`. `sessionUrl` links the claim to the agent's Claude session. Returns the full ticket                                                                                         |
| `release_item`                 | Give up a claim, with a note. Releasing another agent's claim takes `force` and a reason, and SKILL.md says only when the owner asks                                                                                                                 |
| `move_item`                    | Change stage, with gates and an optional note                                                                                                                                                                                                        |
| `rank_item`                    | Put a ticket right above or below another one, in a project ordered by rank. History records it                                                                                                                                                      |
| `hold_item` / `lift_hold`      | Park or cancel with a reason (`duplicateOf` optional), or lift the hold                                                                                                                                                                              |
| `record_work`                  | Create or update a branch or PR by `(repo, branch)`: PR number, URL, title, state, `stackedOn` (`repo#pr` or a branch, possibly on another ticket). The same branch can go on several tickets; it stays one record, so a change shows on all of them |
| `remove_work`                  | Take a branch off a ticket it was put on by mistake. Refused for its only ticket                                                                                                                                                                     |
| `get_stack`                    | The whole stack around a branch or PR, across tickets, each branch once with all its tickets: what it's based on, and what's stacked on it and needs a rebase when it merges                                                                         |
| `post_progress`                | A short progress update, attached to a branch or PR                                                                                                                                                                                                  |
| `add_comment`                  | A discussion comment (separate from progress updates)                                                                                                                                                                                                |
| **Admin** (parity with the UI) |                                                                                                                                                                                                                                                      |
| `manage_project`               | Create or update a project (key, name, description, repos, website, ordering)                                                                                                                                                                        |
| `manage_labels`                | Create, rename, recolor or delete labels                                                                                                                                                                                                             |

**Resources:** `tracker://guide` (SKILL.md), `tracker://items/{key}` (a
ticket as markdown, which can be @-mentioned in Claude Code) and
`tracker://projects`. SKILL.md is also published through the SDK's **Skills
extension**, for clients that support it.

**Prompts** (these show up as slash commands in Claude Code): `work-ticket
{key}` and `triage-backlog {project}`.

---

## 6. SKILL.md

`skill/SKILL.md` (with `name`, `description` and `version` in its frontmatter)
is versioned in the repo and served three ways: at `/skill.md`, as the
`tracker://guide` resource and through the Skills extension. A test fails if
its version doesn't match `SKILL_VERSION` in code, or if a rule in the server
instructions is missing from it, so the guide changes with the app.

Outline:

1. What the tracker is, and that agents own ticket state
2. The pipeline, with what each stage means and **who moves it when**:
   - triage: backlog → triaged/todo
   - claim and start: todo → in_progress
   - PR opened: in_pr
   - ready for the owner: in_review
   - merged and deployed: live
3. Writing a good ticket: title, problem, acceptance criteria, scope, and
   splitting work into sub-items
4. Open questions: when to ask (only what blocks correct work), how to phrase
   them (one decision each, with options and a recommendation) and how to
   withdraw one
5. Claiming: claim before you start, one claim per ticket, never steal a
   claim, release when you stop, and resume with `my_work`
6. Work records: record the branch as soon as it exists and the PR as soon
   as it opens, keep the state current, and set `stackedOn`. A branch that
   finishes several tickets goes on each of them
7. Stacked PRs: across tickets, what to do when a base merges, and
   `get_stack`
8. Progress updates versus discussion: post progress when you start, when
   the plan is settled, on each push or CI result, when the PR opens, after
   addressing review, and at least every 30 minutes of active work. Keep
   each to 1–3 lines.
9. Holds: when to suggest a Park or Cancel (agents may Park their own claimed
   ticket when blocked outside the tracker), and duplicates
10. Errors, and what each refusal means
11. A worked example of a full ticket lifecycle

---

## 7. Web UI (shadcn/ui, desktop and phone)

- **Shell:** a sidebar (shadcn `Sidebar`, which becomes a sheet on phones)
  with projects, Parked, Canceled and Settings. A Cmd+K command palette opens tickets, searches, creates items
  and switches projects.
- **Project view** (`/projects/APP`): a list grouped by stage, with groups
  that collapse. `live` shows the last 14 days, with a "show all" link. Each
  row shows the key, type and priority icons, title, labels, a claim badge
  (agent name with a live dot while it's active), an open-questions badge,
  PR state chips and the last update time. Filters (type, priority, label,
  claimed or unclaimed, has open questions) and full-text search live in the
  URL through nuqs. Held items are hidden. This list is the main view. In a
  project ordered by rank, rows show their number in the stage instead of a
  priority, and dragging one onto another (or its menu) reorders them.
- **Item page** (`/APP-42`, short enough to paste anywhere):
  - Open questions are pinned at the top, with answer boxes.
  - The description is markdown with inline editing.
  - A properties panel shows stage (gate errors appear inline), type,
    priority, labels, parent, claim (with Release) and hold controls.
  - Below that come sub-items with progress, relations and work records
    drawn as a stack (`feat/x #12 open ← stacked on #11 merged (APP-40)`).
    A branch that is on more tickets links the others ("Also on APP-41").
  - The latest progress update is shown as a card, with older ones
    collapsed.
  - A timeline mixes comments and activity, with a comment box at the end.
- **Parked** and **Canceled** views, each showing the reason and a lift
  action.
- **Settings:** Agents (approve a PIN, connections, revoke), Projects and
  Labels.
- Real-time on every page, and dark mode.

---

## 8. Quality, CI and delivery

- **TypeScript:** `strict` plus `noUncheckedIndexedAccess`,
  `noImplicitOverride` and `noFallthroughCasesInSwitch`.
- **Linting:** ESLint (flat config) with `eslint-config-next` and
  `typescript-eslint` strict type-checked rules, plus Prettier.
- **Unit tests** (Vitest): pipeline rules, Cloudflare Access verification
  (against a locally generated JWKS), PIN, redirect URI and markdown helpers,
  and env validation.
- **Integration tests** (Vitest + Testcontainers Postgres, or
  `TEST_DATABASE_URL` in CI): the domain service against real Postgres. That
  covers claims racing each other, gates, holds, stacks, search, NOTIFY, and
  MCP tools called through an in-process `@modelcontextprotocol/client`.
- **End-to-end tests** (Playwright against `next build && next start`):
  1. Create a project and a raw issue, triage it with a question, see the
     move to Todo refused, answer the question on the ticket, then move it.
  2. Run the full agent journey: an MCP client does the OAuth PIN flow
     (approved in the UI by Playwright), claims a ticket, records a stacked
     PR and posts progress, and **the open item page updates live**.
  3. Park and unpark a ticket, and check it returns to the same stage.
  4. Search.
  5. Smoke-test the phone layout.
- **GitHub Actions:**
  - A `verify` job runs lint, typecheck, unit and integration tests (Postgres
    service container), the build, and Playwright.
  - A `gitleaks` job scans the full history and fails the build on any
    finding.
  - An `image` job builds a `linux/amd64` image with buildx and the GHA
    cache, and pushes it to `ghcr.io/nwylynko/task-tracker` by digest. A
    `sha-…` tag is added only after every check passes, so a failing commit
    never gets a pullable tag. `latest` moves only with a release (README,
    "Releases"). Pull requests build the image
    but don't push it.
- **Dockerfile:** multi-stage on `node:24-slim`, pnpm through corepack,
  `output: 'standalone'`, a non-root user, `tini` as PID 1, and a migration
  entrypoint (`node migrate.mjs`, using the drizzle-orm migrator).
- **Kubernetes** (`deploy/k8s/`, kustomize base):
  - A Deployment with 1 replica (rolling update with `maxSurge: 1`), an init
    container that runs migrations, liveness and readiness probes, resource
    limits, a read-only root filesystem and `runAsNonRoot`.
  - A Service, and an optional Ingress example. A Cloudflare Tunnel can
    point straight at the Service.
  - `envFrom` a ConfigMap `task-tracker-config` and a Secret `task-tracker`.
    Both are referenced by name only, so no values live in the repo.
- **Public repo hygiene:** `.env.example` documents every variable, and env
  is validated with zod at startup. No real hostnames appear except
  `tracker.wylynko.dev`, and examples use `example.com`. gitleaks runs in CI,
  with an optional pre-commit hook.

### Configuration (`.env.example`)

| Variable                                 | Notes                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                           | Secret                                                                                        |
| `PUBLIC_URL`                             | e.g. `https://tracker.example.com`. Used for the OAuth issuer, the MCP resource URL and links |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Cloudflare Access team domain and application audience tag                                    |
| `CF_ACCESS_REVIEW_AGENT_CLIENT_ID`       | Optional: the client ID of the one service token let in, read-only                            |
| `OVERVIEW_TOKEN`                         | Optional secret: the login for `GET /api/overview`, and only that                             |
| `BETTER_AUTH_SECRET`                     | Secret, used to sign OAuth state                                                              |
| `OWNER_NAME`                             | Display name                                                                                  |
| `OWNER_TIME_ZONE`                        | Default `America/Toronto`. When a day starts for the owner                                    |
| `CLAIM_STALE_HOURS`                      | Default 4                                                                                     |
| `MCP_EXTRA_REDIRECT_URIS`                | Optional                                                                                      |
| `AUTH_DEV_BYPASS`, `DEV_OWNER_EMAIL`     | Local development only                                                                        |
| `LOG_LEVEL`                              |                                                                                               |

---

## 9. Milestones

Each milestone ends green in CI with a deployable image.

| #   | Milestone                   | Delivers                                                                                                                                                                                                                                                                      |
| --- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0  | **Foundation**              | Tooling, strict TS, ESLint and Prettier, shadcn init, Vitest and Playwright skeletons, docker-compose Postgres, env validation, Drizzle setup, `/healthz` and `/readyz`, Dockerfile, k8s manifests, the CI pipeline with gitleaks and image publishing, and a skeleton README |
| M1  | **Web auth**                | Cloudflare Access verification in `proxy.ts` and the data access layer, public path allowlist, dev bypass, tests                                                                                                                                                              |
| M2  | **Domain core**             | The full schema and migrations, plus the service layer for projects, items, labels, relations, questions, the pipeline, holds, claims, work records, comments and progress, activity and search, all with integration tests                                                   |
| M3  | **Web app**                 | Shell, project view with filters and search, item page, create and triage, Parked and Canceled views, command palette, mobile layout, plus e2e flows 1, 3, 4 and 5                                                                                                            |
| M4  | **Real-time**               | NOTIFY, SSE and live refresh, presence dots, and an e2e test of live updates                                                                                                                                                                                                  |
| M5  | **Agent OAuth**             | better-auth AS, `/connect` PIN page, Settings → Agents approval, connections and revoke, rate limits. `/mcp` returns 401 until M6                                                                                                                                             |
| M6  | **MCP server and SKILL.md** | All tools, resources, prompts and the Skills extension, server instructions, `/skill.md`, MCP integration tests, and the e2e agent journey (flow 2)                                                                                                                           |
| M7  | **Ship**                    | README with screenshots, deploy guide, Cloudflare Access bypass guide, guide to connecting an agent (Claude Code `claude mcp add --transport http ...`, claude.ai connector), CSP and accessibility pass                                                                      |

---

## 10. Not in v1

A Linear importer (an agent
can import by hand over MCP), notifications (email or push), attachments and
image uploads, cycles,
estimates, due dates, multiple users, GitHub webhooks, and MCP resource
subscriptions. The data model leaves room for each of them.

## 11. Decisions (2026-12-14)

- The per-project list grouped by stage is the main view; open questions show
  as a badge and a filter. Since 2026-12-22 there is also an Inbox (TT-9):
  every open question and every ticket in In Review, across projects. Manual
  tasks stay on the Manual page unless they have an open question.
- A question asked after Todo blocks nothing. Only entering Todo is gated.
- Lifting a Park or Cancel keeps the current stage. Moving it back is a
  manual decision.
- No Linear importer.
- Work goes straight to `main`, one commit per milestone, keeping it green.
- The Content Security Policy has no nonces. Cache Components prerenders
  static shells, which can't carry a per-request nonce, so inline scripts are
  allowed; everything else is limited to the app's own origin (images to any
  https origin). Cross-Origin-Opener-Policy is left off `/connect` and
  `/api/auth/*`, where Claude's sign-in popup must keep its opener.
