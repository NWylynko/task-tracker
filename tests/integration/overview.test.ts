import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { addComment, postProgress } from "@/server/domain/comments";
import {
  claimItem,
  createItem,
  holdItem,
  moveItem,
  releaseItem,
  updateItem,
} from "@/server/domain/items";
import { readOverview } from "@/server/domain/overview";
import { createProject, updateProject } from "@/server/domain/projects";
import {
  answerQuestion,
  askQuestions,
  withdrawQuestion,
} from "@/server/domain/questions";
import { linkItems } from "@/server/domain/relations";
import { recordWork } from "@/server/domain/work";
import { agent, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

/** TT-87: what the factory page shows of the tracker. */
const database = setupTestDatabase();
const builder = agent("builder");

/** A ticket that went through the domain layer to the stage it is in. */
async function ticket(
  project: string,
  title: string,
  options: {
    stage?: string;
    hold?: "parked" | "canceled";
    questions?: string[];
    priority?: string;
    owner?: boolean;
    claimed?: boolean;
    work?: ("open" | "merged" | "closed")[];
  } = {},
) {
  const { key } = await createItem(owner, {
    project,
    title,
    type: "feature",
    status: "todo",
    priority: options.priority ?? "none",
    owner: options.owner ?? false,
  });
  if (options.claimed) await claimItem(builder, { key });
  for (const [index, state] of (options.work ?? []).entries()) {
    const branch = `${key}/${String(index)}`;
    await recordWork(owner, { key, repo: "acme/web", branch, state });
  }
  if (options.stage && options.stage !== "todo")
    await moveItem(owner, { key, to: options.stage, claim: false });
  if (options.questions)
    await askQuestions(builder, { key, questions: options.questions });
  if (options.hold)
    await holdItem(owner, { key, kind: options.hold, reason: "Not now" });
  return key;
}

/** Puts a ticket's last move this long ago. */
const movedAgo = (key: string, interval: string) => database.sql`
  update items set status_changed_at = now() - ${interval}::interval
  from projects where projects.id = items.project_id
    and projects.key || '-' || items.number = ${key}`;

describe("the overview", () => {
  it("is empty without tickets", async () => {
    await database.sql`truncate projects cascade`;
    await createProject({ key: "NONE", name: "None" });
    expect(await readOverview(database.db)).toEqual({
      stages: [],
      questions: { total: 0, shown: [] },
      yours: { total: 0, shown: [] },
      later: { total: 0, shown: [] },
      inWork: [],
      tickets: { total: 0, shown: [] },
      live: { day: 0, week: 0, shown: [] },
    });
  });

  it("counts tickets, and leaves held, canceled and archived ones out", async () => {
    await database.sql`truncate projects cascade`;
    for (const key of ["APP", "OLD", "WEB"])
      await createProject({ key, name: key });

    await ticket("APP", "Waits");
    await ticket("APP", "Waits too");
    const claimed = await ticket("APP", "Being built", {
      stage: "in_progress",
      claimed: true,
    });
    const unclaimed = await ticket("APP", "Has\n  a pull request", {
      stage: "in_pr",
      work: ["open", "merged"],
    });
    await ticket("APP", "Merged", {
      stage: "in_review",
      work: ["merged", "closed"],
    });
    await ticket("APP", "Given up", { stage: "in_review", work: ["closed"] });
    const asking = await ticket("WEB", "Asks", {
      questions: ["Keep **both**?\n\nOr one?", "Answered", "Withdrawn"],
    });
    await answerQuestion(owner, { key: asking, question: 2, answer: "Yes" });
    await withdrawQuestion(builder, {
      key: asking,
      question: 3,
      reason: "Found it",
    });
    const low = await ticket("APP", "Buy a cable", {
      owner: true,
      priority: "low",
    });
    const urgent = await ticket("WEB", "Create the account", {
      owner: true,
      priority: "urgent",
    });
    // One went live today, one this week, one before that.
    const today = await ticket("APP", "Shipped", { stage: "live" });
    const thisWeek = await ticket("WEB", "Shipped earlier", { stage: "live" });
    const before = await ticket("APP", "Shipped long ago", { stage: "live" });
    await movedAgo(thisWeek, "3 days");
    await movedAgo(before, "8 days");

    // Everything a list could show, held or in an archived project.
    const everything = { questions: ["Hidden?"], owner: true };
    for (const stage of ["todo", "in_progress", "live"]) {
      await ticket("WEB", "Parked", { ...everything, stage, hold: "parked" });
      await ticket("WEB", "No", { ...everything, stage, hold: "canceled" });
      await ticket("OLD", "Archived", { ...everything, stage });
    }
    await updateProject({ key: "OLD", archived: true });

    // `tickets` has a test of its own below.
    const { tickets, ...overview } = await readOverview(database.db);
    expect(tickets.total).toBe(4);
    const time = expect.any(Number) as unknown;
    expect(overview).toEqual({
      stages: [
        { project: "APP", stage: "todo", merged: false, count: 3 },
        { project: "APP", stage: "in_progress", merged: false, count: 1 },
        { project: "APP", stage: "in_pr", merged: false, count: 1 },
        { project: "APP", stage: "in_review", merged: false, count: 1 },
        { project: "APP", stage: "in_review", merged: true, count: 1 },
        { project: "WEB", stage: "todo", merged: false, count: 2 },
        { project: "WEB", stage: "parked", merged: false, count: 2 },
      ],
      questions: {
        total: 1,
        shown: [
          {
            key: asking,
            text: "Keep **both**? Or one?",
            askedAt: time,
            holdsUp: [],
          },
        ],
      },
      yours: {
        total: 2,
        shown: [
          {
            key: urgent,
            title: "Create the account",
            priority: "urgent",
            holdsUp: [],
          },
          { key: low, title: "Buy a cable", priority: "low", holdsUp: [] },
        ],
      },
      later: { total: 0, shown: [] },
      inWork: [
        {
          key: unclaimed,
          title: "Has a pull request",
          stage: "in_pr",
          by: null,
          since: time,
        },
        {
          key: claimed,
          title: "Being built",
          stage: "in_progress",
          by: "builder",
          since: time,
        },
      ],
      live: {
        // A ticket stays shipped when its project is archived: OLD's counts.
        day: 2,
        week: 3,
        shown: [
          { key: "OLD-3", title: "Archived", at: time },
          { key: today, title: "Shipped", at: time },
          { key: thisWeek, title: "Shipped earlier", at: time },
          { key: before, title: "Shipped long ago", at: time },
        ],
      },
    });
    expect(
      Math.abs(Date.now() - (overview.inWork[0]?.since ?? 0)),
    ).toBeLessThan(60_000);
  });

  it("shows a limited number of each, and counts them all", async () => {
    await database.sql`truncate projects cascade`;
    await createProject({ key: "MANY", name: "Many" });
    const long = "word ".repeat(60).trim();
    for (let n = 1; n <= 31; n += 1) {
      await ticket("MANY", long, { stage: "in_progress" });
      if (n <= 13)
        await ticket("MANY", "Mine", { owner: true, questions: [long] });
    }
    const { questions, yours, inWork } = await readOverview(database.db);
    expect([questions.total, questions.shown.length]).toEqual([13, 12]);
    expect([yours.total, yours.shown.length]).toEqual([13, 12]);
    expect(inWork).toHaveLength(30);
    // The oldest question first, the latest work first.
    expect(questions.shown[0]?.key).toBe("MANY-2");
    expect(inWork[0]?.key).toBe("MANY-44");
    for (const text of [questions.shown[0]?.text, inWork[0]?.title]) {
      expect(text).toHaveLength(160);
      expect(text).toMatch(/^word word .*…$/);
    }
  });

  it("shows all that went live in 24 hours, from 14 up to 100 tickets", async () => {
    await database.sql`truncate projects cascade`;
    await createProject({ key: "DONE", name: "Done" });
    /** This many went live, one second after the other, the last this long ago. */
    const ship = async (count: number, ago: string) => {
      const keys: string[] = await Promise.all(
        Array.from({ length: count }, () =>
          ticket("DONE", "Shipped", { stage: "live" }),
        ),
      );
      for (const [index, key] of keys.entries())
        await movedAgo(key, `${ago} ${String(index)} seconds`);
      return keys;
    };
    const live = async () => {
      const { day, week, shown } = (await readOverview(database.db)).live;
      return { day, week, keys: shown.map(({ key }) => key) };
    };

    const before = await ship(16, "24 hours 1 minute");
    expect(await live()).toEqual({
      day: 0,
      week: 16,
      keys: before.slice(0, 14),
    });
    const some = await ship(3, "23 hours 50 minutes");
    expect(await live()).toEqual({
      day: 3,
      week: 19,
      keys: [...some, ...before.slice(0, 11)],
    });
    const more = await ship(17, "2 hours");
    expect(await live()).toEqual({
      day: 20,
      week: 36,
      keys: [...more, ...some],
    });
    const most = await ship(90, "1 hour");
    expect(await live()).toEqual({
      day: 110,
      week: 126,
      keys: [...most, ...more.slice(0, 10)],
    });
  });

  it("connects each ticket in work to its agent, branches and blockers", async () => {
    await database.sql`truncate projects cascade`;
    for (const key of ["APP", "OLD", "WEB"])
      await createProject({ key, name: key });
    const session = "https://claude.ai/code/session_01MadeUpExample";
    const url = "https://github.com/acme/web/pull/7";

    // Not in work: no open branch in Todo, held, archived or done.
    const waiting = await ticket("WEB", "Waits for the build");
    await ticket("APP", "Only a merged branch", { work: ["merged"] });
    const parked = await ticket("APP", "Parked", {
      stage: "in_pr",
      work: ["open"],
      hold: "parked",
    });
    await ticket("APP", "No", { stage: "in_pr", hold: "canceled" });
    await ticket("OLD", "Archived", { stage: "in_pr", work: ["open"] });
    await updateProject({ key: "OLD", archived: true });
    const shipped = await ticket("APP", "Shipped", { stage: "live" });

    const still = await ticket("APP", "Lies still", { work: ["open"] });
    const building = await ticket("APP", "Being\n  built");
    await claimItem(builder, {
      key: building,
      start: true,
      sessionUrl: session,
    });
    await recordWork(builder, {
      key: building,
      repo: "acme/web",
      branch: "feat/build",
      pr: { number: 7, url, title: "A private pull request title" },
    });
    await postProgress(builder, {
      key: building,
      body: "A private update",
      waitingFor: `the design\n${"word ".repeat(50)}`,
    });
    await addComment(owner, { key: building, body: "Write to me@example.com" });
    await updateItem(builder, { key: building, description: "Private text" });
    const merged = await ticket("APP", "Waits for a deploy", {
      stage: "in_review",
      work: ["merged", "merged"],
    });
    const mine = await ticket("WEB", "Create the account", {
      stage: "in_progress",
      owner: true,
    });
    await updateItem(owner, { key: mine, readyOn: "2999-12-30" });
    const ready = await ticket("WEB", "Buy a cable", { owner: true });
    const asking = await ticket("WEB", "Asks", { questions: ["A?", "B?"] });

    for (const [from, to] of [
      [mine, building],
      [ready, building],
      [ready, waiting],
      // Nothing waits any more, on either side.
      [ready, shipped],
      [ready, parked],
      [merged, building],
      [asking, still],
      [building, still],
    ])
      await linkItems(owner, { from, to, kind: "blocks" });

    // The session of an earlier claim, as an old version of the app leaves it.
    const reclaimed = await ticket("WEB", "Taken over", { stage: "in_pr" });
    await claimItem(agent("first"), { key: reclaimed, sessionUrl: session });
    await releaseItem(agent("first"), { key: reclaimed });
    await claimItem(agent("second"), { key: reclaimed });
    await database.sql`
      update items set claim_session_url = ${session},
        claim_session_claimed_at = claimed_at - interval '1 hour'
      where claimed_by = 'second'`;
    // Active since its claim, by its progress.
    await database.sql`
      update items set claimed_at = claimed_at - interval '2 hours',
        claim_session_claimed_at = claim_session_claimed_at - interval '2 hours'
      where claimed_by = 'builder'`;

    const order = [reclaimed, mine, merged, building, still];
    for (const [index, key] of order.entries())
      await movedAgo(key, `${String(index + 1)} hours`);

    const overview = await readOverview(database.db);
    const time = expect.any(Number) as unknown;
    const branch = (key: string, index: number, state: string) => ({
      repo: "acme/web",
      branch: `${key}/${String(index)}`,
      pr: null,
      state,
    });
    const nothing = {
      since: time,
      merged: false,
      yours: false,
      claim: null,
      work: [],
      blockedBy: [],
      waitingFor: null,
      readyOn: null,
    };
    expect(overview.tickets).toEqual({
      total: 5,
      shown: [
        {
          ...nothing,
          key: reclaimed,
          title: "Taken over",
          stage: "in_pr",
          claim: { by: "second", session: null, active: time },
        },
        {
          ...nothing,
          key: mine,
          title: "Create the account",
          stage: "in_progress",
          yours: true,
          readyOn: "2999-12-30",
        },
        {
          ...nothing,
          key: merged,
          title: "Waits for a deploy",
          stage: "in_review",
          merged: true,
          work: [branch(merged, 0, "merged"), branch(merged, 1, "merged")],
        },
        {
          ...nothing,
          key: building,
          title: "Being built",
          stage: "in_progress",
          claim: { by: "builder", session, active: time },
          work: [
            { repo: "acme/web", branch: "feat/build", pr: 7, state: "open" },
          ],
          blockedBy: [
            { key: mine, title: "Create the account", yours: true },
            { key: ready, title: "Buy a cable", yours: true },
          ],
          waitingFor: expect.stringMatching(/^the design word .*…$/) as unknown,
        },
        {
          ...nothing,
          key: still,
          title: "Lies still",
          stage: "todo",
          work: [branch(still, 0, "open")],
          blockedBy: [
            { key: asking, title: "Asks", yours: false },
            { key: building, title: "Being built", yours: false },
          ],
        },
      ],
    });
    const [, , , built] = overview.tickets.shown;
    expect(built?.waitingFor).toHaveLength(160);
    const hoursAgo = (ms = 0) => Math.round((Date.now() - ms) / 3_600_000);
    expect(hoursAgo(built?.since)).toBe(4);
    expect(hoursAgo(built?.claim?.active)).toBe(0);

    // The other end of the same links.
    const held = (list: { key: string; holdsUp: string[] }[]) =>
      list.map(({ key, holdsUp }) => [key, holdsUp]);
    expect(held(overview.yours.shown)).toEqual([[ready, [building, waiting]]]);
    expect(held(overview.later.shown)).toEqual([[mine, [building]]]);
    expect(held(overview.questions.shown)).toEqual([
      [asking, [still]],
      [asking, [still]],
    ]);

    // Merged, it holds up nothing, though its question is still open.
    await recordWork(owner, {
      key: asking,
      repo: "acme/web",
      branch: "asks",
      state: "merged",
    });
    await moveItem(owner, { key: asking, to: "in_review" });
    const after = await readOverview(database.db);
    expect(held(after.questions.shown)).toEqual([
      [asking, []],
      [asking, []],
    ]);

    // What an agent or the owner wrote elsewhere stays in the tracker.
    expect(JSON.stringify(after)).not.toMatch(/private|@example\.com|pull\//i);
  });

  it("shows the latest 200 tickets with as many queries as for a few", async () => {
    await database.sql`truncate projects cascade`;
    await createProject({ key: "BIG", name: "Big" });
    const title = "A ticket with a title about as long as they usually are";
    const mine = await ticket("BIG", title, { owner: true, questions: ["?"] });
    let queries = 0;
    const counted = drizzle(database.sql, {
      schema,
      casing: "snake_case",
      logger: { logQuery: () => (queries += 1) },
    });
    const read = async () => {
      queries = 0;
      return { answer: await readOverview(counted), queries };
    };
    const add = async (n: number) => {
      const key = await ticket("BIG", title, {
        stage: ["in_progress", "in_pr", "in_review"][n % 3] ?? "",
        work: ["open", "merged"],
      });
      const sessionUrl = `https://claude.ai/code/session_01MadeUp${String(n)}`;
      await claimItem(builder, { key, sessionUrl });
      await postProgress(builder, {
        key,
        body: "Going.",
        waitingFor: "the review of the change it is based on",
      });
      await linkItems(owner, { from: mine, to: key, kind: "blocks" });
      return key;
    };
    await add(0);
    const few = await read();
    expect(few.queries).toBeGreaterThan(0);
    await Promise.all(Array.from({ length: 203 }, (_, n) => add(n + 1)));
    const last = await add(204);
    await Promise.all(
      Array.from({ length: 101 }, () =>
        ticket("BIG", title, { stage: "live" }),
      ),
    );

    const many = await read();
    expect(many.queries).toBe(few.queries);
    const { tickets, yours } = many.answer;
    expect([tickets.total, tickets.shown.length]).toEqual([205, 200]);
    expect(tickets.shown[0]).toMatchObject({
      key: last,
      claim: { by: "builder" },
      work: [{ state: "open" }, { state: "merged" }],
      blockedBy: [{ key: mine }],
    });
    expect(many.answer.live.shown).toHaveLength(100);
    expect(yours.shown[0]?.holdsUp).toHaveLength(205);
    const bytes = Buffer.byteLength(JSON.stringify(many.answer));
    expect(bytes).toBeLessThan(200_000);
  });
});
