import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { addComment, postProgress } from "@/server/domain/comments";
import {
  claimItem,
  createItem,
  holdItem,
  liftHold,
  moveItem,
  releaseItem,
  triageItem,
  updateItem,
} from "@/server/domain/items";
import { createProject, updateProject } from "@/server/domain/projects";
import {
  findWork,
  getItemDetail,
  getTimeline,
  inbox,
  inboxCount,
  inProgressCount,
  inProgressItems,
  itemNeighbours,
  listProjects,
  manualCount,
  manualItems,
  myWork,
  projectBoard,
  searchItems,
} from "@/server/domain/queries";
import {
  answerQuestion,
  askQuestions,
  withdrawQuestion,
} from "@/server/domain/questions";
import { rankItem } from "@/server/domain/ranking";
import { addLink, removeLink } from "@/server/domain/links";
import { markLive } from "@/server/domain/ready-to-deploy";
import { linkItems, unlinkItems } from "@/server/domain/relations";
import { claimInsteadNote, finishNote } from "@/server/domain/umbrella";
import { getStack, recordWork } from "@/server/domain/work";
import { items } from "@/server/db/schema";
import { agent, expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();

let projectCounter = 0;
async function project() {
  projectCounter += 1;
  const key = `P${projectCounter}X`;
  await createProject({
    key,
    name: `Project ${projectCounter}`,
    repos: ["acme/web"],
  });
  return key;
}

async function item(
  projectKey: string,
  overrides: Record<string, unknown> = {},
) {
  const { key } = await createItem(owner, {
    project: projectKey,
    title: "Something to do",
    type: "feature",
    ...overrides,
  });
  return key;
}

const detail = (key: string, actor = owner) =>
  getItemDetail(database.db, key, actor);

describe("projects and items", () => {
  it("numbers items per project and rejects duplicate project keys", async () => {
    const key = await project();
    expect(await item(key)).toBe(`${key}-1`);
    expect(await item(key)).toBe(`${key}-2`);
    await expectRefusal(createProject({ key, name: "again" }), "conflict");
    await expectRefusal(
      createProject({ key: "1BAD", name: "bad" }),
      "invalid",
      /project key|letters/i,
    );
  });

  it("sets, keeps and clears a project's website, https only (TT-22)", async () => {
    const key = await project();
    const website = async () =>
      (await listProjects(database.db)).find((entry) => entry.key === key)
        ?.website;
    expect(await website()).toBeNull();
    await updateProject({ key, website: " https://example.com/app " });
    expect(await website()).toBe("https://example.com/app");
    // Changing something else leaves it alone.
    await updateProject({ key, name: "Renamed" });
    expect(await website()).toBe("https://example.com/app");
    expect((await projectBoard(database.db, key)).project.website).toBe(
      "https://example.com/app",
    );
    for (const bad of [
      "http://example.com",
      "javascript:alert(1)",
      "example.com",
      "https://",
      "https://exa mple.com",
      "",
    ]) {
      await expectRefusal(updateProject({ key, website: bad }), "invalid");
    }
    await updateProject({ key, website: null });
    expect(await website()).toBeNull();

    const created = await createProject({
      key: `${key}W`,
      name: "With a site",
      website: "https://example.org",
    });
    expect(created.website).toBe("https://example.org");
  });

  it("creates labels on the fly for the owner but not for agents", async () => {
    const key = await project();
    const ticket = await item(key, { labels: ["frontend", "Frontend"] });
    expect((await detail(ticket)).labels.map((label) => label.name)).toEqual([
      "frontend",
    ]);
    await expectRefusal(
      createItem(agent("a1"), {
        project: key,
        title: "x",
        type: "bug",
        labels: ["brand-new"],
      }),
      "invalid",
      /Unknown label: brand-new.*Existing labels: .*frontend/,
    );
    await createItem(agent("a1"), {
      project: key,
      title: "x",
      type: "bug",
      labels: ["FRONTEND"],
    });
  });

  it("counts items per stage in the project list", async () => {
    const key = await project();
    await item(key);
    await item(key, { status: "todo" });
    const summary = (await listProjects(database.db)).find(
      (entry) => entry.key === key,
    );
    expect(summary?.counts.backlog).toBe(1);
    expect(summary?.counts.todo).toBe(1);
  });

  it("guards updates with revisions and refuses parent cycles", async () => {
    const key = await project();
    const parent = await item(key);
    const child = await item(key, { parent });
    const { revision } = await detail(parent);
    await updateItem(owner, {
      key: parent,
      title: "Renamed",
      ifRevision: revision,
    });
    await expectRefusal(
      updateItem(owner, { key: parent, title: "Stale", ifRevision: revision }),
      "revision_mismatch",
    );
    await expectRefusal(
      updateItem(owner, { key: parent, parent: child }),
      "invalid",
      /ancestor/,
    );
    expect((await detail(child)).parent?.key).toBe(parent);
    expect((await detail(parent)).children.map((entry) => entry.key)).toEqual([
      child,
    ]);
  });
});

describe("open questions", () => {
  it("can carry answer options and a recommendation (TT-27)", async () => {
    const key = await project();
    const ticket = await item(key, { status: "triaged" });
    await askQuestions(agent("asker"), {
      key: ticket,
      questions: [
        "Which region?",
        {
          body: "Delete or keep?",
          options: [" Delete after 30 days ", "Keep with a badge"],
          recommended: 1,
        },
        { body: "Anything else?" },
      ],
    });
    expect((await detail(ticket)).questions).toMatchObject([
      { body: "Which region?", options: [], recommended: null },
      {
        body: "Delete or keep?",
        options: ["Delete after 30 days", "Keep with a badge"],
        recommended: 1,
      },
      { body: "Anything else?", options: [], recommended: null },
    ]);

    // An option is an answer like any other, and so is anything else.
    await answerQuestion(owner, {
      key: ticket,
      question: 2,
      answer: "Keep with a badge",
    });
    await answerQuestion(owner, { key: ticket, question: 1, answer: "Tokyo" });
    expect((await detail(ticket)).questions).toMatchObject([
      { state: "answered", answer: "Tokyo" },
      { state: "answered", answer: "Keep with a badge" },
      { state: "open", answer: null },
    ]);

    for (const [question, message] of [
      [{ body: "?", options: ["a", "b"], recommended: 3 }, /counted from 1/],
      [{ body: "?", options: ["a", "b"], recommended: 0 }, /./],
      [{ body: "?", recommended: 1 }, /there are 0 options/],
      [{ body: "?", options: ["a", " a"] }, /differ/],
      [{ body: "?", options: [" "] }, /./],
      [{ body: " ", options: ["a"] }, /./],
      [{ body: "?", choices: ["a"] }, /./],
    ] as const) {
      await expectRefusal(
        askQuestions(agent("asker"), { key: ticket, questions: [question] }),
        "invalid",
        message,
      );
    }
  });

  it("block leaving Triaged for Todo until answered, for owner and agents", async () => {
    const key = await project();
    const ticket = await item(key, { status: "triaged" });
    await askQuestions(agent("asker"), {
      key: ticket,
      questions: ["Postgres or SQLite?", "Which region?"],
    });

    await expectRefusal(
      moveItem(owner, { key: ticket, to: "todo" }),
      "questions_open",
      /2 unanswered/,
    );
    await expectRefusal(
      moveItem(agent("asker"), { key: ticket, to: "in_progress" }),
      "questions_open",
    );
    const blocked = await detail(ticket);
    expect(
      blocked.allowedMoves.find((move) => move.status === "todo")?.ok,
    ).toBe(false);

    await answerQuestion(owner, {
      key: ticket,
      question: 1,
      answer: "Postgres.",
    });
    await expectRefusal(
      withdrawQuestion(agent("someone-else"), {
        key: ticket,
        question: 2,
        reason: "nah",
      }),
      "forbidden",
    );
    await withdrawQuestion(agent("asker"), {
      key: ticket,
      question: 2,
      reason: "Found it in the code.",
    });

    await moveItem(owner, { key: ticket, to: "todo" });
    const ready = await detail(ticket);
    expect(ready.status).toBe("todo");
    expect(ready.questions.map((question) => question.state)).toEqual([
      "answered",
      "withdrawn",
    ]);
  });

  it("asked after Todo, block nothing", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await askQuestions(agent("a"), {
      key: ticket,
      questions: ["Still unsure?"],
    });
    await moveItem(agent("a"), { key: ticket, to: "in_progress" });
    await moveItem(agent("a"), { key: ticket, to: "in_pr" });
    expect((await detail(ticket)).openQuestions).toBe(1);
  });
});

