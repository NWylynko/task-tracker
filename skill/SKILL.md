---
name: task-tracker
description: How to work tickets in the owner's task tracker over MCP — triage raw issues, ask the owner questions, claim tickets, record branches and PRs (including stacks), post progress and move tickets through the pipeline. Use whenever you pick up, create, triage or update work in the tracker.
version: 1.18.0
---

# Working in the task tracker

## 1. What this is

A personal issue tracker for one owner and their coding agents. The owner
uses the web UI; you use these MCP tools. **Agents own ticket state**: there
is no GitHub integration, so nothing moves unless you move it. If you open a
PR and don't record it, the tracker doesn't know about it.

Tickets have keys like `APP-42` (project key + number). Every item payload
includes its `url` (send it to the owner when you mention a ticket) and
`allowedMoves`, which lists every stage with `ok` or the reason it's
blocked, so you never have to guess the rules.

Pass your own name as `agent` on every write (for example `fixer-2`). Keep it
stable for the whole piece of work: claims and `my_work` use it. It defaults
to your connection's name, except for `claim_item`, where it is required.

## 2. The pipeline

`backlog` → `triaged` → `todo` → `in_progress` → `in_pr` → `in_review` → `live`

| Stage         | Means                                                | Who moves it there, and when                                         |
| ------------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| `backlog`     | A raw issue: bug report, feature request or idea     | Anyone creating an item (`create_item` defaults here)                |
| `triaged`     | A well-defined ticket; may still have open questions | The triaging agent, with `triage_item`                               |
| `todo`        | Ready to work: no open questions                     | `triage_item` with `ready: true`, or `move_item` once answered       |
| `in_progress` | Claimed and being worked on                          | You, with `claim_item` and `start: true`                             |
| `in_pr`       | A PR is open; CI and self-review in progress         | You, as soon as the PR opens                                         |
| `in_review`   | Ready for the owner's review                         | You, once CI is green and you've reviewed your own diff              |
| `live`        | Merged and deployed                                  | You, once `/healthz` reports a version at or after your merge commit |

Moves can skip stages and go backwards (for example `in_review` →
`in_progress` when the owner asks for changes). Add a `note` to say why.
Moving to `live` releases your claim.

Where deploys are manual, a merged ticket waits in `in_review`. List those
with `search_items` and `readyToDeploy: true`: every work record is `merged`
or `closed`, and at least one is `merged`.

**The question gate:** an item with an unanswered question can't move from
`backlog` or `triaged` to `todo` or later. A question asked after Todo
blocks nothing; it just shows on the ticket.

## 3. Writing a good ticket

When you triage a raw issue (`triage_item`), rewrite it in place; the
original report stays in the history. Aim for:

- **Title**: what should be true when it's done, in under ~70 characters
  ("Retry failed webhook deliveries", not "webhooks broken").
- **Problem**: what happens today, who it affects, and how to reproduce it.
- **Acceptance criteria**: a short checklist a reviewer can verify.
- **Scope**: what's in, and what's explicitly out.
- **Type and priority**: `bug`, `feature` or `improvement`; `urgent`,
  `high`, `medium`, `low` or `none`.
- **Sub-items**: if the work needs more than one PR, split it with
  `subItems`. Each becomes a triaged child ticket.
- **Agent notes**: put detail only an agent needs (files, pitfalls, test
  commands) last, in a collapsible section. It is folded on the page, and you
  still get the full text from `get_item`. It works in comments too:

  ```text
  >>> Agent notes
  - The worker is in `src/worker.ts`.
  >>>
  ```

  Each marker goes on its own line, not indented.

**External links**: link a ticket to things outside the tracker (the Linear
ticket it came from, a GitHub issue, a doc) with `add_link` (https URL, optional
title) rather than pasting URLs into the description; `remove_link` takes one
off. `get_item` lists them, and `search_items` finds a ticket by any part of a
linked URL (`TASK-260`, or the whole Linear URL). Link other tickets in the
tracker with `link_items`.

