import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  claimItem,
  createItem,
  holdItem,
  triageItem,
  updateItem,
} from "@/server/domain/items";
import { createProject, updateProject } from "@/server/domain/projects";
import { rankItem } from "@/server/domain/ranking";
import { linkItems } from "@/server/domain/relations";
import { recordWork } from "@/server/domain/work";
import { agent, expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

/**
 * Two calls that are each fine alone, but together make a loop. Each test
 * holds a row that the first call only needs once its check has passed, and
 * lets go when both calls are waiting: without a lock around the check, both
 * have passed it by then.
 */
const database = setupTestDatabase();

async function tickets(project: string): Promise<[string, string, string]> {
  await createProject({ key: project, name: project });
  const create = async () =>
    (await createItem(owner, { project, title: "Ticket", type: "bug" })).key;
  return [await create(), await create(), await create()];
}

const work = (
  key: string,
  branch: string,
  stackedOn?: string,
  by = "fixer-1",
) =>
  recordWork(agent(by), {
    key,
    repo: "acme/web",
    branch,
    ...(stackedOn ? { stackedOn } : {}),
  });

/** Waits until this many queries on the test's database wait for a lock. */
async function untilWaiting(count: number) {
  await expect
    .poll(
      async () => {
        const [row] = await database.sql<{ count: number }[]>`
          select count(*)::int as count from pg_stat_activity
          where wait_event_type = 'Lock' and datname = current_database()`;
        return row?.count;
      },
      { timeout: 10_000, interval: 10 },
    )
    .toBe(count);
}

/** Starts `first`, then `second`, while `lockRow` holds a row `first` needs. */
async function together(
  lockRow: (sql: postgres.TransactionSql) => Promise<unknown>,
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
) {
  const holder = postgres(database.url, { max: 1 });
  const calls: Promise<unknown>[] = [];
  try {
    await holder.begin(async (sql) => {
      await lockRow(sql);
      for (const call of [first, second]) {
        const started = call();
        started.catch(() => undefined); // The test looks at it later.
        calls.push(started);
        await untilWaiting(calls.length);
      }
    });
  } finally {
    await holder.end();
  }
  const [one, two] = await Promise.allSettled(calls);
  if (!one || !two) throw new Error("both calls should have started");
  return { one, two };
}

/** The refusal goes through expectRefusal, so a database error fails it. */
const outcome = (result: PromiseSettledResult<unknown>) =>
  result.status === "fulfilled"
    ? Promise.resolve(result.value)
    : Promise.reject(result.reason as Error);

const lockTicket = (key: string) => (sql: postgres.TransactionSql) => {
  const [project = "", number = ""] = key.split("-");
  return sql`
    select 1 from items where number = ${Number(number)}
    and project_id = (select id from projects where key = ${project})
    for update`;
};

const lockProject = (key: string) => (sql: postgres.TransactionSql) =>
  sql`select 1 from projects where key = ${key} for update`;

describe("two calls at the same time", () => {
  it("can't make a stack circular, across three tickets (TT-45)", async () => {
    const [one, two, three] = await tickets("STACK");
    await work(one, "a");
    await work(two, "b");
    await work(three, "c");
    await work(one, "a", "c");

    const result = await together(
      (sql) => sql`select 1 from work_records where branch = 'a' for update`,
      () => work(two, "b", "a"),
      () => work(three, "c", "b"),
    );

    await outcome(result.one);
    await expectRefusal(outcome(result.two), "invalid", /stack circular/);
    const stacks = await database.sql`
      select record.branch, base.branch as base from work_records record
      left join work_records base on base.id = record.stacked_on_id
      order by record.branch`;
    expect([...stacks]).toEqual([
      { branch: "a", base: "c" },
      { branch: "b", base: "a" },
      { branch: "c", base: null },
    ]);
  });

  it("record one new branch on two tickets, then its state (TT-75)", async () => {
    const [one, two] = await tickets("SHARE");
    await claimItem(agent("fixer-1"), { key: one });
    await claimItem(agent("fixer-2"), { key: two });

    const added = await together(
      lockTicket(one),
      () => work(one, "shared"),
      () => work(two, "shared", undefined, "fixer-2"),
    );
    expect(await outcome(added.one)).toMatchObject({ key: one, created: true });
    expect(await outcome(added.two)).toMatchObject({ key: two, created: true });

    // Each locks both tickets, starting from the other one.
    const state = (key: string, by: string, to: string) =>
      recordWork(agent(by), {
        key,
        repo: "acme/web",
        branch: "shared",
        state: to,
      });
    const set = await together(
      lockTicket(two),
      () => state(one, "fixer-1", "closed"),
      () => state(two, "fixer-2", "merged"),
    );
    await outcome(set.one);
    await outcome(set.two);

    const records = await database.sql`
      select record.state, item.number from work_records record
      join work_record_items link on link.work_record_id = record.id
      join items item on item.id = link.item_id
      where record.branch = 'shared' order by item.number`;
    expect([...records]).toEqual([
      { state: "merged", number: 1 },
      { state: "merged", number: 2 },
    ]);
  });

  it("can't make two tickets block each other (TT-46)", async () => {
    const [one, two] = await tickets("BLOCK");

    const result = await together(
      lockTicket(one),
      () => linkItems(owner, { from: one, to: two, kind: "blocks" }),
      () => linkItems(owner, { from: two, to: one, kind: "blocks" }),
    );

    await outcome(result.one);
    await expectRefusal(
      outcome(result.two),
      "conflict",
      /BLOCK-1 already blocks BLOCK-2/,
    );
    const links = await database.sql`
      select source.number as from, target.number as to
      from item_relations relation
      join items source on source.id = relation.from_item_id
      join items target on target.id = relation.to_item_id`;
    expect([...links]).toEqual([{ from: 1, to: 2 }]);
  });

  it("can't make three tickets block each other in a loop (TT-49)", async () => {
    const [one, two, three] = await tickets("LOOP");
    await linkItems(owner, { from: one, to: two, kind: "blocks" });

    const result = await together(
      lockTicket(three),
      () => linkItems(owner, { from: two, to: three, kind: "blocks" }),
      () => linkItems(owner, { from: three, to: one, kind: "blocks" }),
    );

    await outcome(result.one);
    await expectRefusal(
      outcome(result.two),
      "conflict",
      /LOOP-1 → LOOP-2 → LOOP-3/,
    );
    const links = await database.sql`
      select source.number as from, target.number as to
      from item_relations relation
      join items source on source.id = relation.from_item_id
      join items target on target.id = relation.to_item_id
      join projects project on project.id = source.project_id
      where project.key = 'LOOP' order by source.number`;
    expect([...links]).toEqual([
      { from: 1, to: 2 },
      { from: 2, to: 3 },
    ]);
  });

  it("can't cancel two tickets as duplicates of each other (TT-50)", async () => {
    const [one, two] = await tickets("DUP");
    const cancel = (key: string, duplicateOf: string) =>
      holdItem(owner, { key, kind: "canceled", reason: "Same", duplicateOf });

    const result = await together(
      lockTicket(one),
      () => cancel(one, two),
      () => cancel(two, one),
    );

    await outcome(result.one);
    await expectRefusal(
      outcome(result.two),
      "conflict",
      /DUP-1 is already canceled as a duplicate of DUP-2/,
    );
    const holds = await database.sql`
      select item.number, item.hold_kind as hold from items item
      join projects project on project.id = item.project_id
      where project.key = 'DUP' order by item.number`;
    expect([...holds]).toEqual([
      { number: 1, hold: "canceled" },
      { number: 2, hold: null },
      { number: 3, hold: null },
    ]);
  });

  it("can't make a ticket its own ancestor, across three tickets (TT-47)", async () => {
    const [one, two, three] = await tickets("PARENT");
    await updateItem(owner, { key: one, parent: three });

    const result = await together(
      lockTicket(one),
      () => updateItem(owner, { key: two, parent: one }),
      () => updateItem(owner, { key: three, parent: two }),
    );

    await outcome(result.one);
    await expectRefusal(outcome(result.two), "invalid", /its own ancestor/);
    const parents = await database.sql`
      select child.number, parent.number as parent from items child
      join projects project on project.id = child.project_id
      left join items parent on parent.id = child.parent_id
      where project.key = 'PARENT' order by child.number`;
    expect([...parents]).toEqual([
      { number: 1, parent: 3 },
      { number: 2, parent: 1 },
      { number: 3, parent: null },
    ]);
  });

  // Both calls need the parent's row and the project's. The project is held,
  // so each has taken what it locks first by the time both are waiting.
  it("can create a sub-item while its parent is ranked (TT-48)", async () => {
    const [one, two] = await tickets("RANK");
    await updateProject({ key: "RANK", ordering: "rank" });

    const result = await together(
      lockProject("RANK"),
      () =>
        createItem(owner, {
          project: "RANK",
          title: "Sub-item",
          type: "bug",
          parent: one,
        }),
      () => rankItem(owner, { key: one, after: two }),
    );

    await outcome(result.one);
    await outcome(result.two);
    const order = await database.sql`
      select child.number, parent.number as parent from items child
      join projects project on project.id = child.project_id
      left join items parent on parent.id = child.parent_id
      where project.key = 'RANK' order by child.rank`;
    expect([...order]).toEqual([
      { number: 2, parent: null },
      { number: 1, parent: null },
      { number: 3, parent: null },
      { number: 4, parent: 1 },
    ]);
  });

  it("can create a sub-item while its parent is split up (TT-48)", async () => {
    const [one] = await tickets("SPLIT");

    const result = await together(
      lockProject("SPLIT"),
      () =>
        createItem(owner, {
          project: "SPLIT",
          title: "Sub-item",
          type: "bug",
          parent: one,
        }),
      () => triageItem(owner, { key: one, subItems: [{ title: "Split off" }] }),
    );

    await outcome(result.one);
    await outcome(result.two);
    const children = await database.sql`
      select child.number, child.title from items child
      join items parent on parent.id = child.parent_id
      join projects project on project.id = child.project_id
      where project.key = 'SPLIT' order by child.number`;
    expect([...children]).toEqual([
      { number: 4, title: "Sub-item" },
      { number: 5, title: "Split off" },
    ]);
  });
});