describe("holds", () => {
  it("park freezes the stage, releases the claim, and lifting keeps the stage", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("worker"), { key: ticket, start: true });
    await holdItem(owner, {
      key: ticket,
      kind: "parked",
      reason: "Waiting on vendor",
    });

    const parked = await detail(ticket);
    expect(parked.status).toBe("in_progress");
    expect(parked.hold).toMatchObject({
      kind: "parked",
      reason: "Waiting on vendor",
    });
    expect(parked.claim).toBeNull();
    await expectRefusal(
      moveItem(owner, { key: ticket, to: "in_pr" }),
      "held",
      /parked/,
    );
    await expectRefusal(claimItem(agent("worker"), { key: ticket }), "held");

    const board = await projectBoard(database.db, key);
    expect(
      board.groups.flatMap((group) => group.items).map((entry) => entry.key),
    ).not.toContain(ticket);
    expect(board.held.parked).toBe(1);

    await liftHold(owner, { key: ticket });
    const lifted = await detail(ticket);
    expect(lifted.status).toBe("in_progress");
    expect(lifted.hold).toBeNull();
  });

  it("cancel as a duplicate records the relation, and lifting keeps the stage", async () => {
    const key = await project();
    const original = await item(key);
    const copy = await item(key, { status: "triaged" });
    await holdItem(agent("triager"), {
      key: copy,
      kind: "canceled",
      reason: "Duplicate",
      duplicateOf: original,
    });
    const canceled = await detail(copy);
    expect(canceled.hold?.kind).toBe("canceled");
    expect(canceled.relations).toEqual([
      expect.objectContaining({
        kind: "duplicate",
        direction: "outgoing",
        item: expect.objectContaining({ key: original }) as unknown,
      }),
    ]);
    await expectRefusal(
      holdItem(owner, { key: copy, kind: "parked", reason: "x" }),
      "conflict",
    );
    await liftHold(owner, { key: copy });
    expect((await detail(copy)).status).toBe("triaged");
  });

  describe("duplicates can't all be canceled (TT-50)", () => {
    const cancel = (key: string, duplicateOf: string) =>
      holdItem(agent("triager"), {
        key,
        kind: "canceled",
        reason: "Duplicate",
        duplicateOf,
      });
    const three = async () => {
      const key = await project();
      return [await item(key), await item(key), await item(key)] as const;
    };

    it("refuses a duplicate of its own duplicate, and changes nothing", async () => {
      const [one, two] = await three();
      await cancel(one, two);
      await expectRefusal(
        cancel(two, one),
        "conflict",
        new RegExp(
          `${one} is already canceled as a duplicate of ${two}, so ${two} is the one to keep`,
        ),
      );
      const kept = await detail(two);
      expect(kept.hold).toBeNull();
      expect(kept.relations).toHaveLength(1);
    });

    it("refuses it through other tickets, and names them", async () => {
      const [one, two, last] = await three();
      await cancel(one, two);
      await cancel(two, last);
      await expectRefusal(
        cancel(last, one),
        "conflict",
        new RegExp(
          `${one} → ${two} → ${last}\\), so ${last} is the one to keep`,
        ),
      );
      expect((await detail(last)).hold).toBeNull();
    });

    it("counts only tickets that are canceled now", async () => {
      const [one, two, last] = await three();
      await cancel(one, two);
      await cancel(two, last);
      // Open again, so it can be the one to keep; its old link stays.
      await liftHold(owner, { key: two });
      await cancel(last, one);
      await expectRefusal(cancel(two, last), "conflict", /the one to keep/);

      // A parked ticket comes back, and a link alone cancels nothing.
      const [parked, linked, other] = await three();
      await linkItems(owner, { from: parked, to: other, kind: "duplicate" });
      await linkItems(owner, { from: linked, to: other, kind: "duplicate" });
      await holdItem(owner, { key: parked, kind: "parked", reason: "Later" });
      await cancel(other, parked);
      await liftHold(owner, { key: other });
      await cancel(other, linked);
      expect((await detail(other)).hold?.kind).toBe("canceled");
    });

    it("accepts a duplicate of a canceled ticket that leads elsewhere", async () => {
      const [one, two, last] = await three();
      await cancel(one, last);
      await cancel(two, one);
      expect((await detail(two)).hold?.kind).toBe("canceled");
      expect((await detail(last)).hold).toBeNull();
    });
  });
});

describe("claims", () => {
  it("allows exactly one claim when agents race", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        claimItem(agent(`racer-${index}`), { key: ticket }),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const claim = (await detail(ticket)).claim;
    expect(claim?.agent).toMatch(/^racer-/);
  });

  it("keeps other agents from changing a claimed ticket but lets them comment", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("alice"), { key: ticket, start: true });
    expect((await detail(ticket)).status).toBe("in_progress");

    await expectRefusal(
      claimItem(agent("bob"), { key: ticket }),
      "claimed_by_other",
      /alice/,
    );
    await expectRefusal(
      moveItem(agent("bob"), { key: ticket, to: "in_pr" }),
      "claimed_by_other",
    );
    await expectRefusal(
      updateItem(agent("bob"), { key: ticket, title: "mine now" }),
      "claimed_by_other",
    );
    await expectRefusal(
      releaseItem(agent("bob"), { key: ticket }),
      "claimed_by_other",
    );
    await addComment(agent("bob"), {
      key: ticket,
      body: "FYI: related flake in CI",
    });

    const again = await claimItem(agent("alice"), { key: ticket });
    expect(again.alreadyClaimed).toBe(true);
    expect(
      (await myWork(database.db, "alice")).map((entry) => entry.key),
    ).toContain(ticket);

    await releaseItem(owner, { key: ticket, note: "reassigning" });
    expect((await detail(ticket)).claim).toBeNull();
  });

  it("claims for an agent that starts work and releases when it goes live", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await moveItem(agent("carol"), { key: ticket, to: "in_progress" });
    expect((await detail(ticket)).claim?.agent).toBe("carol");
    await moveItem(agent("carol"), { key: ticket, to: "in_review" });
    await moveItem(owner, { key: ticket, to: "live" });
    const live = await detail(ticket);
    expect(live.status).toBe("live");
    expect(live.claim).toBeNull();
  });

  it("moves to In Progress without claiming when asked (claim: false)", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    const moved = await moveItem(agent("migrator"), {
      key: ticket,
      to: "in_progress",
      claim: false,
    });
    expect(moved.claimedBy).toBeNull();
    const unclaimed = await detail(ticket);
    expect(unclaimed.status).toBe("in_progress");
    expect(unclaimed.claim).toBeNull();
    const { entries } = await getTimeline(database.db, ticket, {
      include: ["activity"],
    });
    const move = entries.find(
      (entry) => entry.type === "activity" && entry.kind === "moved",
    );
    expect(move?.type === "activity" ? move.data : null).toMatchObject({
      to: "in_progress",
      unclaimed: true,
    });

    // find_work stays todo-only; claiming it afterwards works normally.
    expect(
      (await findWork(database.db, { project: key })).map((i) => i.key),
    ).not.toContain(ticket);
    const claimed = await claimItem(agent("worker"), { key: ticket });
    expect(claimed.alreadyClaimed).toBe(false);
    expect((await detail(ticket)).claim?.agent).toBe("worker");

    // The default still claims; the owner's moves never claim.
    const other = await item(key, { status: "todo" });
    const byDefault = await moveItem(agent("worker"), {
      key: other,
      to: "in_progress",
      claim: true,
    });
    expect(byDefault.claimedBy).toBe("worker");
    const owned = await item(key, { status: "todo" });
    await moveItem(owner, { key: owned, to: "in_progress" });
    expect((await detail(owned)).claim).toBeNull();
  });

  it("lets other agents post progress and update a branch's state, but nothing else", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("dev"), { key: ticket, start: true });
    await recordWork(agent("dev"), {
      key: ticket,
      repo: "acme/web",
      branch: "feat/x",
      pr: { number: 41 },
    });

    // A manager reports the merge under its own name.
    await postProgress(agent("manager"), {
      key: ticket,
      branch: "feat/x",
      body: "Reviewed and merged.",
    });
    const merged = await recordWork(agent("manager"), {
      key: ticket,
      repo: "acme/web",
      branch: "feat/x",
      state: "merged",
    });
    expect(merged.record.state).toBe("merged");
    const after = await detail(ticket);
    expect(after.latestProgress).toMatchObject({
      author: "manager",
      body: "Reviewed and merged.",
    });
    expect(after.claim?.agent).toBe("dev");

    // New branches, PR and stack changes, moves and claims stay the claimant's.
    await expectRefusal(
      recordWork(agent("manager"), {
        key: ticket,
        repo: "acme/web",
        branch: "feat/other",
      }),
      "claimed_by_other",
    );
    await expectRefusal(
      recordWork(agent("manager"), {
        key: ticket,
        repo: "acme/web",
        branch: "feat/x",
        state: "closed",
        pr: { number: 42 },
      }),
      "claimed_by_other",
    );
    await expectRefusal(
      recordWork(agent("manager"), {
        key: ticket,
        repo: "acme/web",
        branch: "feat/x",
        stackedOn: null,
      }),
      "claimed_by_other",
    );
    await expectRefusal(
      moveItem(agent("manager"), { key: ticket, to: "live", claim: false }),
      "claimed_by_other",
    );
  });

  it("lets an agent force-release only when asked to", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("stuck"), { key: ticket });
    await releaseItem(agent("helper"), {
      key: ticket,
      force: true,
      note: "owner asked",
    });
    const timeline = await getTimeline(database.db, ticket);
    expect(timeline.entries[0]).toMatchObject({
      type: "activity",
      kind: "released",
      data: expect.objectContaining({
        agent: "stuck",
        forced: true,
      }) as unknown,
    });
  });
});

