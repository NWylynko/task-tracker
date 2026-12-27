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
- **One inbox.** Every open question and every ticket waiting for your review,
  across projects, with the answer boxes right there.
- **Claims, branches and stacks.** An agent claims a ticket before starting,
  records its branch and PR (including PRs stacked on other tickets' PRs) and
  posts short progress updates, so you can see who is doing what and where
  it got to.
- **Ready to deploy.** Merged tickets that aren't live yet are listed at the
  top of their project, with one button to mark them live after a deploy.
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
Settings → Agents lists the connections, with when each was last used and the
agent names seen on it (each links to what that agent did), and revokes them; a
revoked agent's next call fails.

**What agents get:**

- Server instructions on connect, covering the pipeline and the rules.
- 34 tools: `find_work`, `claim_item`, `record_work`, `post_progress`,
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

### Releases

A merge to `main` doesn't release anything. Four times a day (05:15, 11:15,
17:15 and 23:15 UTC) [release.yml](.github/workflows/release.yml) takes the
newest commit on `main`, runs every check on it, builds its image and starts
it. If everything passes, that image is tagged `latest` and
`release-<date>-<time>`, and a
[GitHub release](https://github.com/NWylynko/task-tracker/releases) of the
same name lists:

- the full commit and the image's digest, and the release it follows,
- its tickets and commits,
- its migrations, and whether the version before each one still runs on the
  changed database: if it doesn't, going back needs a restored backup,
- new or changed settings and files in `deploy/k8s`.

If nothing changed since the last release, or a check fails, nothing is
released.

**Each of these times begins a release window,** which lasts until the next one.
GitHub's schedule often starts hours late, so the window is also started by
hand, at its time:

```sh
gh workflow run release.yml --ref main -f planned-window=true
```

A window has at most one release. Once there is one, urgent ones included,
another start in that window releases nothing, also if something was merged in
between. That waits for the next window.

**To deploy one,** pin the release's commit (each `?ref=` below) and its digest
together, and back the database up first if it has a migration. Nothing here
deploys by itself. For what changed since the version you run, if that isn't the
release before:

```sh
scripts/release-notes "$(curl -s https://tracker.example.com/healthz | grep -oP '"version":"\K\w+')" origin/main
```

**An urgent fix** doesn't wait for the next window: run the Release workflow on
`main` by hand, with the reason instead. It runs the same checks first, and the
release's notes say that it was urgent, and why.

```sh
gh workflow run release.yml --ref main -f reason='Agents get an error when they sign in'
```

Every commit on `main` that passed its checks also has an image tagged
`sha-<commit>`. It is another build of the same code than the release's, so its
digest differs.

### 1. Database

Create a database with a UTF-8 locale, and a user that owns it:

```sql
create user tracker password '…';
create database tracker owner tracker template template0 encoding 'UTF8' locale 'C.utf8';
```

Any UTF-8 locale works, such as `en_US.utf8`. `C` and `POSIX`, the default of
some Postgres installs, don't: their `lc_ctype` knows only ASCII letters, so
search misses words next to characters such as `—` and `“`. A database's
locale can't be changed later, so the first migration stops if it is wrong. An
install that already runs on such a database only gets a warning in the
migration's log; to fix it, restore a dump into a new database.

Migrations run from the image before each release (in Kubernetes, as an init
container), so there is nothing else to set up. Back the database up as you
would any Postgres.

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
a Service. Its `preStop` hook keeps requests from failing while a pod stops. It
sends the app a signal that older versions don't know and stop at, so take the
manifests and the image from the same commit. Use it from your own overlay:

```yaml
# kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: tracker
resources:
  - https://github.com/NWylynko/task-tracker//deploy/k8s?ref=<commit>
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
stream their responses, so turn proxy buffering off. A proxy that keeps idle
connections for longer than 100 s needs a higher `KEEP_ALIVE_TIMEOUT` (in ms):
if the app closes one just as the proxy sends a request on it, that is lost.

**Other hosts:** run the image with the same variables, and run
`node migrate.mjs` in it once before each new version starts:

```sh
docker run --rm --env-file tracker.env ghcr.io/nwylynko/task-tracker:latest node migrate.mjs
docker run -d -p 3000:3000 --env-file tracker.env ghcr.io/nwylynko/task-tracker:latest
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

**A read-only visitor (optional).** An agent that reviews the web app can open
its pages with a Cloudflare service token. It sees everything you see, as
`review-agent`, and the server refuses every change it tries to make.

1. In Zero Trust → Access controls → Service credentials, create a service
   token, and add a policy to the **task-tracker** application with the action
   **Service Auth** that includes only that token.
2. Set `CF_ACCESS_REVIEW_AGENT_CLIENT_ID` to the token's Client ID, which ends
   in `.access`, and restart the app. The Client ID isn't a secret, so it can sit
   in the ConfigMap. The Client Secret goes only to the agent; the tracker never
   needs it.

The agent sends both as the `CF-Access-Client-Id` and `CF-Access-Client-Secret`
headers. Without this setting the tracker refuses every service token, and with
it every other one, even if an Access policy lets them through.

The tracker verifies the Access token itself on every other request, except for
[the overview](#6-the-overview-optional), and refuses anything without one, so
a bypass that is too broad can't open up the app; one that is too narrow only
stops agents connecting.

The tracker's Content Security Policy blocks scripts from other origins, so
leave Rocket Loader and Web Analytics off for this hostname.

### 5. Attachments (optional)

Images and videos on tickets are stored in an S3-compatible bucket and served
by the app itself, after it checks who is asking; the bucket is never public.
Attachments stay **off** until all four of `S3_ENDPOINT`, `S3_BUCKET`,
`S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are set. Setting only some of
them is a configuration error: `/readyz` fails, so the new pod never becomes
ready, and its log names the missing ones.

Any S3 API works. To keep everything in the cluster,
[deploy/k8s/storage](deploy/k8s/storage) runs
[versitygw](https://github.com/versity/versitygw) (an S3 gateway over a plain
directory, the same server CI tests against) on a PersistentVolumeClaim:
one non-root replica with a read-only root filesystem, a ClusterIP Service on
port 7070 with no Ingress or Tunnel route, a NetworkPolicy that lets only the
tracker in, and a Job that creates the bucket and an account for the app. That
account can read, write and delete objects in the one bucket and nothing else;
the gateway's root keys are only for the gateway and the Job. It is separate
from the base, so nothing changes until you add it to your overlay.

1. Create two pairs of keys: the gateway's root keys, and the app's own. The
   Job gives the app's account whatever keys are in the app's Secret:

   ```sh
   kubectl -n tracker create secret generic task-tracker-storage \
     --from-literal=ROOT_ACCESS_KEY_ID="$(openssl rand -hex 16)" \
     --from-literal=ROOT_SECRET_ACCESS_KEY="$(openssl rand -hex 32)"

   ACCESS_KEY="$(openssl rand -hex 16)"
   SECRET_KEY="$(openssl rand -hex 32)"
   kubectl -n tracker patch secret task-tracker --type merge -p \
     "{\"stringData\":{\"S3_ACCESS_KEY_ID\":\"$ACCESS_KEY\",\"S3_SECRET_ACCESS_KEY\":\"$SECRET_KEY\"}}"

   unset ACCESS_KEY SECRET_KEY
   ```

2. Add the rest to the ConfigMap (the bucket Job reads `S3_BUCKET` from it
   too). Use your namespace in the endpoint:

   ```sh
   kubectl -n tracker patch configmap task-tracker-config --type merge -p '{"data":{
     "S3_ENDPOINT":"http://task-tracker-storage.tracker.svc.cluster.local:7070",
     "S3_BUCKET":"tracker-attachments",
     "S3_FORCE_PATH_STYLE":"true"}}'
   ```

   Optional: `S3_REGION` (default `us-east-1`), and the largest upload in
   megabytes, `ATTACHMENT_MAX_IMAGE_MB` (default 10) and
   `ATTACHMENT_MAX_VIDEO_MB` (default 100). See [.env.example](.env.example).
   The web app uploads in chunks of 4 MB, whatever the file size, so anything
   in front of the app must accept request bodies of at least 4 MB. Cloudflare
   does; an nginx Ingress defaults to 1 MB, so give it
   `nginx.ingress.kubernetes.io/proxy-body-size: "8m"`.

3. Add the storage to your overlay, next to the base. The volume uses the
   default StorageClass and asks for 20Gi; patch it if you want otherwise.
   Its filesystem must support extended attributes (ext4 and xfs do).

   ```yaml
   # kustomization.yaml
   apiVersion: kustomize.config.k8s.io/v1beta1
   kind: Kustomization
   namespace: tracker
   resources:
     - https://github.com/NWylynko/task-tracker//deploy/k8s?ref=<commit>
     - https://github.com/NWylynko/task-tracker//deploy/k8s/storage?ref=<commit>
   images:
     - name: ghcr.io/nwylynko/task-tracker
       digest: sha256:…
   patches:
     - target:
         kind: PersistentVolumeClaim
         name: task-tracker-storage
       patch: |
         - op: replace
           path: /spec/resources/requests/storage
           value: 50Gi
         - op: add
           path: /spec/storageClassName
           value: your-storage-class
   ```

   ```sh
   kubectl apply -k .
   kubectl -n tracker rollout restart deployment/task-tracker   # picks up the new config
   ```

**Check it works:**

```sh
kubectl -n tracker rollout status deployment/task-tracker-storage
kubectl -n tracker logs job/task-tracker-storage-bucket --all-containers   # ends "the app's account can use objects in …"
kubectl -n tracker rollout status deployment/task-tracker   # finishes only if the S3 settings are complete
```

Then attach a small image to a ticket and look for it on the volume:

```sh
kubectl -n tracker exec deployment/task-tracker-storage -- ls -R /data/tracker-attachments
```

The bucket Job deletes itself an hour after it finishes; a later
`kubectl apply -k` runs it again, which is harmless. If you change
`S3_BUCKET` within that hour, delete the Job first
(`kubectl -n tracker delete job task-tracker-storage-bucket`).

**Rotate the app's keys** by changing the secret key, running the Job again
and restarting the app. Attachments fail from when the Job sets the new
secret until the new pod is up, usually under a minute:

```sh
SECRET_KEY="$(openssl rand -hex 32)"
kubectl -n tracker patch secret task-tracker --type merge -p \
  "{\"stringData\":{\"S3_SECRET_ACCESS_KEY\":\"$SECRET_KEY\"}}"
