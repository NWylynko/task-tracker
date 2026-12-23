/**
 * TT-32 spike (never merged): the models' findings against the real service
 * code and Postgres. Copy to tests/integration/ to run it. It prints rather
 * than asserts, because the races are the bugs. Results go to $TT32_OUT.
 */
import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import postgres from "postgres";
import { createItem, updateItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { linkItems } from "@/server/domain/relations";
import { recordWork, getStack } from "@/server/domain/work";
import { agent, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

const out = (...a: unknown[]) =>
  appendFileSync(
    process.env.TT32_OUT ?? "tt32-result.txt",
    a
      .map((x) => (typeof x === "string" ? x : JSON.stringify(x, null, 1)))
      .join(" ") + "\n",
  );
const database = setupTestDatabase();
let n = 0;
async function three() {
  n += 1;
  const key = `Z${n}X`;
  await createProject({ key, name: key, repos: ["acme/web"] });
  const keys: string[] = [];
  for (let i = 0; i < 3; i++)
    keys.push(
      (await createItem(owner, { project: key, title: "x", type: "bug" })).key,
    );
  return keys as [string, string, string];
}
const settle = (ps: Promise<unknown>[]) =>
  Promise.allSettled(ps).then((rs) =>
    rs.map((r) =>
      r.status === "fulfilled"
        ? "ok"
        : String((r.reason as any).code ?? (r.reason as any).cause?.code) +
          " " +
          String((r.reason as any).cause?.message ?? r.reason),
    ),
  );

/** Waits until `count` backends wait on a lock. */
async function waiting(sql: postgres.Sql, count: number) {
  for (let i = 0; i < 400; i++) {
    const [r] =
      await sql`select count(*)::int as c from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`;
    if (r!.c >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("never blocked");
}
const work = (key: string, branch: string, stackedOn?: string) =>
  recordWork(agent(`agent-${branch}`), {
    key,
    repo: "acme/web",
    branch,
    ...(stackedOn ? { stackedOn } : {}),
  });
const edges = async () =>
  Object.fromEntries(
    (
      await database.sql`select w.branch, b.branch as on from work_records w left join work_records b on b.id = w.stacked_on_id`
    ).map((r) => [r.branch, r.on]),
  );

it("stack: forced order", async () => {
  // existing a -> c. Hold record a's row so that b's UPDATE (FK on a) waits after its check.
  const [k1, k2, k3] = await three();
  await work(k1, "a");
  await work(k2, "b");
  await work(k3, "c");
  await work(k1, "a", "c");
  const ctl = postgres(database.url, { max: 1 });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const held = ctl.begin(async (tx) => {
    await tx`select 1 from work_records where branch = 'a' for update`;
    await gate;
  });
  await new Promise((r) => setTimeout(r, 100));
  const first = work(k2, "b", "a"); // passes its check, then waits for a
  await waiting(database.sql, 1);
  const second = work(k3, "c", "b"); // b has no base yet: passes, waits for b
  await waiting(database.sql, 2);
  release();
  await held;
  out("FORCED STACK", await settle([first, second]), await edges());
  out(
    "get_stack",
    (await getStack(database.db, { repo: "acme/web", ref: "a" })).nodes.map(
      (x) => `${x.ref}@${x.depth} on ${x.stackedOn}`,
    ),
  );
  await ctl.end();
});

it("natural races, no forcing", async () => {
  let stack = 0,
    parent = 0,
    mutual = 0;
  const errors: Record<string, number> = {};
  const tally = (rs: string[]) =>
    rs.forEach((r) => (errors[r] = (errors[r] ?? 0) + 1));
  const N = 40;
  for (let i = 0; i < N; i++) {
    const [k1, k2, k3] = await three();
    const [a, b, c] = [`a${i}`, `b${i}`, `c${i}`];
    await work(k1, a);
    await work(k2, b);
    await work(k3, c);
    await work(k1, a, c);
    tally(
      (await settle([work(k2, b, a), work(k3, c, b)])).map((s) => "stack " + s),
    );
    const e = await edges();
    if (e[b] === a && e[c] === b) stack++;
    await updateItem(owner, { key: k1, parent: k3 });
    tally(
      (
        await settle([
          updateItem(owner, { key: k2, parent: k1 }),
          updateItem(owner, { key: k3, parent: k2 }),
        ])
      ).map((s) => "parent " + s.replace(/\d+/g, "#")),
    );
    const [p] =
      await database.sql`select count(*)::int as c from items i join projects p on p.id = i.project_id where p.key = ${k1.split("-")[0]!} and i.parent_id is not null`;
    if (p!.c === 3) parent++;
    tally(
      (
        await settle([
          linkItems(owner, { from: k1, to: k2, kind: "blocks" }),
          linkItems(owner, { from: k2, to: k1, kind: "blocks" }),
        ])
      ).map((s) => "blocks " + s.replace(/Z\d+X/g, "Z")),
    );
    const [m] =
      await database.sql`select count(*)::int as c from item_relations r join items i on i.id = r.from_item_id join projects p on p.id = i.project_id where p.key = ${k1.split("-")[0]!} and r.kind='blocks'`;
    if (m!.c === 2) mutual++;
  }
  out("NATURAL of", N, { stack, parent, mutual }, errors);
  expect(true).toBe(true);
}, 100_000);