describe("triage", () => {
  it("rewrites, asks, splits and moves to Triaged when questions remain", async () => {
    const key = await project();
    const raw = await item(key, {
      title: "login broken??",
      description: "pls fix",
      type: "bug",
    });
    const result = await triageItem(agent("triager"), {
      key: raw,
      title: "Login fails after password reset",
      description:
        "## Problem\nUsers can't log in after resetting their password.",
      priority: "high",
      questions: ["Should old sessions be revoked on reset?"],
      subItems: [{ title: "Add regression test" }],
      ready: true,
    });
    expect(result.status).toBe("triaged");
    expect(result.openQuestions).toBe(1);
    expect(result.subItems).toEqual([`${key}-2`]);
    const triaged = await detail(raw);
    expect(triaged.title).toBe("Login fails after password reset");
    expect(triaged.children[0]).toMatchObject({
      status: "triaged",
      type: "bug",
      priority: "high",
    });
    const history = await getTimeline(database.db, raw);
    expect(
      history.entries.some(
        (entry) => entry.type === "activity" && entry.kind === "updated",
      ),
    ).toBe(true);
  });

  it("moves straight to Todo when ready and nothing is open", async () => {
    const key = await project();
    const raw = await item(key);
    expect((await triageItem(owner, { key: raw, ready: true })).status).toBe(
      "todo",
    );
    await expectRefusal(
      triageItem(owner, { key: raw }),
      "invalid",
      /already in Todo/,
    );
  });
});

describe("work records and stacks", () => {
  it("takes a repo's name in any case, but not a branch's (TT-41)", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("w"), { key: ticket, start: true });
    const first = await recordWork(agent("w"), {
      key: ticket,
      repo: "octo/case",
      branch: "feat-a",
      pr: { number: 21 },
    });
    const merged = await recordWork(agent("manager"), {
      key: ticket,
      repo: "Octo/CASE",
      branch: "feat-a",
      state: "merged",
    });
    expect(merged).toMatchObject({
      created: false,
      ref: "octo/case#21",
      record: { id: first.record.id, state: "merged" },
    });

    const stacked = await recordWork(agent("w"), {
      key: ticket,
      repo: "OCTO/case",
      branch: "Feat-A",
      stackedOn: "Octo/Case#21",
    });
    expect(stacked).toMatchObject({
      created: true,
      record: { stackedOnId: first.record.id },
    });
    await recordWork(agent("w"), {
      key: ticket,
      repo: "octo/case",
      branch: "feat-c",
      stackedOn: "OCTO/CASE:feat-a",
    });
    await expectRefusal(
      recordWork(agent("w"), {
        key: ticket,
        repo: "OCTO/CASE",
        branch: "feat-d",
        pr: { number: 21 },
      }),
      "conflict",
      /already recorded for branch feat-a/,
    );
    const stack = await getStack(database.db, {
      repo: "OCTO/CASE",
      ref: "#21",
    });
    expect(stack.nodes.map((node) => [node.branch, node.depth])).toEqual([
      ["feat-a", 0],
      ["Feat-A", 1],
      ["feat-c", 1],
    ]);

    await postProgress(agent("w"), {
      key: ticket,
      repo: "Octo/Case",
      branch: "feat-a",
      body: "Merged.",
    });
    expect((await detail(ticket)).latestProgress?.workRef).toBe("octo/case#21");
  });

  it("tracks branches and PRs stacked across tickets", async () => {
    const key = await project();
    const first = await item(key, { status: "todo" });
    const second = await item(key, { status: "todo" });
    await claimItem(agent("w"), { key: first, start: true });
    await claimItem(agent("w"), { key: second, start: true });

    await recordWork(agent("w"), {
      key: first,
      repo: "acme/web",
      branch: "feat-a",
      pr: { number: 11, url: "https://example.com/pr/11" },
    });
    await recordWork(agent("w"), {
      key: second,
      repo: "acme/web",
      branch: "feat-b",
      stackedOn: "#11",
    });
    await recordWork(agent("w"), {
      key: second,
      repo: "acme/web",
      branch: "feat-b",
      pr: { number: 12 },
    });

    await expectRefusal(
      recordWork(agent("w"), {
        key: second,
        repo: "acme/web",
        branch: "feat-a",
      }),
      "conflict",
      new RegExp(`already recorded on ${first}`),
    );
    await expectRefusal(
      recordWork(agent("w"), {
        key: first,
        repo: "acme/web",
        branch: "feat-a",
        stackedOn: "acme/web:feat-b",
      }),
      "invalid",
      /circular/,
    );
    await expectRefusal(
      recordWork(agent("w"), {
        key: first,
        repo: "acme/web",
        branch: "feat-c",
        stackedOn: "#99",
      }),
      "not_found",
    );

    const stack = await getStack(database.db, {
      repo: "acme/web",
      ref: "feat-b",
    });
    expect(
      stack.nodes.map((node) => [node.ref, node.depth, node.item.key]),
    ).toEqual([
      ["acme/web#11", 0, first],
      ["acme/web#12", 1, second],
    ]);

    const secondDetail = await detail(second);
    expect(secondDetail.workRecords[0]?.stackedOn).toMatchObject({
      ref: "acme/web#11",
      itemKey: first,
    });
    expect((await detail(first)).workRecords[0]?.stackedBy).toEqual([
      expect.objectContaining({ ref: "acme/web#12", itemKey: second }),
    ]);

    await recordWork(agent("w"), {
      key: first,
      repo: "acme/web",
      branch: "feat-a",
      state: "merged",
    });
    expect((await detail(first)).work[0]?.state).toBe("merged");
  });

  it("attaches progress to the only open branch and shows the latest", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    await claimItem(agent("p"), { key: ticket, start: true });
    await recordWork(agent("p"), {
      key: ticket,
      repo: "acme/web",
      branch: "fix-1",
    });
    await postProgress(agent("p"), {
      key: ticket,
      body: "Reproduced the bug.",
    });
    const latest = await postProgress(agent("p"), {
      key: ticket,
      body: "Fix pushed; CI running.",
    });
    expect(latest.workRef).toBe("acme/web:fix-1");
    // Other agents may post too (TT-16), under their own name.
    await postProgress(agent("other"), { key: ticket, body: "hi" });
    const view = await detail(ticket);
    expect(view.latestProgress).toMatchObject({ author: "other", body: "hi" });
    expect(view.progressCount).toBe(3);
    expect(view.workRecords[0]?.latestProgress?.body).toBe("hi");
  });
});