unset SECRET_KEY

kubectl -n tracker delete job task-tracker-storage-bucket --ignore-not-found
kubectl apply -k .
kubectl -n tracker wait --for=condition=complete --timeout=5m job/task-tracker-storage-bucket
kubectl -n tracker rollout restart deployment/task-tracker
```

If you change `S3_ACCESS_KEY_ID` too, the Job makes a new account and the old
one loses its access to the bucket.

**Switching from the root keys:** installs set up before the app had its own
account gave it the gateway's root keys. They keep working after you update:
the Job sees the root keys in the app's Secret and changes nothing. To switch:

1. Update the storage in your overlay (`kubectl apply -k .`; if it refuses to
   change the Job, delete the Job as above and apply again) and wait for
   `kubectl -n tracker rollout status deployment/task-tracker-storage`.
2. Give the app its own keys, with the `ACCESS_KEY` and `SECRET_KEY` commands
   from step 1 above. Leave `task-tracker-storage` as it is.
3. Delete the Job, apply, wait and restart the app, with the last four commands
   under "Rotate the app's keys". The running app keeps using the root keys
   until it restarts, so attachments work throughout.
4. The app has held the root secret, so replace that as well, once the app has
   restarted (`kubectl -n tracker rollout status deployment/task-tracker`). Keep
   the root access key ID:

   ```sh
   ROOT_SECRET="$(openssl rand -hex 32)"
   kubectl -n tracker patch secret task-tracker-storage --type merge -p \
     "{\"stringData\":{\"ROOT_SECRET_ACCESS_KEY\":\"$ROOT_SECRET\"}}"
   unset ROOT_SECRET
   kubectl -n tracker rollout restart deployment/task-tracker-storage
   ```

**Back up** the bucket together with the database: attachment details live
in Postgres and the files in the bucket, and each is useless without the
other. If your storage supports CSI VolumeSnapshots, snapshot the
`task-tracker-storage` PVC (it also holds the app's storage keys, in `.iam`, so
keep snapshots private). Otherwise copy the objects out over the S3 API
with [rclone](https://rclone.org):

```sh
kubectl -n tracker port-forward service/task-tracker-storage 7070:7070 &

