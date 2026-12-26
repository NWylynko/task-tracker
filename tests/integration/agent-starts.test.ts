import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { checkAgentStart, startAgent } from "@/server/agent-starts/starts";
import { resetEnvCache } from "@/server/env";
import { claimItem, createItem, moveItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { getTimeline } from "@/server/domain/queries";
import { agent, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";
import { startStarterStub, type StarterStub } from "../support/starter-stub";

/**
 * TT-86: what the browser can't show of a start, such as clicks that reach two
 * pods at the same moment. The rest is in tests/e2e/start-agent.spec.ts.
 */

const database = setupTestDatabase();
let starter: StarterStub;
let ticket: string;

beforeAll(async () => {
  starter = await startStarterStub(["RUN"]);
  process.env.AGENT_STARTER_URL = starter.url;
  resetEnvCache();
  await createProject({ key: "RUN", name: "Runs" });
});

afterAll(async () => {
  delete process.env.AGENT_STARTER_URL;
  resetEnvCache();
  await starter.close();
});

beforeEach(async () => {
  ({ key: ticket } = await createItem(owner, {
    project: "RUN",
    title: "Start me",
    type: "feature",
    status: "todo",
  }));
});

const click = () => startAgent(owner, { key: ticket });
const check = () => checkAgentStart({ key: ticket });
const sentIds = () => starter.startsOf(ticket).map(({ startId }) => startId);
const saved = async () => {
  const [row] = await database.sql`
    select state, agent, error from agent_starts
    where item_id = (select id from items where number = ${Number(ticket.split("-")[1])})
      and finished_at is null`;
  return row;
};
const startedLines = async () =>
  (await getTimeline(database.db, ticket)).entries.filter(
    (entry) => entry.type === "activity" && entry.kind === "agent_started",
  );

it("sends one start ID however many clicks arrive at once", async () => {
  await Promise.all([click(), click(), click(), click(), click()]);

  expect(new Set(sentIds()).size).toBe(1);
  expect(await saved()).toMatchObject({
    state: "starting",
    agent: ticket.toLowerCase(),
  });
  expect(await startedLines()).toHaveLength(1);

  // The database itself refuses a second one, whatever the code does.
  await expect(
    database.sql`
      insert into agent_starts (id, item_id, state)
      select ${randomUUID()}, item_id, 'sending' from agent_starts
      where id = ${sentIds()[0] ?? ""}`,
  ).rejects.toThrow(/agent_starts_unfinished_idx/);
});

it("keeps the start ID after a lost answer, and finds the agent it made", async () => {
  starter.lost.add(ticket);
  await click();
  expect(await saved()).toMatchObject({ state: "unanswered", agent: null });
  expect(await startedLines()).toHaveLength(0);

  // Clicked again: the same agent, not a second one.
  await click();
  expect(new Set(sentIds()).size).toBe(1);
  expect(sentIds()).toHaveLength(2);
  expect(await saved()).toMatchObject({ state: "starting" });

  // Not clicked again: looking at the ticket finds it too.
  ({ key: ticket } = await createItem(owner, {
    project: "RUN",
    title: "Start me too",
    type: "feature",
    status: "todo",
  }));
  starter.lost.add(ticket);
  await click();
  starter.setState(ticket, "queued");
  await check();
  expect(await saved()).toMatchObject({
    state: "queued",
    agent: ticket.toLowerCase(),
  });
  expect(await startedLines()).toHaveLength(1);
});

it("uses a new start ID only when the same one failed twice, or a claim finished it", async () => {
  await click();
  starter.setState(ticket, "failed", `${ticket.toLowerCase()} is stopped.`);
  await check();
  expect(await saved()).toMatchObject({
    state: "failed",
    error: `${ticket.toLowerCase()} is stopped.`,
  });

  await click();
  expect(new Set(sentIds()).size).toBe(1);
  starter.setState(ticket, "failed", "It failed again.");
  await check();
  // Looking more often doesn't count as failing more often.
  await check();

  // The old agent is still there, so the new ID is refused and names it.
  await click();
  expect(new Set(sentIds()).size).toBe(2);
  expect(await saved()).toMatchObject({
    state: "failed",
    error: `There is already an agent: ${ticket.toLowerCase()}.`,
  });
  starter.agents.delete(ticket);
  await click();
  expect(new Set(sentIds()).size).toBe(2);
  expect(await saved()).toMatchObject({ state: "starting", error: null });

  // Claimed, and back in Todo after its agent is gone.
  const claimer = agent(ticket.toLowerCase());
  await claimItem(claimer, { key: ticket, start: true });
  expect(await saved()).toBeUndefined();
  await moveItem(claimer, { key: ticket, to: "todo" });
  await expect(click()).rejects.toMatchObject({ code: "conflict" });
  const { releaseItem } = await import("@/server/domain/items");
  await releaseItem(claimer, { key: ticket });
  starter.agents.delete(ticket);
  await click();
  expect(new Set(sentIds()).size).toBe(3);
});

it("drops what the starter says about a start that a claim has finished", async () => {
  await click();
  starter.setState(ticket, "failed", "Too late.");
  const checking = check();
  await claimItem(agent("someone-else"), { key: ticket });
  await checking;
  expect(await saved()).toBeUndefined();
  await check();
  expect(await saved()).toBeUndefined();
});