describe("manual tasks, the owner's to do (TT-35)", () => {
  it("are skipped by find_work and can't be claimed", async () => {
    const key = await project();
    const manual = await item(key, { status: "todo", owner: true });
    const normal = await item(key, { status: "todo" });
    const offered = async () =>
      (await findWork(database.db, { project: key })).map((entry) => entry.key);
    expect(await offered()).toEqual([normal]);
    expect((await detail(manual)).owner).toBe("Owner");
    expect((await detail(normal)).owner).toBeNull();
    await expectRefusal(
      claimItem(agent("a"), { key: manual, start: true }),
      "forbidden",
      new RegExp(`${manual} is Owner's; ask them before working on it`),
    );
    // An agent may record its stage, but that doesn't claim it.
    await moveItem(agent("a"), { key: manual, to: "in_progress" });
    expect((await detail(manual)).claim).toBeNull();
    await moveItem(owner, { key: manual, to: "todo" });

    const search = async (forOwner: boolean) =>
      (
        await searchItems(database.db, { project: key, owner: forOwner })
      ).items.map((entry) => entry.key);
    expect(await search(true)).toEqual([manual]);
    expect(await search(false)).toEqual([normal]);

    await updateItem(owner, { key: manual, owner: false });
    expect(await offered()).toHaveLength(2);
    const history = await getTimeline(database.db, manual, {
      include: ["activity"],
    });
    expect(history.entries).toContainEqual(
      expect.objectContaining({
        kind: "updated",
        data: { changes: { owner: { from: true, to: false } } },
      }),
    );
  });

  it("release any claim when a ticket becomes the owner's", async () => {
    const key = await project();
    const claimed = await item(key, { status: "todo" });
    await claimItem(agent("a"), { key: claimed, start: true });
    await updateItem(agent("a"), { key: claimed, owner: true });
    expect(await detail(claimed)).toMatchObject({
      claim: null,
      owner: "Owner",
    });
    const raw = await item(key);
    await triageItem(agent("t"), { key: raw, owner: true, ready: true });
    expect(await detail(raw)).toMatchObject({ status: "todo", owner: "Owner" });
  });

  it("are listed across projects, blocking ones first, until done", async () => {
    const first = await project();
    const second = await project();
    const archived = await project();
    const before = await manualCount(database.db);
    const mine = async () =>
      (await manualItems(database.db))
        .filter((entry) => [first, second, archived].includes(entry.projectKey))
        .map((entry) => ({
          key: entry.key,
          blocks: entry.blocks.map((other) => other.key),
          related: entry.related.map((other) => other.key),
        }));

    const source = await item(first, { status: "todo" });
    const shipped = await item(second, { status: "todo" });
    const urgent = await item(first, { owner: true, priority: "urgent" });
    const secret = await item(second, { owner: true, status: "todo" });
    await linkItems(agent("a"), { from: secret, to: source, kind: "blocks" });
    await linkItems(agent("a"), { from: shipped, to: urgent, kind: "related" });
    // None of these belong on the page.
    const parked = await item(first, { owner: true });
    await holdItem(owner, { key: parked, kind: "parked", reason: "later" });
    const live = await item(first, { owner: true });
    await moveItem(owner, { key: live, to: "live" });
    await item(archived, { owner: true });
    await updateProject({ key: archived, archived: true });

    const expected = [
      { key: secret, blocks: [source], related: [] },
      { key: urgent, blocks: [], related: [shipped] },
    ];
    expect(await mine()).toEqual(expected);
    expect(await manualCount(database.db)).toBe(before + 2);
    // The ticket that caused it closes; the manual step stays.
    await moveItem(owner, { key: shipped, to: "live" });
    expect(await mine()).toEqual(expected);

    expect((await detail(source)).blockedBy.map(({ key }) => key)).toEqual([
      secret,
    ]);
    await moveItem(owner, { key: secret, to: "live" });
    expect((await detail(source)).blockedBy).toEqual([]);
    expect(await mine()).toEqual(expected.slice(1));
  });
});

describe("the inbox (TT-9)", () => {
  it("lists open questions and reviews across projects, newest first", async () => {
    const first = await project();
    const second = await project();
    const archived = await project();
    const mine = async () =>
      (await inbox(database.db)).filter((group) =>
        [first, second, archived].includes(group.key),
      );
    const at = async (key: string, to: string, isOwners = false) => {
      const ticket = await item(key, { status: "todo", owner: isOwners });
      await moveItem(owner, { key: ticket, to });
      return ticket;
    };
    const before = await inboxCount(database.db);

    const review = await at(first, "in_review");
    const asked = await item(second);
    await askQuestions(agent("asker"), {
      key: asked,
      questions: [
        { body: "Which one?", options: ["This", "That"], recommended: 2 },
        "Settled already?",
        "Anything else?",
      ],
    });
    await answerQuestion(owner, { key: asked, question: 2, answer: "Yes" });
    // Merged: still in review, and it says so.
    const merged = await item(first, { status: "todo" });
    await claimItem(agent("builder"), { key: merged, start: true });
    await recordWork(agent("builder"), {
      key: merged,
      repo: "acme/web",
      branch: `inbox-${merged}`,
      state: "merged",
    });
    await moveItem(agent("builder"), { key: merged, to: "in_review" });
    // The owner's own tickets are listed only for a question.
    await at(first, "in_review", true);
    const manual = await at(first, "in_review", true);
    await askQuestions(agent("asker"), { key: manual, questions: ["When?"] });
    // Not waiting on the owner: other stages, held, archived.
    await at(first, "in_pr");
    const parked = await at(first, "in_review");
    await holdItem(owner, { key: parked, kind: "parked", reason: "later" });
    await at(archived, "in_review");
    await updateProject({ key: archived, archived: true });

    const groups = await mine();
    expect(
      groups.map((group) => [group.key, group.items.map((entry) => entry.key)]),
    ).toEqual([
      [first, [manual, merged, review]],
      [second, [asked]],
    ]);
    expect(groups[0]?.items).toMatchObject([
      { review: false, merged: false, questions: [{ body: "When?" }] },
      { review: true, merged: true, questions: [] },
      { review: true, merged: false, questions: [] },
    ]);
    expect(groups[1]?.items[0]).toMatchObject({
      review: false,
      questions: [
        {
          number: 1,
          body: "Which one?",
          options: ["This", "That"],
          recommended: 2,
          askedBy: "asker",
        },
        { number: 3, body: "Anything else?", options: [], recommended: null },
      ],
    });
    expect(await inboxCount(database.db)).toBe(before + 4);

    // One project only, and answering takes the ticket off the list.
    expect(await inbox(database.db, { project: second })).toHaveLength(1);
    for (const question of [1, 3])
      await answerQuestion(owner, { key: asked, question, answer: "That" });
    expect(await inbox(database.db, { project: second })).toEqual([]);

    // A new question on an old review puts it, and its project, on top.
    await askQuestions(agent("asker"), {
      key: review,
      questions: ["Ship it?"],
    });
    const [top] = await mine();
    expect(top?.items[0]).toMatchObject({ key: review, review: true });
  });
});

describe("the In progress page (TT-24)", () => {
  it("lists active stages across projects, newest first, skipping archived projects", async () => {
    const first = await project();
    const second = await project();
    const archived = await project();
    const at = async (key: string, status: string) => {
      const ticket = await item(key, { status: "todo" });
      if (status !== "todo") await moveItem(owner, { key: ticket, to: status });
      return ticket;
    };
    const reviewA = await at(first, "in_review");
    const reviewB = await at(second, "in_review");
    const progress = await at(second, "in_progress");
    const pr = await at(first, "in_pr");
    const parked = await at(first, "in_pr");
    await holdItem(owner, { key: parked, kind: "parked", reason: "later" });
    for (const status of ["backlog", "triaged", "todo", "live"])
      await at(first, status);
    await at(archived, "in_progress");
    await updateProject({ key: archived, archived: true });
    // Touch reviewA last so it sorts first in its group.
    await updateItem(owner, { key: reviewA, title: "Touched last" });

    const mine = new Set([first, second, archived]);
    const { groups } = await inProgressItems(database.db);
    const keys = groups.map((group) => ({
      status: group.status,
      keys: group.items
        .filter((entry) => mine.has(entry.projectKey))
        .map((entry) => entry.key),
    }));
    expect(keys).toEqual([
      { status: "in_progress", keys: [progress] },
      { status: "in_pr", keys: [parked, pr] },
      { status: "in_review", keys: [reviewA, reviewB] },
    ]);
    const row = groups[2]?.items.find((entry) => entry.key === reviewB);
    expect(row?.projectName).toBe(`Project ${projectCounter - 1}`);
    expect(
      groups[1]?.items.find((entry) => entry.key === parked)?.hold?.kind,
    ).toBe("parked");
    expect(await inProgressCount(database.db)).toBe(
      groups.reduce((sum, group) => sum + group.items.length, 0),
    );
  });
});