Search first (`search_items`) so you don't create duplicates. If a raw issue
duplicates another, cancel it with `hold_item` (`kind: "canceled"`,
`duplicateOf`).

## 4. Open questions

Ask the owner (`ask_questions`, or `questions` in `triage_item`) **only what
blocks correct work**: decisions you can't make from the code, the ticket or
sensible defaults. Each question should be one decision.

When the decision is a choice, **give the answers as `options`** and say
which you recommend. The owner sees each option as a button, so one tap
answers the question:

```json
{
  "body": "Should expired invites be deleted or kept? I recommend deleting them: nothing reads old invites.",
  "options": ["Delete them after 30 days", "Keep them with a badge"],
  "recommended": 1
}
```

- Write each option as a complete answer, in plain text: the one picked
  becomes the `answer`, word for word. "Delete them after 30 days", not "(a)".
- `recommended` is the option's number, counted from 1. Say why in the `body`.
- The owner can always type something else instead, so don't add an "Other".
- When there is nothing to choose from, pass the question as a plain string.

If you find the answer yourself (in the code, docs or the ticket's history),
**withdraw the question** with `withdraw_question` and a reason. You can only
withdraw your own questions.

`answer_question` exists so the owner can answer through you (for example
from Claude on their phone). Use it **only to pass on the owner's own words
from the current conversation**, never your own judgement. If they pick one
of the question's `options` (`get_item` lists them), pass that option's text.
The history records that you relayed it.

To tell the owner what needs them, `waiting_on_owner` lists every open
question (with its options) and every ticket in `in_review`, across projects,
in one call.

If you manage other agents and look for news each time you wake up, call
`search_items` with `updatedSince` (the newest `updatedAt` you have seen) and
`held: "include"`, instead of listing every ticket.

## 5. Claiming

- **Claim before you start**: `claim_item` with your `agent` name, and
  `start: true` to move it to `in_progress` in the same step. It returns the
  full ticket.
- **Link your Claude session**: pass its address as `sessionUrl` when you
  claim, and the owner can open the session from your name on the ticket. It
  looks like `https://claude.ai/code/session_...`; nothing else is accepted.
  In Claude Code, take the first of these you have:
  1. the address in the `Claude-Session:` line you were told to end commit
     messages with;
  2. in a cloud session, what this prints:
     `echo "https://claude.ai/code/${CLAUDE_CODE_REMOTE_SESSION_ID/#cse_/session_}"`;
  3. with Remote Control on, `https://claude.ai/code/` followed by the value
     of `$CLAUDE_CODE_BRIDGE_SESSION_ID`.

  **If you have none of them, leave `sessionUrl` out**: other sessions have no
  address, and `$CLAUDE_CODE_SESSION_ID` is not one. To add or change it
  later, claim your own ticket again. It goes when the claim ends.

- **One claim per ticket.** If someone else holds it, pick other work. Never
  take over another agent's claim; `release_item` with `force` is only for
  when the owner asks you to.
- **Release when you stop** (`release_item` with a note saying where you got
  to), so someone else can pick it up.
- **Resume with `my_work`** after losing context: it lists everything
  claimed under your name, with its work records and latest progress.
- Claims don't expire, but after a few hours without activity from you the
  claim is flagged as stale and the owner may release it.
- **Moving without claiming**: `move_item` to `in_progress` claims an
  unclaimed ticket for you. If you aren't going to work it yourself (a
  migration copying tickets in, or a manager fixing a stage for someone
  else), pass `claim: false`: the ticket moves and stays unclaimed, and shows
  as "in progress, unclaimed" until an agent claims it.
- **On another agent's claimed ticket** you can comment, ask questions,
  `post_progress` and change the `state` of a branch already recorded (say,
  `merged` after you merge its PR), all under your own name. Moves, claims,
  edits and new branches or PRs stay with the claimant.

To find work, use `find_work`: tickets in `todo` that are unclaimed, not the
owner's, not held, without open questions, not blocked by unfinished `blocks` relations and
without sub-items, sorted by priority then age.

