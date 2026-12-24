import { describe, expect, it } from "vitest";
import { postProgress } from "@/server/domain/comments";
import { claimItem, createItem, moveItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import {
  findWork,
  getItemDetail,
  getTimeline,
  myWork,
  projectBoard,
  searchItems,
} from "@/server/domain/queries";
import { markLive } from "@/server/domain/ready-to-deploy";
import { linkItems } from "@/server/domain/relations";
import { getStack, recordWork, removeWork } from "@/server/domain/work";
import { agent, expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

/** TT-75: one branch, with its PR, on every ticket it finishes. */
const database = setupTestDatabase();

const builder = agent("builder");
const other = agent("other");

/** A project of its own with this many tickets in todo. */
async function tickets(project: string, count: number) {
  await createProject({ key: project, name: project });
  const keys: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const { key } = await createItem(owner, {
      project,
      title: `Ticket ${String(n + 1)}`,
      type: "bug",
      status: "todo",
    });
    keys.push(key);
  }
  return keys as [string, string, string, string];
}

const detail = (key: string) => getItemDetail(database.db, key, owner);
const branchOf = (project: string) => ({
  repo: `acme/${project.toLowerCase()}`,
  branch: "fix/all",
});

/** Who got a new updatedAt since `run` started. */
async function changedBy(project: string, run: () => Promise<unknown>) {
  const [row] = await database.sql<{ now: string }[]>`
    select to_json(clock_timestamp())#>>'{}' as now`;
  await run();
  const { items } = await searchItems(database.db, {
    project,
    updatedSince: new Date(row?.now ?? "").toISOString(),
  });
  return items.map((item) => item.key).sort();
}

/** The tickets whose open pages are told to refresh while `run` runs. */
async function refreshedBy(run: () => Promise<unknown>) {
  const events: { type: string; itemKey?: string }[] = [];
  const listener = await database.sql.listen("tracker_events", (payload) => {
    events.push(JSON.parse(payload) as { type: string });
  });
  await run();
  // Notifications arrive in order, so everything of `run` came before this.
  await database.sql`select pg_notify('tracker_events', '{"type":"end"}')`;
  await expect.poll(() => events.at(-1)?.type).toBe("end");
  await listener.unlisten();
  return events.flatMap((event) => event.itemKey ?? []).sort();
}

describe("a branch on several tickets", () => {
  it("has one PR and one state, from the first record to live", async () => {
    const [one, two, three, blocked] = await tickets("SHIP", 4);
    const branch = branchOf("SHIP");
    for (const key of [one, two, three])
      await claimItem(builder, { key, start: true });
    await linkItems(owner, { from: two, to: blocked, kind: "blocks" });

    const pr = {
      number: 71,
      url: "https://example.com/pr/71",
      title: "Fix all three",
    };
    await recordWork(builder, { key: one, ...branch, pr });
    // Adding it needs only the branch: the PR and state come with it.
    expect(await recordWork(builder, { key: two, ...branch })).toMatchObject({
      key: two,
      ref: "acme/ship#71",
      created: true,
    });
    await recordWork(builder, { key: three, ...branch, pr });

    for (const [key, alsoOn] of [
      [one, [two, three]],
      [two, [one, three]],
      [three, [one, two]],
    ] as const) {
      const view = await detail(key);
      expect(view.workRecords).toEqual([
        expect.objectContaining({
          ref: "acme/ship#71",
          prTitle: "Fix all three",
          state: "open",
          alsoOn,
        }),
      ]);
      expect(view.work).toHaveLength(1);
    }
    expect(
      (await myWork(database.db, "builder")).map((item) => item.work[0]?.ref),
    ).toEqual(["acme/ship#71", "acme/ship#71", "acme/ship#71"]);

    // Repeating a call changes nothing, on any ticket.
    const repeat = async () => {
      for (const key of [one, two, three]) {
        const result = await recordWork(builder, { key, ...branch, pr });
        expect(result.created).toBe(false);
      }
    };
    expect(await changedBy("SHIP", repeat)).toEqual([]);
    expect(await refreshedBy(repeat)).toEqual([]);

    // Progress belongs to the ticket it was posted on, and names the PR there.
    const posted = await postProgress(builder, { key: three, body: "CI ran." });
    expect(posted.workRef).toBe("acme/ship#71");
    expect((await detail(three)).workRecords[0]?.latestProgress?.body).toBe(
      "CI ran.",
    );
    expect((await detail(one)).workRecords[0]?.latestProgress).toBeNull();

    for (const key of [one, two, three])
      await moveItem(builder, { key, to: "in_review" });
    const ready = async () =>
      (
        await searchItems(database.db, { project: "SHIP", readyToDeploy: true })
      ).items
        .map((item) => item.key)
        .sort();
    const offered = async () =>
      (await findWork(database.db, { project: "SHIP" })).map(({ key }) => key);
    expect(await ready()).toEqual([]);
    expect(await offered()).toEqual([]);

    // Any agent may set the state, through any of the tickets.
    let refreshed: string[] = [];
    const changed = await changedBy("SHIP", async () => {
      refreshed = await refreshedBy(() =>
        recordWork(other, { key: two, ...branch, state: "merged" }),
      );
    });
    expect(changed).toEqual([one, two, three]);
    expect(refreshed).toEqual([one, two, three]);
    for (const key of [one, two, three]) {
      expect((await detail(key)).workRecords[0]?.state).toBe("merged");
      const { entries } = await getTimeline(database.db, key, {
        include: ["activity"],
      });
      expect(entries[0]).toMatchObject({
        kind: "work_updated",
        actor: "other",
        data: { changes: { state: { from: "open", to: "merged" } } },
      });
    }
    expect(await ready()).toEqual([one, two, three]);
    expect(await offered()).toEqual([blocked]);
    expect((await detail(blocked)).blockedBy).toEqual([]);
    const board = await projectBoard(database.db, "SHIP", {});
    expect(JSON.stringify(board).match(/acme\/ship#71/g)).toHaveLength(3);

    // Every record of a ticket counts, not only the shared one.
    await recordWork(builder, { key: two, ...branch, branch: "fix/more" });
    expect(await ready()).toEqual([one, three]);
    expect(await offered()).toEqual([]);
    await recordWork(builder, {
      key: two,
      ...branch,
      branch: "fix/more",
      state: "closed",
    });
    expect(await ready()).toEqual([one, two, three]);
    expect(await offered()).toEqual([]);

    expect(await markLive(owner, { keys: [one, two, three] })).toEqual({
      moved: [one, two, three],
      failed: [],
    });
  });

  it("is once in its stack, which still can't be circular", async () => {
    const [one, two, three] = await tickets("STACK", 3);
    const { repo } = branchOf("STACK");
    await recordWork(builder, { key: one, repo, branch: "base" });
    await recordWork(builder, { key: two, repo, branch: "base" });
    await recordWork(builder, {
      key: two,
      repo,
      branch: "top",
      stackedOn: "base",
    });
    await recordWork(builder, { key: three, repo, branch: "top" });

    const { nodes } = await getStack(database.db, { repo, ref: "top" });
    expect(
      nodes.map((node) => [node.branch, node.items.map(({ key }) => key)]),
    ).toEqual([
      ["base", [one, two]],
      ["top", [two, three]],
    ]);
    expect((await detail(three)).workRecords[0]?.stackedOn).toMatchObject({
      ref: `${repo}:base`,
      itemKeys: [one, two],
    });
    expect((await detail(one)).workRecords[0]?.stackedBy).toEqual([
      expect.objectContaining({ ref: `${repo}:top`, itemKeys: [two, three] }),
    ]);
    await expectRefusal(
      recordWork(builder, { key: one, repo, branch: "base", stackedOn: "top" }),
      "invalid",
      /circular/,
    );
  });

  it("keeps to the claims of every ticket that would change", async () => {
    const [mine, theirs, free] = await tickets("CLAIM", 3);
    const branch = branchOf("CLAIM");
    await claimItem(other, { key: theirs, start: true });
    await claimItem(builder, { key: mine, start: true });
    await recordWork(other, { key: theirs, ...branch, pr: { number: 5 } });
    await recordWork(owner, { key: free, repo: branch.repo, branch: "base" });

    // Adding the branch to my own ticket changes nothing on theirs, also when
    // I name the PR it already has.
    await recordWork(builder, { key: mine, ...branch, pr: { number: 5 } });
    // Their ticket isn't mine to add a branch to.
    await expectRefusal(
      recordWork(builder, { key: theirs, repo: branch.repo, branch: "base" }),
      "claimed_by_other",
    );

    for (const change of [
      { pr: { number: 6 } },
      { pr: { number: 5, title: "Another title" } },
      { stackedOn: "base" },
      { stackedOn: "base", state: "merged" },
    ]) {
      await expectRefusal(
        recordWork(builder, { key: mine, ...branch, ...change }),
        "claimed_by_other",
        new RegExp(`also on ${theirs}, which is claimed by other`),
      );
    }
    // Adding it together with such a change is refused as a whole.
    await expectRefusal(
      recordWork(builder, { key: free, ...branch, pr: { number: 6 } }),
      "claimed_by_other",
    );
    expect((await detail(theirs)).workRecords).toEqual([
      expect.objectContaining({ prNumber: 5, state: "open", stackedOn: null }),
    ]);
    expect((await detail(free)).workRecords).toHaveLength(1);

    await recordWork(builder, { key: mine, ...branch, state: "closed" });
    expect((await detail(theirs)).workRecords[0]?.state).toBe("closed");
    // The owner may change everything.
    await recordWork(owner, { key: mine, ...branch, pr: { number: 6 } });
    expect((await detail(theirs)).workRecords[0]?.prNumber).toBe(6);
  });

  it("can be taken off a wrong ticket, also the first one", async () => {
    const [wrong, right, later] = await tickets("BACK", 3);
    const branch = branchOf("BACK");
    await recordWork(builder, { key: wrong, ...branch, pr: { number: 9 } });
    await recordWork(builder, {
      key: wrong,
      repo: branch.repo,
      branch: "top",
      stackedOn: "#9",
    });

    // The only ticket keeps it, so the PR can't get lost.
    await expectRefusal(
      removeWork(builder, { key: wrong, ...branch }),
      "conflict",
      new RegExp(`${wrong} is the only ticket`),
    );
    await recordWork(builder, { key: right, ...branch });
    await recordWork(builder, { key: later, ...branch });

    await claimItem(other, { key: wrong });
    await expectRefusal(
      removeWork(builder, { key: wrong, ...branch }),
      "claimed_by_other",
    );
    // The repo matches in any case, as everywhere.
    const remove = () =>
      removeWork(other, { key: wrong, ...branch, repo: "ACME/Back" });
    expect(await changedBy("BACK", remove)).toEqual([wrong, right, later]);
    await expectRefusal(remove(), "no_change", /isn't recorded on BACK-1/);

    expect(
      (await detail(wrong)).workRecords.map((record) => record.branch),
    ).toEqual(["top"]);
    expect((await detail(right)).workRecords).toEqual([
      expect.objectContaining({ prNumber: 9, alsoOn: [later] }),
    ]);
    const { nodes } = await getStack(database.db, {
      repo: branch.repo,
      ref: "#9",
    });
    expect(
      nodes.map((node) => [node.branch, node.items.map(({ key }) => key)]),
    ).toEqual([
      ["fix/all", [right, later]],
      ["top", [wrong]],
    ]);

    await removeWork(builder, { key: later, ...branch });
    expect((await detail(right)).workRecords[0]?.alsoOn).toEqual([]);
    const { entries } = await getTimeline(database.db, later, {
      include: ["activity"],
    });
    expect(entries[0]).toMatchObject({
      kind: "work_removed",
      data: { ref: "acme/back#9" },
    });
  });
});