describe("previous and next in the project's order (TT-26)", () => {
  it("follows the unfiltered project view, stage by stage", async () => {
    const key = await project();
    const todoLow = await item(key, { status: "todo", priority: "low" });
    const backlog = await item(key);
    const todoUrgent = await item(key, { status: "todo", priority: "urgent" });
    const live = await item(key, { status: "todo" });
    await moveItem(owner, { key: live, to: "live" });
    const parked = await item(key, { status: "todo", priority: "high" });
    await holdItem(owner, { key: parked, kind: "parked", reason: "later" });

    const board = await projectBoard(database.db, key);
    const order = board.groups.flatMap((group) =>
      group.items.map((entry) => entry.key),
    );
    expect(order).toEqual([backlog, todoUrgent, todoLow, live]);
    for (const [index, ticket] of order.entries()) {
      expect(await itemNeighbours(database.db, ticket)).toEqual({
        previous: order[index - 1] ?? null,
        next: order[index + 1] ?? null,
      });
    }
    // A held ticket is skipped, but still has a place to step from.
    expect(await itemNeighbours(database.db, parked)).toEqual({
      previous: todoUrgent,
      next: todoLow,
    });
    expect(await itemNeighbours(database.db, `${key}-999`)).toEqual({
      previous: null,
      next: null,
    });
  });
});