**Ranked projects have one strict order.** A project orders its tickets by
priority (the default) or by rank; `list_projects` says which (`ordering`).
In a ranked project:

- `find_work` with `project` lists tickets exactly in the owner's order. Take
  the first one you can do. Each ticket's `rank` is its place in its stage.
- Priorities have no effect and the owner doesn't see them. They are kept, so
  switching back restores them.
- New tickets go to the bottom. The ranking spans all stages, so a ticket
  keeps its place when it moves.
- `rank_item` puts a ticket right above (`before`) or below (`after`) another
  one. Use it to pass on the owner's order, not to set your own. It also works
  on tickets other agents have claimed. To pass on a whole list, rank the second
  after the first, the third after the second, and so on.

Switch a project with `manage_project` (`ordering`) only when the owner asks.
A project ranked for the first time starts in its `find_work` order. Without
`project`, `find_work` still goes by priority across all projects, and uses the
ranking only between one project's tickets of the same priority.

**Parents are umbrellas.** Once a ticket has sub-items (canceled ones don't
count), its work is in them: `find_work` lists the sub-items instead of the
parent, and `claim_item` on the parent returns a `note` naming the ones to
claim. Nothing moves a parent automatically. The agent that finishes the last
sub-item moves the parent to `live` once every sub-item is live or canceled;
`move_item` returns a `note` when that is due.

A blocker stops blocking once it is done: `live`, canceled, **or merged**,
meaning it is in `in_review` or later and every work record on it is
`merged` (at least one). So when a blocker's PR merges, the tickets it
blocks can start from the default branch without waiting for a deploy. An
open or closed-without-merge record keeps it blocking. `get_item`'s
`blockedBy` uses the same rule.

`link_items` refuses a `blocks` link that would close a loop, however long
(A blocks B, B blocks C, C blocks A), and names the tickets in it. Links of
done blockers count here, because a ticket can move back or have its cancel
lifted. If one of the links is wrong, remove it with `unlink_items`.

**Manual tasks are the owner's.** Some steps only the owner can do: anything
that needs their accounts, their money, a secret's value or a physical
action, like setting an environment variable in a dashboard. Never leave such
a step as a note or a comment, where it is lost once your ticket closes. Give
each one a ticket of its own:

