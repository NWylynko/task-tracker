import { describe, expect, it } from "vitest";
import {
  claimItem,
  createItem,
  holdItem,
  moveItem,
} from "@/server/domain/items";
import { readOverview } from "@/server/domain/overview";
import { createProject, updateProject } from "@/server/domain/projects";
import {
  answerQuestion,
  askQuestions,
  withdrawQuestion,
} from "@/server/domain/questions";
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

    const overview = await readOverview(database.db);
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
        shown: [{ key: asking, text: "Keep **both**? Or one?", askedAt: time }],
      },
      yours: {
        total: 2,
        shown: [
          { key: urgent, title: "Create the account", priority: "urgent" },
          { key: low, title: "Buy a cable", priority: "low" },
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
      if (n <= 15) await ticket("MANY", "Done", { stage: "live" });
    }
    const { questions, yours, inWork, live } = await readOverview(database.db);
    expect([questions.total, questions.shown.length]).toEqual([13, 12]);
    expect([yours.total, yours.shown.length]).toEqual([13, 12]);
    expect([live.day, live.week, live.shown.length]).toEqual([15, 15, 14]);
    expect(inWork).toHaveLength(30);
    // The oldest question first, the latest work first.
    expect(questions.shown[0]?.key).toBe("MANY-2");
    expect(inWork[0]?.key).toBe("MANY-59");
    for (const text of [questions.shown[0]?.text, inWork[0]?.title]) {
      expect(text).toHaveLength(160);
      expect(text).toMatch(/^word word .*…$/);
    }
  });
});