describe("relations, search and finding work", () => {
  it("finds work that is ready, unclaimed, unblocked and question-free", async () => {
    const key = await project();
    const ready = await item(key, { status: "todo", priority: "low" });
    const urgent = await item(key, { status: "todo", priority: "urgent" });
    const claimed = await item(key, { status: "todo" });
    const blocked = await item(key, { status: "todo" });
    const blocker = await item(key, { status: "todo" });
    await moveItem(owner, { key: blocker, to: "in_progress" });
    const parked = await item(key, { status: "todo" });
    const questioned = await item(key, { status: "todo" });
    await claimItem(agent("x"), { key: claimed });
    await linkItems(owner, { from: blocker, to: blocked, kind: "blocks" });
    await holdItem(owner, { key: parked, kind: "parked", reason: "later" });
    await askQuestions(owner, { key: questioned, questions: ["?"] });

    const work = await findWork(database.db, { project: key });
    expect(work.map((entry) => entry.key)).toEqual([urgent, ready]);
    expect((await detail(blocked)).blockedBy.map((entry) => entry.key)).toEqual(
      [blocker],
    );

    await expectRefusal(
      linkItems(owner, { from: blocked, to: blocker, kind: "blocks" }),
      "conflict",
    );
    await unlinkItems(owner, { from: blocker, to: blocked, kind: "blocks" });
    expect(
      (await findWork(database.db, { project: key })).map((entry) => entry.key),
    ).toContain(blocked);
  });

  describe("tickets can't block each other in a loop (TT-49)", () => {
    const blocks = (from: string, to: string) =>
      linkItems(owner, { from, to, kind: "blocks" });

    async function chain(length: number) {
      const key = await project();
      const keys: string[] = [];
      for (let i = 0; i < length; i += 1) {
        keys.push(await item(key, { status: "todo" }));
      }
      for (const [i, to] of keys.entries()) {
        const from = keys[i - 1];
        if (from) await blocks(from, to);
      }
      return keys as [string, string, string, ...string[]];
    }

    it.each([3, 5])("refuses a loop of %i and names it", async (length) => {
      const keys = await chain(length);
      const last = keys.at(-1) ?? "";
      await expectRefusal(
        blocks(last, keys[0]),
        "conflict",
        new RegExp(
          `${last} can't block ${keys[0]}: .*: ${keys.join(" → ")}\\.`,
        ),
      );
      expect((await detail(keys[0])).blockedBy).toEqual([]);
    });

    it("accepts links that make no loop, and other kinds that would", async () => {
      const [one, two, three] = await chain(3);
      // A shortcut along the chain, and a second way to the same ticket.
      expect((await blocks(one, three)).created).toBe(true);
      const [other] = await chain(1);
      await blocks(one, other);
      expect((await blocks(other, three)).created).toBe(true);
      expect(
        (await detail(three)).blockedBy.map((entry) => entry.key).sort(),
      ).toEqual([one, two, other].sort());

      for (const kind of ["related", "duplicate"] as const) {
        const link = await linkItems(owner, { from: three, to: one, kind });
        expect(link.created).toBe(true);
      }
    });

    it("counts blockers that are live or canceled: both can be undone", async () => {
      const [one, two, three] = await chain(3);
      await moveItem(owner, { key: one, to: "live" });
      await holdItem(owner, { key: two, kind: "canceled", reason: "no" });
      await expectRefusal(blocks(three, one), "conflict", /close a loop/);

      await unlinkItems(owner, { from: two, to: three, kind: "blocks" });
      expect((await blocks(three, one)).created).toBe(true);
    });

    it("finishes when a loop is already stored", async () => {
      const [one, two, three] = await chain(3);
      await database.sql`
        insert into item_relations (id, from_item_id, to_item_id, kind)
        select gen_random_uuid(), back.to_item_id, link.from_item_id, 'blocks'
        from item_relations link
        join item_relations back on back.from_item_id = link.to_item_id
        where link.from_item_id = ${(await detail(one)).id}`;
      expect((await detail(one)).blockedBy.map((entry) => entry.key)).toEqual([
        three,
      ]);

      // Into the loop is fine; out of it and back is one more loop.
      const [outside] = await chain(1);
      expect((await blocks(outside, two)).created).toBe(true);
      await expectRefusal(blocks(three, outside), "conflict", /close a loop/);
    });
  });

  describe("a parent is an umbrella for its sub-items (TT-15)", () => {
    const ready = async (key: string) =>
      (await findWork(database.db, { project: key })).map((entry) => entry.key);

    it("lists the sub-items instead of the parent", async () => {
      const key = await project();
      const parent = await item(key, { status: "todo" });
      expect(await ready(key)).toEqual([parent]);

      const first = await item(key, { status: "todo", parent });
      const second = await item(key, { status: "triaged", parent });
      expect(await ready(key)).toEqual([first]);
      expect(claimInsteadNote(await detail(parent))).toBe(
        `${parent}'s work is in sub-items ${first}, ${second}; claim one of those.`,
      );
      expect(claimInsteadNote(await detail(first))).toBeNull();

      // The parent can still be claimed.
      await claimItem(agent("lead"), { key: parent });
      expect((await detail(parent)).claim?.agent).toBe("lead");
    });

    it("lists the parent again once every sub-item is canceled, not parked", async () => {
      const key = await project();
      const parent = await item(key, { status: "todo" });
      const child = await item(key, { status: "todo", parent });
      await holdItem(owner, { key: child, kind: "parked", reason: "later" });
      expect(await ready(key)).toEqual([]);
      await liftHold(owner, { key: child });
      await holdItem(owner, { key: child, kind: "canceled", reason: "no" });
      expect(await ready(key)).toEqual([parent]);
      const canceled = await detail(parent);
      expect(claimInsteadNote(canceled)).toBeNull();
      expect(finishNote(canceled)).toBeNull();
    });

    it("suggests finishing the parent when the last sub-item is live, and moves nothing", async () => {
      const key = await project();
      const parent = await item(key, { status: "todo" });
      const first = await item(key, { status: "todo", parent });
      const second = await item(key, { status: "todo", parent });
      const dropped = await item(key, { status: "todo", parent });
      await holdItem(owner, { key: dropped, kind: "canceled", reason: "no" });

      await moveItem(owner, { key: first, to: "live" });
      expect(finishNote(await detail(parent))).toBeNull();
      expect(claimInsteadNote(await detail(parent))).toBe(
        `${parent}'s work is in sub-item ${second}; claim that instead.`,
      );

      await moveItem(owner, { key: second, to: "live" });
      const done = await detail(parent);
      expect(done.status).toBe("todo");
      expect(claimInsteadNote(done)).toBeNull();
      expect(finishNote(done)).toContain(`move ${parent} to live`);
      // Finishing it is the last agent's job, not new work to pick up.
      expect(await ready(key)).toEqual([]);

      await moveItem(owner, { key: parent, to: "live" });
      expect(finishNote(await detail(parent))).toBeNull();
    });
  });

  describe("a blocker counts as done when it is live or merged (TT-14)", () => {
    let nextPr = 9000;
    async function blockedPair() {
      const prs = new Map<string, number>();
      const key = await project();
      const blocker = await item(key, { status: "todo" });
      const blocked = await item(key, { status: "todo" });
      await linkItems(owner, { from: blocker, to: blocked, kind: "blocks" });
      const record = (branch: string, state?: "open" | "merged" | "closed") => {
        // PR numbers are unique per repo across the whole file.
        if (!prs.has(branch)) prs.set(branch, (nextPr += 1));
        return recordWork(owner, {
          key: blocker,
          repo: "acme/web",
          branch,
          pr: { number: prs.get(branch) ?? 0 },
          ...(state ? { state } : {}),
        });
      };
      const isBlocked = async () => {
        const ready = (await findWork(database.db, { project: key })).map(
          (entry) => entry.key,
        );
        const view = await detail(blocked);
        const blockedBy = view.blockedBy.map((entry) => entry.key);
        const relation = view.relations.find(
          (entry) => entry.item.key === blocker,
        );
        // find_work, blockedBy and the relation's flag always agree.
        expect(ready.includes(blocked)).toBe(blockedBy.length === 0);
        expect(relation?.done).toBe(blockedBy.length === 0);
        return blockedBy.includes(blocker);
      };
      return { blocker, record, isBlocked };
    }

    it("blocks while the PR is open, even in In Review", async () => {
      const { blocker, record, isBlocked } = await blockedPair();
      await record("feat/open");
      await moveItem(owner, { key: blocker, to: "in_review" });
      expect(await isBlocked()).toBe(true);
    });

    it("unblocks once the PR is merged and the blocker is in In Review", async () => {
      const { blocker, record, isBlocked } = await blockedPair();
      await record("feat/merged");
      await moveItem(owner, { key: blocker, to: "in_pr" });
      await record("feat/merged", "merged");
      // Merged but still in In PR: not done yet.
      expect(await isBlocked()).toBe(true);
      await moveItem(owner, { key: blocker, to: "in_review" });
      expect(await isBlocked()).toBe(false);
    });

    it("keeps blocking while any record is unmerged", async () => {
      const { blocker, record, isBlocked } = await blockedPair();
      await record("feat/a", "merged");
      await record("feat/b");
      await moveItem(owner, { key: blocker, to: "in_review" });
      expect(await isBlocked()).toBe(true);
      await record("feat/b", "merged");
      expect(await isBlocked()).toBe(false);
    });

    it("blocks when the PR was closed without merging", async () => {
      const { blocker, record, isBlocked } = await blockedPair();
      await record("feat/closed", "closed");
      await moveItem(owner, { key: blocker, to: "in_review" });
      expect(await isBlocked()).toBe(true);
    });

    it("blocks in In Review with no work records at all", async () => {
      const { blocker, isBlocked } = await blockedPair();
      await moveItem(owner, { key: blocker, to: "in_review" });
      expect(await isBlocked()).toBe(true);
    });

    it("unblocks once the blocker is live, merged or not", async () => {
      const { blocker, record, isBlocked } = await blockedPair();
      await record("feat/live");
      await moveItem(owner, { key: blocker, to: "live" });
      expect(await isBlocked()).toBe(false);
    });

    it("unblocks when the blocker is canceled", async () => {
      const { blocker, isBlocked } = await blockedPair();
      await holdItem(owner, { key: blocker, kind: "canceled", reason: "no" });
      expect(await isBlocked()).toBe(false);
    });
  });

  it("searches titles, descriptions, comments, questions and keys", async () => {
    const key = await project();
    const byTitle = await item(key, { title: "Payment webhook retries" });
    const byDescription = await item(key, {
      description: "The invoices page is slow to render",
    });
    const byComment = await item(key);
    await addComment(owner, {
      key: byComment,
      body: "Seen with the kubernetes ingress too",
    });
    const byQuestion = await item(key);
    await askQuestions(owner, {
      key: byQuestion,
      questions: ["Should we support webauthn?"],
    });

    const search = async (query: string) =>
      (await searchItems(database.db, { project: key, query })).items.map(
        (entry) => entry.key,
      );
    expect(await search("webhook")).toEqual([byTitle]);
    expect(await search("invoice")).toEqual([byDescription]);
    expect(await search("kubernetes")).toEqual([byComment]);
    expect(await search("webauthn")).toEqual([byQuestion]);
    expect(await search(byDescription)).toEqual([byDescription]);
    expect((await search("pay"))[0]).toBe(byTitle);
  });

  it("searches pasted text with long runs of dashes in it", async () => {
    const key = await project();
    const both = await item(key, { title: "Fix the export, then it is done" });
    const onlyFix = await item(key, { title: "Fix the import" });
    const dashedTitle = await item(key, {
      title: `Cut ${"-".repeat(40)} here`,
    });
    const dashedLink = await item(key, { title: "Linked" });
    await addLink(owner, {
      key: dashedLink,
      url: `https://example.com/${"-".repeat(45)}`,
    });

    const search = async (query: string) =>
      (await searchItems(database.db, { project: key, query })).items
        .map((entry) => entry.key)
        .sort();

    for (const line of [
      "-".repeat(30),
      "-".repeat(40),
      "-".repeat(150),
      "- ".repeat(40),
      `|${"-".repeat(40)}|`,
      "|---".repeat(45) + "|",
      "| --- ".repeat(30) + "|",
      "|:-:".repeat(45) + "|",
      "|-".repeat(60) + "|",
      "+-".repeat(60) + "+",
    ])
      expect(await search(`fix ${line} done`), line).toEqual([both]);

    // Only dashes: no words, so just the plain match on titles and links.
    expect(await search("-".repeat(40))).toEqual([dashedTitle, dashedLink]);
    expect(await search("-".repeat(45))).toEqual([dashedLink]);
    expect(await search("- ".repeat(40))).toEqual([]);
    expect(await search("|---".repeat(45))).toEqual([]);

    // The search syntax keeps working, also next to a run of dashes.
    expect(await search("fix -done")).toEqual([onlyFix]);
    expect(await search('fix -"it is done"')).toEqual([onlyFix]);
    expect(await search(`fix ${"-".repeat(40)} export -import`)).toEqual([
      both,
    ]);
    expect(await search('"fix the import"')).toEqual([onlyFix]);
    expect(await search('"import the fix"')).toEqual([]);
    expect(await search("export OR import")).toEqual([both, onlyFix]);
    expect(await search("--import")).toEqual([onlyFix]);
  });

  it("groups the board by stage and hides old Live items", async () => {
    const key = await project();
    await item(key);
    const shipped = await item(key, { status: "todo" });
    await moveItem(owner, { key: shipped, to: "live" });
    const board = await projectBoard(database.db, key);
    expect(board.groups.map((group) => group.status)).toEqual([
      "backlog",
      "triaged",
      "todo",
      "in_progress",
      "in_pr",
      "in_review",
      "live",
    ]);
    expect(
      board.groups.find((group) => group.status === "live")?.items,
    ).toHaveLength(1);
    const narrow = await projectBoard(
      database.db,
      key,
      {},
      { liveWithinDays: 0 },
    );
    const live = narrow.groups.find((group) => group.status === "live");
    expect(live?.items).toHaveLength(0);
    expect(live?.hidden).toBe(1);
  });
});