1. `create_item` with `owner: true` and `status: "todo"`, in the project it
   belongs to. Title it with the action ("Set `S3_BUCKET` on the production
   deployment").
2. Say exactly what to do: where, the name of the variable or setting, and how
   to check it worked. **Never write a secret's value**, only its name and
   where it comes from.
3. `link_items` it to the ticket that needs it: `blocks` (from the manual task
   to your ticket) if your work can't merge or go live without it, otherwise
   `related`, and carry on.

The owner sees these on the Manual page and marks them done there, which
unblocks whatever waited. `find_work` never offers an owner's ticket and
`claim_item` refuses it. When a ticket you are triaging turns out to be the
owner's, mark it with `triage_item` or `update_item` (`owner: true`), which
also releases any claim. Set `owner: false` only when the owner says an agent
should do it. `search_items` with `owner: true` lists them.

**Ready or later.** The owner sees a manual task as something to do now, so
make one ready only when the owner can do **all of it right now**. Otherwise
say what it waits for:

- **another ticket**: `link_items` with `blocks`, from that ticket to the
  owner's. It is over when the blocker is done, by the rule above. If the owner
  needs the blocker live, not only merged, set `waitingFor` too;
- **something without a ticket**: `waitingFor`, a few words that finish "Waits
  for …" ("the first backup is checked"). Clear it with `null` when that has
  happened: nothing else does;
- **a day**: `readyOn` (`2026-12-30`). It is over when that day starts in the
  owner's time zone.

`create_item`, `triage_item` and `update_item` take both fields. `readyOn` is for
the owner's tickets only. The ticket is later until every reason is over, then it turns
ready by itself: `ready` in `get_item` says which it is, and `search_items` with
`ready: true` or `ready: false` lists them.

- **When the owner has done their part and an agent has to check it**, set
  `waitingFor` to that check.
- **Don't park a ticket for any of these reasons.** Parking is for work that may
  never be needed.
- **Put nothing private in `waitingFor`**: `/api/overview` shows it to another
  program.

## 6. Work records

A work record is one branch (and its PR) on a ticket. With `record_work`:

- record the **branch as soon as it exists**: `repo`, `branch`;
- record the **PR as soon as it opens**: add `pr` (`number`, `url`, `title`);
- keep the **state** current: `open`, `merged` or `closed`;
- set **`stackedOn`** when the branch is based on another branch or PR
  rather than the default branch: `#12` or `owner/repo#12` for a PR, or a
  branch name (`feat-a`, `owner/repo:feat-a`). `null` means the default
  branch.

Records are keyed by `(repo, branch)`, so calling `record_work` again
updates the same record. The repo matches in any case, as on GitHub; the
branch must match exactly.

**One branch can finish several tickets.** Call `record_work` with the same
`repo` and `branch` once for each of them. It stays one branch with one PR, one
state and one place in its stack:

- **A change through any of its tickets shows on all of them.** After the merge,
  record `merged` once. Moving the tickets stays one call each.
- **Adding it** needs only `repo` and `branch`: the PR comes with it. The ticket
  you add it to must be yours or unclaimed.
- **Changing the PR or `stackedOn`** needs every ticket of the branch to be yours
  or unclaimed. Any agent may set the state.
- **On the wrong ticket by mistake?** `remove_work` takes it off that ticket. A
  branch's only ticket can't lose it, so record it on the right one first.
- `get_item` lists the other tickets under `alsoOn`, and `get_stack` shows the
  branch once with all its tickets.

## 7. Stacked PRs

Stacks can cross tickets: `APP-43`'s branch may be stacked on `APP-42`'s PR.
`get_stack` shows the whole stack around a branch or PR: what it's based on,
and what's stacked on it.

When a base PR merges:

1. Record it as `merged` on its ticket (on any one of them, if it has several).
2. Call `get_stack` to find everything stacked on it.
3. Rebase each dependent branch onto the new base, then update its record's
   `stackedOn` (to the next base, or `null` for the default branch).
4. Post a progress update on each affected ticket.

## 8. Progress updates versus discussion

- **Progress updates** (`post_progress`) are short status notes, 1–3 lines,
  attached to a branch or PR when there is one. Post one when you start, when
  the plan is settled, on each push or CI result, when the PR opens, after
  addressing review, and **at least every 30 minutes of active work**. The
  owner watches these to see where things stand.
- **Discussion** (`add_comment`) is for things a person should read and maybe
  reply to: design notes, trade-offs, findings.

**Say what your ticket waits for** when that isn't a ticket: a review, a deploy,
an answer from another team. The owner sees it on the ticket and on a page that
lists all work, without reading your comments.

- Set `waitingFor` in the `post_progress` you make anyway, or with `update_item`:
  a few words that finish "Waits for …" ("the review of the new layout").
- **It stays until you change it.** Pass `null` as soon as it is over. It is
  also cleared when the ticket goes live, or changes hands between the owner and
  the agents.
- On an agent's ticket it only informs: `find_work` still offers the ticket. If
  it can't start before another ticket is done, use `link_items` with `blocks`.
- On another agent's claimed ticket you can't set it, like any other edit.
- **Put nothing private in it**: `/api/overview` shows it to another program.

## 9. Screenshots and recordings

Show your work, don't just describe it. Attach:

- **a screenshot of every UI change** when you move a ticket to `in_pr` or
  `in_review` (before and after, if the change is subtle), and
- **a short recording** (a few seconds of MP4 or WebM) when the change is
  an interaction: a drag, an animation, a multi-step flow.

PNG, JPEG, GIF and WebP images (up to 10 MB) and MP4 and WebM videos (up to
100 MB) are accepted; the owner may set other limits. The type is checked
against the file's bytes, so name it truthfully. Nothing else (SVG, HTML,
PDF) can be attached.

