<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Who may do what

A reader (the review agent's Cloudflare service token) sees every page and must never change anything.

- **Call `getOwner()` by default.** It refuses a reader. Server Actions get it through `run()`, uploads through `ownerRoute()`.
- **`getViewer()` and `runReadOnly()` let a reader in.** Use them only where nothing is written and nothing returned is a secret or a usable token.
- **A new route under `/api`** is closed to a reader until it is listed in `src/server/auth/reader.ts`.
- **`/api/overview` has a login of its own,** `OVERVIEW_TOKEN`, which opens nothing else. Its answer goes to another program, so add nothing private to it: no descriptions, comments, attachments or email addresses. The one session in it is the claude.ai address an agent gave with its claim, which is a link and not a login: show it only for the claim it belongs to, as `claimsOf()` does. `waitingFor` is the one free text in it besides titles and questions.
- **The overview is read every 30 seconds.** Keep its number of queries the same however many tickets there are; `tests/integration/overview.test.ts` counts them.
- **A new read-only action** also goes in `OPEN_TO_A_READER` in `tests/e2e/review-agent.spec.ts`, which calls every action in the build as a reader.

## The owner's tickets: ready or later

- **`manualWhere()` in `src/server/domain/queries.ts` is the one rule** for what the owner can do now. The Manual page, its badge, `search_items` and `/api/overview` use it. Don't write a second one.
- **Postgres works out the owner's day** (`src/server/domain/owner-day.ts`) from its own clock and `OWNER_TIME_ZONE`, so daylight saving needs no code here. Tests set that clock with `tests/support/fake-clock.ts`.
- **On an agent's ticket `waitingFor` only informs.** `canBePickedUp()` doesn't look at it. It is cleared when a ticket goes live or changes hands between the owner and the agents. `readyOn` is for the owner's tickets only.

## Live updates

A page and its event stream each carry a change marker (`src/server/realtime/change-marker.ts`): the owner's day and how far the database was. If they differ when the stream opens, the page may have missed a change and refreshes once.

- **Await `getViewer()` before a page reads anything.** It takes the page's marker, which has to come before every read.
- **Write through `mutation()` and emit an event.** The marker only covers the moment before the stream opens. After that the page hears of events alone.
- **A day that starts sends no event.** `LiveUpdates` has one timer, to the owner's next midnight. It is the only one for this.
- **`affectsPage()` also decides about pages that aren't open.** Next.js keeps the pages you leave and shows them again on Back and Forward. `src/lib/kept-pages.ts` refreshes one only if a change since then affects it, so a page that shows something new must be told there.

## Changing an MCP tool's answer

A connected agent checks every answer against the output schemas it loaded when it connected. If one doesn't match, it gets an error although the tool did its work, until someone types `/mcp reconnect tracker` (TT-97).

- **Safe: adding a field,** at any level. The schemas that agents get allow unknown fields.
- **Not safe: removing or renaming a field, making one nullable or optional, changing its type, or adding a value to an enum.** Add a new field instead, and keep sending the old one as it was for a while, until the agents that were connected have reconnected.
- **Declare each field in `src/server/mcp/views.ts`.** `structuredOutput()` still refuses one that isn't: it throws in tests, and in production strips and logs it.

## Starting agents

Start on a ticket asks another service, the starter, for an agent (`src/server/agent-starts/`; README's "7. Starting agents" has its interface).

- **One unfinished start per ticket,** enforced by a unique index. It keeps its start ID after a failure or a lost answer, because the starter makes one agent per ID. Only a claim finishes it, or a second failure of the same ID.
- **Time never ends a start.** `queued` can last for hours. Only the starter's answers and claims change one.
- **A page never waits for the starter.** It shows what is saved. An open ticket has `/api/agent-starts` ask for news.
- **A 503 to a start can hold a sign-in code.** Only `notice`, the answer to that click, may have its text: never save it, log it or put it in an event. Don't log any of the starter's answers, nor a JSON error's message, which quotes them.
- **`canBePickedUp()`** decides for find_work and for the button.
- **Test with the stub** in `tests/support/starter-stub.ts`, never with a real starter.

## Stopping

On SIGTERM Next.js waits for every open request, and the pod is killed after 30 s. A route that holds a request open until something happens (a stream, a long poll) must end on `stoppingSignal()` from `src/server/stopping.ts` and send `connection: close`. A request that is doing work ignores the signal and finishes. `listenForStop()` there closes the connections Node would leave open.

Before SIGTERM, the `preStop` hook in `deploy/k8s` sends SIGUSR2 and waits 10 s. The app goes on answering, but ends each connection with its answer, so a proxy isn't using one when SIGTERM closes it. Without the signal a deploy can lose an agent's call (TT-80).

## Comments

Comments are rare. Write one only for what the code can't show: a value or protocol repeated in another file, language or repository, a limit or quirk of something outside, or a trap that the next change would fall into. Don't say what the code does, and don't tell its history or name its ticket: that goes in the commit message or a doc.

Keep comments that a tool reads, such as `eslint-disable`, `@ts-expect-error`, drizzle's `--> statement-breakpoint` and the version behind a pinned action.

In code you're already changing, delete comments that break this rule and correct those that are out of date. Don't clean up the rest of the repository.

## CI rules

Agents write the pull requests and they merge on green checks, so CI treats every PR as untrusted. `tests/unit/workflows.test.ts` checks the first three rules.

- **Permissions:** each workflow sets `permissions: {}`, and each job declares only what it needs. A job that can run for a PR never gets a `write` permission, with one exception below. The jobs that have one run only on `main`: `publish` and `promote` in `ci.yml`, `tests` and `release` in `release.yml`, and `publish-dev-image` in `dev-image.yml`. The test lists the exact `if:` lines that count as that.
- **The exception is `id-token: write`,** only in `verify` and `e2e`, in `release.yml`'s `tests`, which has to grant what they ask for, and in `deleted-branches.yml`'s job, which runs no code of ours. It is the login to Déjà vu: it proves which repository and job is asking, and can't write anything on GitHub. A PR from a fork doesn't get it. That only `pnpm run ci` sees it in those two jobs, and there only the tests' own commands, guards against mistakes, not against a hostile PR, whose code decides what runs in that job.
- **Pinned actions:** `uses:` takes a full commit SHA with its tag in a comment (`owner/repo@<sha> # v1.2.3`). Dependabot updates them weekly.
- **`pull_request_target`:** only `workflow-guard.yml` uses it, and it must never check out or run a PR's code.
- **CI changes need a review:** a PR that touches `.github/` or `.gitleaks*` fails `workflows-reviewed` until its reviewer adds the `workflows-reviewed` label. Don't add it to your own PR. The label stays on when you push again, so if you change those files after the review, take it off and ask for another.
- **Secrets:** the gitleaks check scans every commit on every branch, and `gitleaks:allow` comments don't count. If it finds a real secret, removing it in a later commit isn't enough: tell the owner so it can be revoked.

## Releases

`release.yml` releases `main` four times a day after every check passed again on that commit; README's "Releases" describes it. A merge only gets a `sha-<commit>` tag.

- **A new migration says whether going back needs a restore,** in a line of its own. The release notes show it, and `tests/unit/release.test.ts` checks it:

  ```sql
  -- Previous version: still runs
  -- Previous version: breaks, because it reads the dropped column
  ```

- **A new setting goes in `.env.example`.** The release notes find it there.
- **A release leaves no check out:** it runs all of `ci.yml`, started by `schedule` or `workflow_dispatch`. A job there that needs another permission needs it in `release.yml`'s `tests` job too, or releases don't start.
- **Never start one to try a change:** a run by hand is a real release.
- **A run by hand is a planned window or urgent.** tracker-dev starts each window with `-f planned-window=true`, because GitHub's schedule is late; the schedule is the fallback. `-f reason='…'` is only for what can't wait. `scripts/release-pick` refuses neither and both.
- **One release per window,** except urgent ones. The pick reads when the newest release was made from its tag's name, so keep that format. Its window times and the cron line change together: `tests/unit/release.test.ts` compares them.

## Checks

`pnpm run ci` runs everything the `verify` and `e2e` jobs run, with the same settings: it installs the packages, starts docker-compose's Postgres and S3 if it isn't given others, and stops at the first failure. `pnpm run ci verify` and `pnpm run ci e2e` run one job's part. Commit, run it, then push.

Playwright uses half the processors, so it is slower in a workspace than in CI. It keeps CI's time limits and its one retry.

## Déjà vu: tests that passed on a commit don't run again

[Déjà vu](https://github.com/NWylynko/deja-vu) remembers which unit, integration and browser tests passed on exactly the same code. `pnpm run ci` asks it, in a workspace and on a pull request, and leaves those out. Its suites are in `dejavu.json`.

- **Commit first, then `pnpm run ci`, then push.** With files that aren't committed, every test runs and nothing is saved.
- **An agent needs `DEJAVU_TOKEN`** in the environment of `pnpm run ci`. It is in Infisical; TT-68 has the command. Never print it. Without it, or when the service doesn't answer, every test runs.
- **On GitHub only a `pull_request` run may leave tests out.** main, releases, schedules and runs by hand pass `--no-skip`, get no login and never stop at a recorded failure. `tests/unit/ci-dejavu.test.ts` checks that.
- **A recorded failure stops `pnpm run ci` at once,** before it installs anything. Fix the code and commit. Only if the code isn't to blame, run it again on purpose: "Re-run jobs" on GitHub, or `pnpm exec scripts/dejavu run --suite unit --rerun -- vitest run --project unit` in a workspace.
- **A pull request tests its branch's own commit,** not the merge with main. The two are first tested together on main.
- **Each test has to pass without the ones before it in its file,** because those can be left out. Set up what a test needs in the test itself or in `beforeAll` or `beforeEach`.
- **If every browser test passed on a commit, `e2e` installs and builds nothing.** If one has to run, it builds the app first.
- **Only `pnpm run ci` saves browser results.** Git ignores the build, so Déjà vu can't see that it is of older code. `pnpm test:e2e` tests whatever build is there and saves nothing.
- **A browser test that passes only on its retry isn't saved,** neither as passed nor as failed. The job is green, but on the same commit that test runs again, with the build. If both tries fail, that is a recorded failure. A test that ran out of time isn't saved at all.
- **A skipped test isn't saved either,** so one `test.skip` makes `e2e` build the app every time.
- **`scripts/dejavu` is a copy** of the one in Déjà vu's repository. Don't edit it here.
- **Known gap (DEJA-25):** a pull request's login can save results for another branch's code too.

These always run. Lint, types, formatting, the build, the image's build and the secret scan aren't tests. The others are exceptions:

| Always runs                                    | Why                                                                                          |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `manifests` in `ci.yml`                        | It only renders the manifests, with a program that isn't in the dev image, and takes seconds |
| `dev-image/smoke-test` in `dev-image.yml`      | It tests a newly built image, and Déjà vu doesn't compare images                             |
| `scripts/release-image-check` in `release.yml` | It tests the image that is about to be released. A release leaves no check out               |

## The dev image

`dev-image/` is ADM's coding image with the Node, pnpm and browser the checks need. Agents work in it, and `verify` and `e2e` run in it, so a commit passes or fails the same way for both. To try a change to it, commit, then:

```sh
docker build -t task-tracker-dev dev-image
dev-image/smoke-test task-tracker-dev   # every check, as a new workspace would run it
```

`dev-image.yml` does the same on a pull request that changes it. After the merge it publishes the image that passed as `ghcr.io/nwylynko/task-tracker-dev`, tagged `latest` and `sha-<commit>`. The image is public: never build it with a secret.

- **Agents and CI use the published image, by digest,** also on a pull request that changes the image. `.dev-image`, one line, names it for agents: ADM starts them from the one on `main`.
- **Moving to a new build means changing `.dev-image` and `ci.yml` together.** After `main` has published a new image, put its tag and digest, which `publish-dev-image` prints, in all five places in a pull request of its own: `.dev-image`, and in `ci.yml` the container's `image:` and `DEV_IMAGE:` of both `verify` and `e2e`. `tests/unit/workflows.test.ts` fails if one differs.
- **`DEV_IMAGE` says which image is running.** ADM sets it in a workspace, `ci.yml` in its jobs. Where it isn't the digest in `.dev-image`, `scripts/dejavu` says so, runs every test and saves nothing. That includes the workspace that moves the image, because it still runs the old one.
- **Don't install a tool in `ci.yml`.** Add it to the image first, then use it.
- **Versions:** `tests/unit/versions.test.ts` compares every version that is written in more than one place: Node, pnpm, Playwright, Postgres and versitygw.
- **Updating Playwright takes two pull requests:** first add its version to `PLAYWRIGHT_VERSIONS`, then, once `main` has published that image, change the lockfile. Remove the old version later.
- **Rebuild it when the cluster moves to another ADM release,** because workspaces on it otherwise get the old agent runtime and Claude Code. That is the `FROM` line.