describe("ready to deploy (TT-7)", () => {
  /** A ticket in In Review whose records have the given states. */
  async function reviewed(projectKey: string, ...states: string[]) {
    const key = await item(projectKey, { status: "todo" });
    const worker = agent("worker");
    await claimItem(worker, { key, start: true });
    for (const [index, state] of states.entries()) {
      await recordWork(worker, {
        key,
        repo: "acme/web",
        branch: `${key}-${String(index)}`,
        state,
      });
    }
    await moveItem(worker, { key, to: "in_review" });
    return key;
  }
  const ready = async (projectKey: string, readyToDeploy = true) =>
    (
      await searchItems(database.db, { project: projectKey, readyToDeploy })
    ).items
      .map((entry) => entry.key)
      .sort();

  it("lists reviewed tickets whose records are all merged or closed", async () => {
    const key = await project();
    const merged = await reviewed(key, "merged");
    const mixed = await reviewed(key, "merged", "closed");
    const open = await reviewed(key, "merged", "open");
    const closed = await reviewed(key, "closed");
    const none = await reviewed(key);
    const early = await reviewed(key, "merged");
    await moveItem(owner, { key: early, to: "in_progress" });
    const held = await reviewed(key, "merged");
    await holdItem(owner, { key: held, kind: "parked", reason: "later" });

    expect(await ready(key)).toEqual([merged, mixed].sort());
    expect(await ready(key, false)).toEqual([open, closed, none, early].sort());
  });

  it("marks tickets live one by one, refusing any that aren't ready", async () => {
    const key = await project();
    const first = await reviewed(key, "merged");
    const second = await reviewed(key, "merged");
    const open = await reviewed(key, "open");

    const result = await markLive(owner, { keys: [first, open, second] });
    expect(result.moved).toEqual([first, second]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.key).toBe(open);
    expect(result.failed[0]?.reason).toContain("no longer ready");
    expect((await detail(open)).status).toBe("in_review");
    for (const moved of [first, second]) {
      expect(await detail(moved)).toMatchObject({
        status: "live",
        claim: null,
      });
      const timeline = await getTimeline(database.db, moved, {
        include: ["activity"],
      });
      expect(JSON.stringify(timeline)).toContain('"deployed"');
    }
    expect(await ready(key)).toEqual([]);
  });
});

describe("external links", () => {
  const LINEAR =
    "https://linear.app/clubhouse/issue/TASK-260/retry-webhook-deliveries";

  it("adds, retitles, lists, searches and removes links", async () => {
    const key = await project();
    const ticket = await item(key, { title: "Copied from Linear" });

    const added = await addLink(agent("migrator"), {
      key: ticket,
      url: `  ${LINEAR}  `,
    });
    expect(added).toMatchObject({ url: LINEAR, title: null, changed: true });
    // Adding it again is a no-op; with a title it retitles.
    expect(
      (await addLink(agent("migrator"), { key: ticket, url: LINEAR })).changed,
    ).toBe(false);
    const retitled = await addLink(owner, {
      key: ticket,
      url: LINEAR,
      title: "TASK-260 in Linear",
    });
    expect(retitled).toMatchObject({
      title: "TASK-260 in Linear",
      changed: true,
    });
    await addLink(owner, {
      key: ticket,
      url: "https://github.com/acme/web/issues/9",
    });

    const view = await detail(ticket);
    expect(view.links).toEqual([
      expect.objectContaining({
        url: LINEAR,
        title: "TASK-260 in Linear",
        addedBy: "migrator",
      }),
      expect.objectContaining({
        url: "https://github.com/acme/web/issues/9",
        title: null,
        addedBy: "Owner",
      }),
    ]);

    // Found by the Linear key, the whole URL, a URL word or the title.
    for (const query of ["TASK-260", LINEAR, "clubhouse", "Linear"]) {
      const { items: found } = await searchItems(database.db, {
        project: key,
        query,
      });
      expect(
        found.map((i) => i.key),
        query,
      ).toEqual([ticket]);
    }

    const { entries } = await getTimeline(database.db, ticket, {
      include: ["activity"],
    });
    const kinds = entries.flatMap((entry) =>
      entry.type === "activity" ? [entry.kind] : [],
    );
    expect(kinds.filter((kind) => kind === "link_added")).toHaveLength(3);

    await removeLink(owner, { key: ticket, url: LINEAR });
    expect((await detail(ticket)).links.map((link) => link.url)).toEqual([
      "https://github.com/acme/web/issues/9",
    ]);
    await expectRefusal(
      removeLink(owner, { key: ticket, url: LINEAR }),
      "no_change",
    );
    const { items: gone } = await searchItems(database.db, {
      project: key,
      query: "TASK-260",
    });
    expect(gone).toEqual([]);
  });

  it("takes only https URLs, and only from the claimant", async () => {
    const key = await project();
    const ticket = await item(key, { status: "todo" });
    for (const url of [
      "http://linear.app/x",
      "javascript:alert(1)",
      "https://",
      "https://example.com/a b",
      "ftp://example.com",
    ]) {
      await expectRefusal(addLink(owner, { key: ticket, url }), "invalid");
    }
    await claimItem(agent("alice"), { key: ticket, start: true });
    await expectRefusal(
      addLink(agent("bob"), { key: ticket, url: "https://example.com" }),
      "claimed_by_other",
    );
    await addLink(agent("alice"), { key: ticket, url: "https://example.com" });
    await expectRefusal(
      removeLink(agent("bob"), { key: ticket, url: "https://example.com" }),
      "claimed_by_other",
    );
  });
});

describe("a claim's session link (TT-54)", () => {
  const session = "https://claude.ai/code/session_01MadeUpExample";
  const sessionUrl = async (key: string) =>
    (await detail(key)).claim?.sessionUrl;

  async function claimedWithSession() {
    const ticket = await item(await project(), { status: "triaged" });
    await claimItem(agent("alice"), { key: ticket, sessionUrl: session });
    expect(await sessionUrl(ticket)).toBe(session);
    return ticket;
  }

  it("is added, changed and kept when an agent claims its own ticket again", async () => {
    const ticket = await item(await project(), { status: "todo" });
    await claimItem(agent("alice"), { key: ticket });
    expect(await sessionUrl(ticket)).toBeNull();
    const { claim: before } = await detail(ticket);

    await claimItem(agent("alice"), { key: ticket, sessionUrl: session });
    expect(await sessionUrl(ticket)).toBe(session);
    await claimItem(agent("alice"), { key: ticket, start: true });
    expect(await sessionUrl(ticket)).toBe(session);
    await claimItem(agent("alice"), {
      key: ticket,
      sessionUrl: `${session}Two?from=cli&m=0#end`,
    });
    expect(await sessionUrl(ticket)).toBe(`${session}Two`);
    expect((await detail(ticket)).claim?.at).toEqual(before?.at);

    // Moves that keep the claim keep the link.
    await moveItem(agent("alice"), { key: ticket, to: "in_review" });
    expect(await sessionUrl(ticket)).toBe(`${session}Two`);

    // Another agent can't put its own link on the claim.
    await expectRefusal(
      claimItem(agent("bob"), { key: ticket, sessionUrl: session }),
      "claimed_by_other",
    );
    expect(await sessionUrl(ticket)).toBe(`${session}Two`);
  });

  it("takes only the address of a session on claude.ai", async () => {
    const ticket = await item(await project(), { status: "todo" });
    for (const url of [
      "",
      "session_01MadeUpExample",
      "javascript:alert(1)//https://claude.ai/code/session_1",
      "http://claude.ai/code/session_1",
      "https://claude.ai",
      "https://claude.ai/code",
      "https://claude.ai/code/",
      "https://claude.ai/code?q=do-something",
      "https://claude.ai/chat/session_1",
      "https://claude.ai/code/../chat/session_1",
      "https://claude.ai/code/%2e%2e/chat",
      "https://claude.ai/code/..%2fchat",
      "https://claude.ai/code/session_1/more",
      "https://claude.ai:8443/code/session_1",
      "https://user:pass@claude.ai/code/session_1",
      "https://claude.ai@example.com/code/session_1",
      "https://claude.ai.example.com/code/session_1",
      "https://example.com/https://claude.ai/code/session_1",
      "https://www.claude.ai/code/session_1",
    ]) {
      await expectRefusal(
        claimItem(agent("alice"), { key: ticket, sessionUrl: url }),
        "invalid",
        /https:\/\/claude\.ai\/code\//,
      );
    }
    expect((await detail(ticket)).claim).toBeNull();
  });

  it("goes with the claim, however the claim ends", async () => {
    const endings: ((key: string) => Promise<unknown>)[] = [
      (key) => releaseItem(agent("alice"), { key }),
      (key) => releaseItem(owner, { key }),
      (key) => releaseItem(agent("bob"), { key, force: true, note: "asked" }),
      (key) => moveItem(agent("alice"), { key, to: "live" }),
      (key) =>
        holdItem(agent("alice"), { key, kind: "parked", reason: "waiting" }),
      (key) => holdItem(owner, { key, kind: "canceled", reason: "not needed" }),
      (key) => updateItem(owner, { key, owner: true }),
      (key) => triageItem(owner, { key, owner: true }),
    ];
    for (const end of endings) {
      const ticket = await claimedWithSession();
      await end(ticket);
      expect((await detail(ticket)).claim, end.toString()).toBeNull();
      const [row] = await database.db
        .select({ url: items.claimSessionUrl })
        .from(items)
        .where(eq(items.id, (await detail(ticket)).id));
      expect(row?.url, end.toString()).toBeNull();
    }

    // Claiming by moving starts without one too.
    const ticket = await claimedWithSession();
    await releaseItem(agent("alice"), { key: ticket });
    await moveItem(agent("bob"), { key: ticket, to: "in_progress" });
    expect((await detail(ticket)).claim).toMatchObject({
      agent: "bob",
      sessionUrl: null,
    });
  });

  it("isn't left behind by the app version before it, during a rollout", async () => {
    // That version writes only the columns it knows.
    const oldVersion = (
      id: string,
      claim: { claimedBy: string; claimedAt: Date } | null,
    ) =>
      database.db
        .update(items)
        .set(claim ?? { claimedBy: null, claimedAt: null })
        .where(eq(items.id, id));

    const ticket = await claimedWithSession();
    const { id } = await detail(ticket);
    await oldVersion(id, null);
    expect((await detail(ticket)).claim).toBeNull();
    await oldVersion(id, {
      claimedBy: "bob",
      claimedAt: new Date(Date.now() + 1000),
    });
    expect((await detail(ticket)).claim).toMatchObject({
      agent: "bob",
      sessionUrl: null,
    });
  });
});