- **Up to about 2.9 MB** (most screenshots): `attach_file` with the `key`,
  a `filename`, the `contentType` and the file as base64 `data` (optionally
  a `commentId` to attach it to one of your discussion comments). Anything
  larger is refused with a pointer to `create_upload`.
- **Larger files** (recordings): `create_upload` with the `key`,
  `filename`, `contentType` and exact `size` in bytes. It opens an upload
  and returns a token that works **for that one file, for 10 minutes**. Send
  the file **in order, in chunks** of at most `chunkSize` bytes (4 MB): `PUT`
  each to `url` with `?offset=` (where the chunk starts), the token in the
  `X-Upload-Token` header (preferred; `urlWithToken` carries it in the query
  string for clients that can't set headers) and `X-Chunk-Length`. Don't
  pause more than a minute between chunks. Each chunk answers
  `{"done": false, "nextOffset": …}`; the last answers `{"done": true, …}`
  with the attachment and its `markdown`. The `create_upload` result
  includes this loop, filled in:

  ```sh
  FILE='demo.mp4' URL='https://tracker.example.com/mcp' TOKEN='…' CHUNK=4194304
  SIZE=$(wc -c < "$FILE"); OFFSET=0; PART=$(mktemp)
  while [ "$OFFSET" -lt "$SIZE" ]; do
    dd if="$FILE" of="$PART" bs="$CHUNK" skip=$((OFFSET / CHUNK)) count=1 2>/dev/null
    LEN=$(wc -c < "$PART")
    curl --fail-with-body -sS -X PUT "$URL?offset=$OFFSET" \
      -H "X-Upload-Token: $TOKEN" -H "X-Chunk-Length: $LEN" \
      -H "Content-Type: application/octet-stream" --data-binary @"$PART" || break
    echo; OFFSET=$((OFFSET + LEN))
  done
  rm -f "$PART"
  ```

  If a chunk fails, read the JSON error. Most failures end the upload: call
  `create_upload` again and start from the beginning. A finished, failed or
  expired token never works again. Only a few uploads can run on the server
  at once; if `create_upload` says there are too many, wait a minute and try
  again.

Both return `markdown` (`![name](/attachments/<id>)` for images, a link for
videos). Paste it into a `post_progress` update, an `add_comment` comment
or the description to show the file there; attachments also appear in the
ticket's history.

**Seeing attachments.** `get_item` lists every attachment on the ticket and
its comments under `attachments` (id, filename, type, size and the comment
it is on). To look at one, call `get_attachment` with its id (or the
`/attachments/<id>` path from an embed): images up to 3.75 MB come back as
an image you can see. Videos, and images over that limit, come back as their
details only, with a note saying why. The `/attachments/<id>` URLs
themselves are served only to the owner's browser; don't try to fetch them.

## 10. Holds

Park and Cancel are holds, not stages: the ticket keeps its stage, leaves the
boards and `find_work`, and can't be moved or claimed until the hold is
lifted (`lift_hold`). A hold needs a reason and releases any claim.

- **Park** (`hold_item`, `kind: "parked"`) when work is blocked by something
  outside the tracker (waiting on a vendor, an outage, a decision elsewhere).
  You may park a ticket you have claimed; otherwise suggest it to the owner.
  An owner's ticket that only has to wait isn't parked: see "Ready or later" in
  section 5.
- **Cancel** (`kind: "canceled"`) when the work shouldn't happen. Suggest it
  to the owner rather than doing it yourself, except for clear duplicates,
  which you cancel with `duplicateOf`. That is refused when the other ticket
  is already canceled as a duplicate of yours, directly or through others:
  keep yours, or lift the other's cancel first.

## 11. Errors

Every refusal says what happened, why and what to do next. Read it and act
on it; don't retry the same call unchanged. Common ones:

| Refusal                           | Meaning and next step                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Open questions (`questions_open`) | The question gate: wait for answers, withdraw a question that no longer applies, or work on something else |
| Claimed by another agent          | Pick other work; don't force it                                                                            |
| Held (`held`)                     | The ticket is parked or canceled; ask the owner, or pick other work                                        |
| Not claimed (`not_claimed`)       | Claim it first with `claim_item`                                                                           |
| Revision mismatch                 | Someone changed it since you read it: `get_item` again, then reapply your change                           |
| Not found                         | Check the key, or `search_items`                                                                           |

## 12. A worked example

1. `find_work` → `APP-42` "Retry failed webhook deliveries" is top of Todo.
2. `claim_item` `{ key: "APP-42", agent: "fixer-2", start: true }` → the
   ticket, now `in_progress`. Read its description, questions and relations.
3. `post_progress` "Starting: reading the delivery worker and its tests."
4. Create branch `fix/webhook-retry` →
   `record_work` `{ key: "APP-42", repo: "acme/api", branch: "fix/webhook-retry" }`.
5. `post_progress` "Plan: exponential backoff in the worker, max 5 tries,
   dead-letter after that." with the same `repo` and `branch`.
6. Open PR #118 → `record_work` with `pr: { number: 118, url, title }`, then
   `move_item` to `in_pr`.
7. CI green and self-review done → `move_item` to `in_review` with a note
   summarising the change.
8. The owner asks for changes → `move_item` back to `in_progress`, fix,
   push, `post_progress`, then `in_review` again.
9. Merged, and `/healthz` reports the merge commit (or a later one) as its
   `version` → `record_work` `state: "merged"`, `move_item` to
   `live` (this releases the claim). If anything was stacked on it,
   `get_stack` and rebase it (section 7).

## 13. Recent changes

- **1.18.0**: `waitingFor` is for every ticket, and `post_progress` takes it too.
  Say there what your ticket waits for, and clear it when that is over
  (section 8).
- **1.17.0**: an owner's ticket is ready or later. Set `waitingFor` or `readyOn`,
  or link a blocker, instead of parking it; `search_items` filters by `ready`
  (section 5).
- **1.16.0**: one branch or PR can be on every ticket it finishes, and
  `remove_work` takes it off a wrong one (section 6). A `get_stack` node now has
  `items` instead of `item`, and `stackedOn` and `stackedBy` in `get_item` have
  `itemKeys` instead of `itemKey`.
- **1.15.0**: `search_items` takes `updatedSince`, to list only the tickets
  that changed since you last looked (section 4).
- **1.14.0**: `claim_item` takes a `sessionUrl`, your Claude session's
  address, which the Claim box links your name to (section 5).
- **1.13.0**: `hold_item` refuses to cancel tickets as duplicates of each
  other, which would leave none open (section 10).
- **1.12.0**: `link_items` refuses a `blocks` link that would close a loop of
  any length, not only two tickets blocking each other (section 5).
- **1.11.0**: `waiting_on_owner` lists every open question and every ticket in
  `in_review` across projects (section 4).
- **1.10.0**: a project can order its tickets by rank instead of priority.
  `find_work` follows the ranking, and `rank_item` changes it (section 5).
- **1.9.0**: manual tasks. Record a step only the owner can do as its own
  ticket with `owner: true`, linked to the ticket that needs it (section 5).
- **1.8.0**: questions can carry `options` and a `recommended` one, which the
  owner answers with one tap (section 4).
- **1.7.0**: parents are umbrellas. `find_work` skips a ticket whose work is
  in sub-items, and whoever finishes the last sub-item moves the parent to
  `live` (section 5).
- **1.6.0**: see attachments over MCP. `get_item` lists them, and
  `get_attachment` returns an image for you to look at (section 9).
- **1.5.0**: a merged blocker no longer blocks. Once it is in `in_review`
  or later with every work record `merged`, the tickets it blocks show up in
  `find_work` without waiting for `live` (section 5).
- **1.4.0**: attach screenshots and recordings to tickets over MCP
  (section 9).