export RCLONE_CONFIG_TRACKER_TYPE=s3 RCLONE_CONFIG_TRACKER_PROVIDER=Other
export RCLONE_CONFIG_TRACKER_ENDPOINT=http://localhost:7070
export RCLONE_CONFIG_TRACKER_ACCESS_KEY_ID="$(kubectl -n tracker get secret task-tracker-storage -o jsonpath='{.data.ROOT_ACCESS_KEY_ID}' | base64 -d)"
export RCLONE_CONFIG_TRACKER_SECRET_ACCESS_KEY="$(kubectl -n tracker get secret task-tracker-storage -o jsonpath='{.data.ROOT_SECRET_ACCESS_KEY}' | base64 -d)"

rclone sync tracker:tracker-attachments ./tracker-attachments-backup
```

**Moving to Cloudflare R2 later:** create an R2 bucket and an R2 API token
with Object Read & Write on it, then copy the objects across with rclone
(with the port-forward and `tracker:` remote above, plus an `r2:` remote set
up the same way with `PROVIDER=Cloudflare` and
`ENDPOINT=https://<account id>.r2.cloudflarestorage.com`):

```sh
rclone copy tracker:tracker-attachments r2:<r2 bucket>
```

Point the app at R2 (`S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com`,
`S3_REGION=auto`, `S3_BUCKET=<r2 bucket>`, and the token's keys in the Secret),
restart it, and run the same `rclone copy` once more to pick up anything
uploaded in between. Once attachments open from R2, remove
`deploy/k8s/storage` from your overlay and delete what it created
(`kubectl apply -k` doesn't remove anything by itself):

```sh
kubectl -n tracker delete deployment,service,networkpolicy,pvc -l app.kubernetes.io/component=storage
kubectl -n tracker delete secret task-tracker-storage
```

Deleting the PVC deletes the files, so keep a backup until you're sure.

### 6. The overview (optional)

Another program in your cluster, such as a dashboard, can read the state of all
projects as JSON: tickets per stage, open questions, what only you can do, what is
being worked on, by which agent and on which branches, and what went live. Set
`OVERVIEW_TOKEN` to a new secret (`openssl rand -hex 32`) in the `task-tracker`
Secret, restart the app, and call the Service inside the cluster:

```sh
curl -H "Authorization: Bearer $OVERVIEW_TOKEN" http://tracker.internal/api/overview
```

The fields are in [overview.ts](src/server/domain/overview.ts). The token opens
this one route and nothing else, and no other login opens the route. It answers
for any host name and over plain HTTP. Without the setting it answers 404. Keep `/api/overview` out of the Cloudflare Access bypass, so
that from the internet it stays behind Access.

### 7. Starting agents (optional)

A ticket that an agent could pick up now can have a **Start** button: one click
starts a coding agent on it. The tracker doesn't run agents. It asks a service of
yours, the starter, whose address you set in `AGENT_STARTER_URL`. Without the
setting there is no button.

The tracker sends only the ticket's key and a start ID. The starter decides the
rest (which repository, which prompt), and the agent it starts claims the ticket
over MCP like any other. It has to answer three requests with JSON:

| Request                                                   | Answer                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /projects`                                           | `200 { "projects": ["APP"] }`: the projects whose tickets get the button                                           |
| `POST /start` with `{ "ticket": "APP-42", "startId": … }` | `202 { "agent": "app-42" }`, within 20 seconds. The same start ID again must never make a second agent             |
| `GET /starts/<startId>?ticket=APP-42`                     | `200 { "agent", "state", "error"? }`, where the state is `starting`, `queued` (no room yet), `running` or `failed` |

It refuses with `{ "error": "<a sentence for you>" }` and 400, 403 (project not
allowed), 409 (the ticket has an agent already) or 503 (not connected to what runs
the agents). A 503 may contain a sign-in code: the tracker shows it as the answer to
that click and keeps it nowhere. The starter gets no login from the tracker, so let
only the tracker reach it.

## Security

- **You:** Cloudflare Access in front, plus the tracker's own check of the
  Access token (signature, audience, issuer and expiry) in the proxy and
  again in every server action and route handler.
- **A review agent**, if you allow one: a single Cloudflare service token that
  can read and not write. Actions and routes refuse it unless they are marked as
  reading only, and it can't upload files or approve an agent's connection. It
  can read every ticket and attachment, so give its secret only to an agent you
  would show them to.
- **The overview token**, if you set one, reads `/api/overview` and nothing else.
  It shows the titles and questions of tickets, without descriptions, comments or
  attachments.
- **Starting an agent**, if you set a starter up, is only for you: the review
  agent is refused, and there is no MCP tool for it.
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
- **Attachments:** only PNG, JPEG, GIF, WebP, MP4 and WebM, recognised from
  the file's bytes (the declared type must agree), with size limits enforced
  while the upload streams. Files are streamed by the app to the signed-in
  owner (and the review agent) only, never through presigned or public URLs, with their stored
  type, `nosniff`, `Content-Disposition: inline` and a sandboxing Content
  Security Policy, so a file opened on its own can't run script in the
  tracker's origin. A file added while creating an item belongs to no item
  until Create attaches it, once, in the same transaction; only the owner can
  upload one, agents can't read it, and one left unused is deleted by the
  first upload made more than a day later.
- **The repository** is public and holds no secrets; gitleaks scans every
  push. The S3 keys in docker-compose, CI and the tests are throwaway
  dev-only values for a local server.

## Local development

Requirements: Node 24, pnpm (via `corepack enable`), Docker.

```sh
docker compose up -d                 # Postgres 18 on :5432, S3 (versitygw) on :7070
cp .env.example .env.local           # AUTH_DEV_BYPASS=true skips Cloudflare Access
pnpm install
pnpm db:migrate
pnpm storage:init                    # optional: attachments. First uncomment the S3_* lines in
                                     # .env.local and use the dev keys from docker-compose.yml;
                                     # this creates the bucket
pnpm db:seed                         # optional: a demo project to click around in
pnpm dev                             # http://localhost:3000
```

Press <kbd>⌘K</kbd> to search, or <kbd>C</kbd> to create an item. On a ticket,
<kbd>←</kbd> and <kbd>→</kbd> step through the list you opened it from (or
the project's order, if you came by a direct link). Back then returns to the
list.

Checks. The first command runs everything CI runs; the others are its parts:

```sh
pnpm run ci                          # starts docker compose's Postgres and S3 if needed
pnpm lint && pnpm typecheck && pnpm format:check
pnpm test                            # unit + integration (starts Postgres and versitygw via
                                     # Testcontainers, or set TEST_DATABASE_URL and
                                     # TEST_S3_ENDPOINT)
pnpm exec playwright install chromium  # not in the dev image, which has it
pnpm build && pnpm test:e2e          # browser tests against the production build
                                     # (needs docker compose's Postgres and S3)
```

The end-to-end tests reset a database named `tracker_e2e` on the local
Postgres (override with `E2E_DATABASE_URL`) and replace Cloudflare Access with
a stub that signs tokens with a throwaway key. They include an agent signing
in and working a ticket over MCP, and an [axe](https://github.com/dequelabs/axe-core)
check of every screen against WCAG 2.2 AA in light and dark mode.

If Docker runs on another host, its ports aren't on `localhost`, so set both of
these before `pnpm test:e2e` or `pnpm screenshots`. For a host named `docker`:

```sh
export E2E_DATABASE_URL=postgres://tracker:tracker@docker:5432/tracker_e2e
export E2E_S3_ENDPOINT=http://docker:7070
```

`pnpm build && pnpm screenshots` regenerates the screenshots in this README
from the demo seed. `pnpm icons` makes the favicon and app icons from the mark in
`src/lib/brand.ts`.