describe("events", () => {
  it("notifies listeners on commit and not on rollback", async () => {
    const key = await project();
    const received: string[] = [];
    const listener = await database.sql.listen("tracker_events", (payload) => {
      received.push(payload);
    });
    try {
      const ticket = await item(key);
      await expectRefusal(
        moveItem(owner, { key: ticket, to: "backlog" }),
        "no_change",
      );
      await moveItem(owner, { key: ticket, to: "todo" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const events = received.map(
        (payload) =>
          JSON.parse(payload) as {
            type: string;
            itemKey?: string;
            change?: string;
          },
      );
      expect(events).toContainEqual({
        type: "item",
        projectKey: key,
        itemKey: ticket,
        change: "created",
      });
      expect(events).toContainEqual({
        type: "item",
        projectKey: key,
        itemKey: ticket,
        change: "moved",
      });
      expect(events.filter((event) => event.change === "moved")).toHaveLength(
        1,
      );
    } finally {
      await listener.unlisten();
    }
  });
});

describe("projects ordered by rank (TT-34)", () => {
  const offered = async (key: string) =>
    (await findWork(database.db, { project: key })).map((entry) => entry.key);

  it("start in find_work's order and then follow the owner's", async () => {
    const key = await project();
    const low = await item(key, { status: "todo", priority: "low" });
    const none = await item(key, { status: "todo" });
    const urgent = await item(key, { status: "todo", priority: "urgent" });
    const raw = await item(key);
    const before = await offered(key);
    expect(before).toEqual([urgent, low, none]);
    await expectRefusal(
      rankItem(owner, { key: low, before: urgent }),
      "invalid",
      /by priority/,
    );

    await updateProject({ key, ordering: "rank" });
    expect(await offered(key)).toEqual(before);

    await rankItem(owner, { key: none, before: urgent });
    expect(await offered(key)).toEqual([none, urgent, low]);
    await rankItem(owner, { key: none, after: urgent });
    expect(await offered(key)).toEqual([urgent, none, low]);
    await rankItem(owner, { key: urgent, after: low });
    const order = [none, low, urgent];
    expect(await offered(key)).toEqual(order);
    expect(
      (await searchItems(database.db, { project: key })).items.map(
        (entry) => entry.key,
      ),
    ).toEqual([none, low, urgent, raw]);

    // The board, with each ticket's number in its stage.
    const board = await projectBoard(database.db, key);
    const todo = board.groups.find((group) => group.status === "todo");
    expect(todo?.items.map((entry) => [entry.key, entry.rank])).toEqual(
      order.map((entry, index) => [entry, index + 1]),
    );
    expect(board.order).toHaveLength(4);
    // Previous and next on a ticket's page step through the same order.
    expect(await itemNeighbours(database.db, low)).toEqual({
      previous: none,
      next: urgent,
    });
    expect((await detail(raw)).rank).toBe(1);

    // New ones go to the bottom, whatever their priority.
    const fresh = await item(key, { status: "todo", priority: "urgent" });
    expect(await offered(key)).toEqual([...order, fresh]);

    // Back to priority: every priority is still there, and so is the order.
    await updateProject({ key, ordering: "priority" });
    expect(await offered(key)).toEqual([urgent, fresh, low, none]);
    expect((await detail(low)).rank).toBeNull();
    const later = await item(key, { status: "todo", priority: "high" });
    await updateProject({ key, ordering: "rank" });
    expect(await offered(key)).toEqual([...order, fresh, later]);
  });

  it("keep a ticket's place when it changes stage or is held", async () => {
    const key = await project();
    await updateProject({ key, ordering: "rank" });
    const [a, b, c] = [
      await item(key, { status: "todo" }),
      await item(key, { status: "todo" }),
      await item(key, { status: "todo" }),
    ];
    await moveItem(owner, { key: b, to: "in_progress" });
    expect(await offered(key)).toEqual([a, c]);
    // Ranked in between while it is away.
    await rankItem(owner, { key: c, before: a });
    await moveItem(owner, { key: b, to: "todo" });
    expect(await offered(key)).toEqual([c, a, b]);
    await holdItem(owner, { key: a, kind: "parked", reason: "waiting" });
    expect((await detail(a)).rank).toBeNull();
    expect((await detail(b)).rank).toBe(2);
    await liftHold(owner, { key: a });
    expect(await offered(key)).toEqual([c, a, b]);
  });

  it("never run out of room, also when ranked at the same time", async () => {
    const key = await project();
    await updateProject({ key, ordering: "rank" });
    const keys: string[] = [];
    for (let index = 0; index < 5; index += 1)
      keys.push(await item(key, { status: "todo" }));
    const [first = "", , , fourth = "", fifth = ""] = keys;
    // Each goes right below the first, over and over.
    for (let index = 0; index < 40; index += 1) {
      await rankItem(owner, {
        key: index % 2 ? fourth : fifth,
        after: first,
      });
    }
    expect((await offered(key)).slice(0, 3)).toEqual([first, fourth, fifth]);
    await Promise.all(
      keys
        .slice(1)
        .map((other) => rankItem(owner, { key: other, before: first })),
    );
    const order = await offered(key);
    expect(order).toHaveLength(5);
    expect(order.at(-1)).toBe(first);
  });

  it("rank claimed tickets without editing them, and record it", async () => {
    const key = await project();
    await updateProject({ key, ordering: "rank" });
    const one = await item(key, { status: "todo" });
    const two = await item(key, { status: "todo" });
    await claimItem(agent("worker"), { key: two });
    const { revision } = await detail(two);
    expect(await rankItem(agent("lead"), { key: two, before: one })).toEqual({
      key: two,
      projectKey: key,
      changed: true,
    });
    expect(
      (await rankItem(agent("lead"), { key: two, before: one })).changed,
    ).toBe(false);
    expect((await detail(two)).revision).toBe(revision);
    const history = await getTimeline(database.db, two, {
      include: ["activity"],
    });
    expect(
      history.entries.filter(
        (entry) => entry.type === "activity" && entry.kind === "ranked",
      ),
    ).toEqual([expect.objectContaining({ data: { before: one } })]);

    const elsewhere = await item(await project());
    for (const input of [
      { key: two },
      { key: two, before: one, after: one },
      { key: two, before: two },
      { key: two, before: elsewhere },
    ]) {
      await expectRefusal(rankItem(owner, input), "invalid");
    }
  });

  it("only break ties when find_work spans projects", async () => {
    const ranked = await project();
    const plain = await project();
    const create = (key: string, priority: string) =>
      item(key, { status: "todo", priority });
    const old = await create(ranked, "medium");
    const middle = await create(plain, "medium");
    const recent = await create(ranked, "medium");
    const urgent = await create(plain, "urgent");
    const low = await create(ranked, "low");
    await updateProject({ key: ranked, ordering: "rank" });
    await rankItem(owner, { key: low, before: old });
    await rankItem(owner, { key: recent, before: old });
    const all = (await findWork(database.db, { limit: 50 }))
      .map((entry) => entry.key)
      .filter((key) => key.startsWith(ranked) || key.startsWith(plain));
    expect(all).toEqual([urgent, recent, old, middle, low]);
  });
});
