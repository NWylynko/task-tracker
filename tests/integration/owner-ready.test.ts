import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { untilTomorrow } from "@/server/domain/owner-day";
import { readOverview } from "@/server/domain/overview";
import { manualCount, manualItems } from "@/server/domain/queries";
import { changeMarker } from "@/server/realtime/change-marker";
import { RESOURCE, call, connectAgent } from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";
import { installFakeClock } from "../support/fake-clock";

/**
 * TT-93: the owner's tickets are ready, or later and say why. Agents use the
 * MCP tools here, and the database's clock is set by the test.
 */
const database = setupTestDatabase();
let clock: Awaited<ReturnType<typeof installFakeClock>>;
let client: Client;

beforeAll(async () => {
  clock = await installFakeClock(database.url);
  const { accessToken } = await connectAgent("bot-ready");
  client = new Client({ name: "ready-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      fetch: (url, init) => call(url, init),
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  await client.listTools();
});

afterAll(async () => {
  await client.close();
  await clock.close();
});

beforeEach(async () => {
  await clock.set("2026-12-27T12:00:00-05:00");
  await database.sql`truncate projects cascade`;
  await tool("manage_project", { action: "create", key: "APP", name: "App" });
});

type Args = Record<string, unknown>;

async function tool(name: string, args: Args) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text?: string }[];
    structuredContent?: Args;
  };
  if (result.isError) throw new Error(result.content[0]?.text);
  return result.structuredContent ?? {};
}

async function ticket(title: string, args: Args = {}) {
  const { key } = await tool("create_item", {
    project: "APP",
    title,
    type: "improvement",
    status: "todo",
    owner: true,
    ...args,
  });
  return String(key);
}

/** Which tickets are ready and which are later, as every reader has it. */
async function lists() {
  const all = await manualItems(database.db);
  const page = {
    ready: all.filter((item) => item.ready).map((item) => item.key),
    later: all.filter((item) => !item.ready).map((item) => item.key),
  };
  expect(await manualCount(database.db), "the badge").toBe(page.ready.length);
  const { yours, later } = await readOverview(database.db);
  expect([yours.total, later.total], "the overview's totals").toEqual([
    page.ready.length,
    page.later.length,
  ]);
  expect(later.shown.map(({ key }) => key)).toEqual(page.later);
  expect(yours.shown.map(({ key }) => key).sort()).toEqual(
    [...page.ready].sort(),
  );
  for (const ready of [true, false]) {
    const keys = page[ready ? "ready" : "later"];
    const found = (await tool("search_items", { ready })).items as Args[];
    expect(found.map(({ key }) => key).sort()).toEqual([...keys].sort());
    for (const key of keys)
      expect(await tool("get_item", { key })).toMatchObject({ key, ready });
  }
  return page;
}

describe("an owner's ticket", () => {
  it("is later for each of three reasons, and ready once all are over", async () => {
    const plain = await ticket("Renew the domain");
    const text = await ticket("Look at the backup", {
      waitingFor: "the first backup is checked",
    });
    const dated = await ticket("Cancel the old plan", {
      readyOn: "2026-12-30",
    });
    const sooner = await ticket("Call the bank", { readyOn: "2026-12-28" });
    const blocker = await ticket("Build the site", { owner: false });
    const blocked = await ticket("Point the DNS at it", { priority: "urgent" });
    await tool("link_items", { from: blocker, to: blocked, kind: "blocks" });
    const every = await ticket("Wait for everything", {
      waitingFor: "a letter",
      readyOn: "2026-12-29",
    });
    await tool("link_items", { from: blocker, to: every, kind: "blocks" });
    // In neither list, whatever holds them back.
    for (const kind of ["parked", "canceled"]) {
      const held = await ticket(`Held: ${kind}`, { waitingFor: "nothing" });
      await tool("hold_item", { key: held, kind, reason: "Not needed" });
    }
    const done = await ticket("Done long ago");
    await tool("move_item", { key: done, to: "live" });
    expect(await tool("get_item", { key: done })).toMatchObject({
      ready: null,
    });
    expect(await tool("get_item", { key: blocker })).toMatchObject({
      ready: null,
      waitingFor: null,
      readyOn: null,
    });

    // Dated ones first, soonest on top; then as the page always sorted.
    expect(await lists()).toEqual({
      ready: [plain],
      later: [sooner, every, dated, blocked, text],
    });
    expect((await readOverview(database.db)).later.shown[1]).toEqual({
      key: every,
      title: "Wait for everything",
      waitingFor: "a letter",
      readyOn: "2026-12-29",
      blockedBy: [blocker],
      holdsUp: [],
    });

    // In review isn't enough for a blocker; with its branch merged it is.
    const work = { key: blocker, repo: "acme/web", branch: "site" };
    await tool("claim_item", { key: blocker, agent: "builder", start: true });
    await tool("record_work", { ...work, agent: "builder" });
    await tool("move_item", {
      key: blocker,
      agent: "builder",
      to: "in_review",
    });
    expect((await lists()).ready).toEqual([plain]);
    await tool("record_work", { ...work, agent: "builder", state: "merged" });
    expect(await lists()).toEqual({
      ready: [blocked, plain],
      later: [sooner, every, dated, text],
    });

    await tool("update_item", { key: text, waitingFor: null });
    expect((await lists()).ready).toEqual([blocked, plain, text]);

    // Of three reasons one is over; the date passes next, the text stays.
    await clock.set("2026-12-29T08:00:00-05:00");
    expect(await lists()).toEqual({
      ready: [blocked, plain, text, sooner],
      later: [dated, every],
    });
    await tool("update_item", { key: every, waitingFor: null });
    expect((await lists()).later).toEqual([dated]);
    await tool("update_item", { key: dated, readyOn: null });
    expect((await lists()).later).toEqual([]);
  });

  it("turns ready when its day starts in Toronto, whatever the clocks do", async () => {
    const key = await ticket("Not today");
    const hours = async () => (await untilTomorrow()).inMs / 3_600_000;
    for (const [day, lastMoment, start, length] of [
      ["2026-12-31", "2026-12-30T23:59:55-05:00", "2026-12-31T00:00-05:00", 24],
      // The clocks go back on November 1: a day of 25 hours.
      ["2026-11-01", "2026-10-31T23:59:55-04:00", "2026-11-01T00:00-04:00", 25],
      ["2026-11-02", "2026-11-01T23:59:55-05:00", "2026-11-02T00:00-05:00", 24],
      // They go forward on March 14: a day of 23 hours.
      ["2027-03-14", "2027-03-13T23:59:55-05:00", "2027-03-14T00:00-05:00", 23],
      ["2027-03-15", "2027-03-14T23:59:55-04:00", "2027-03-15T00:00-04:00", 24],
    ] as const) {
      await tool("update_item", { key, readyOn: day });
      await clock.set(lastMoment);
      const before = await changeMarker();
      const left = (await untilTomorrow()).inMs;
      expect(left, day).toBeGreaterThan(0);
      expect(left, day).toBeLessThanOrEqual(5000);
      expect(await lists(), lastMoment).toEqual({ ready: [], later: [key] });

      await clock.set(start);
      expect(await hours(), day).toBeCloseTo(length, 2);
      expect(await lists(), start).toEqual({ ready: [key], later: [] });
      // So a page from yesterday refreshes when its stream opens again.
      const dayOf = (marker: string) => marker.split(" ")[0];
      expect(dayOf(await changeMarker())).toBe(day);
      expect(dayOf(before)).not.toBe(day);
    }
  });

  it("alone can have a day, and its history says what it waited for", async () => {
    const waits = { waitingFor: "the courier", readyOn: "2027-01-04" };
    const { readyOn } = waits;
    const agents = await ticket("Write the copy", {
      owner: false,
      status: "triaged",
    });
    const refusal = /only the owner's tickets can have a readyOn/i;
    await expect(ticket("No", { owner: false, readyOn })).rejects.toThrow(
      refusal,
    );
    for (const name of ["update_item", "triage_item"])
      await expect(tool(name, { key: agents, readyOn })).rejects.toThrow(
        refusal,
      );
    await expect(
      tool("update_item", { key: agents, owner: true, readyOn: "2027-02-30" }),
    ).rejects.toThrow(/readyOn/);

    // Marked as the owner's in the same call.
    await tool("triage_item", {
      key: agents,
      owner: true,
      ready: true,
      ...waits,
    });
    expect(await tool("get_item", { key: agents })).toMatchObject({
      ...waits,
      ready: false,
    });
    await expect(
      tool("update_item", { key: agents, owner: false, readyOn }),
    ).rejects.toThrow(refusal);
    await tool("update_item", { key: agents, owner: false });
    expect(await tool("get_item", { key: agents })).toMatchObject({
      owner: false,
      waitingFor: null,
      readyOn: null,
      ready: null,
    });

    const { entries } = await tool("get_history", {
      key: agents,
      include: ["activity"],
    });
    const changes = (entries as { kind: string; data: Args }[])
      .filter(({ kind }) => kind === "updated")
      .map(({ data }) => data.changes);
    expect(changes).toEqual([
      {
        owner: { from: true, to: false },
        waitingFor: { from: waits.waitingFor, to: null },
        readyOn: { from: waits.readyOn, to: null },
      },
      {
        owner: { from: false, to: true },
        waitingFor: { from: null, to: waits.waitingFor },
        readyOn: { from: null, to: waits.readyOn },
      },
    ]);
  });

  it("is one line in the overview, which shows twelve of the later ones", async () => {
    for (let n = 1; n <= 13; n += 1)
      await ticket("Later", { waitingFor: `line one\n${"word ".repeat(50)}` });
    const { later, yours } = await readOverview(database.db);
    expect(yours).toEqual({ total: 0, shown: [] });
    expect([later.total, later.shown.length]).toEqual([13, 12]);
    expect(later.shown[0]?.waitingFor).toMatch(/^line one word .*…$/);
    expect(later.shown[0]?.waitingFor).toHaveLength(160);
  });
});

describe("an agent's ticket", () => {
  it("says what it waits for, and can still be picked up", async () => {
    const key = await ticket("Build the page", {
      owner: false,
      waitingFor: "the design",
    });
    const waits = async () => (await tool("get_item", { key })).waitingFor;
    const findable = async () =>
      ((await tool("find_work", {})).items as Args[]).map((item) => item.key);
    expect(await waits()).toBe("the design");
    expect(await findable()).toEqual([key]);
    expect(await lists()).toEqual({ ready: [], later: [] });

    // It stays through a claim, a release, moves and progress without it.
    const builder = { key, agent: "builder" };
    await tool("claim_item", { ...builder, start: true });
    await tool("post_progress", { ...builder, body: "Started." });
    expect(await waits()).toBe("the design");
    await tool("post_progress", {
      ...builder,
      body: "Drew it myself.",
      waitingFor: "the review",
    });
    await tool("release_item", builder);
    await tool("move_item", { key, to: "todo" });
    // Said again, though it is an agent's already: nothing is handed over.
    await tool("update_item", { key, owner: false });
    expect(await waits()).toBe("the review");
    expect(await findable()).toEqual([key]);

    // On a claimed ticket another agent may post, but not say this.
    await tool("claim_item", builder);
    const manager = { key, agent: "manager", body: "Merged it." };
    await tool("post_progress", manager);
    await expect(
      tool("post_progress", { ...manager, waitingFor: null }),
    ).rejects.toThrow(/claimed by builder/);
    expect(await waits()).toBe("the review");
    const { entries } = await tool("get_history", {
      key,
      include: ["progress"],
    });
    expect(entries, "nothing is posted when it is refused").toHaveLength(3);
    await tool("post_progress", {
      ...builder,
      body: "Reviewed.",
      waitingFor: null,
    });
    expect(await waits()).toBeNull();
    await tool("release_item", builder);

    // Handed over, either way, it starts without it, or with the new one.
    await tool("update_item", { key, waitingFor: "a decision" });
    await tool("update_item", { key, owner: true });
    expect(await waits()).toBeNull();
    expect((await lists()).ready).toEqual([key]);
    await tool("update_item", { key, waitingFor: "a letter" });
    expect((await lists()).later).toEqual([key]);
    await tool("update_item", { key, owner: false });
    expect(await waits()).toBeNull();
    const both = { owner: true, waitingFor: "the courier" };
    await tool("update_item", { key, ...both });
    expect(await tool("get_item", { key })).toMatchObject(both);
    await tool("update_item", { key, owner: false, waitingFor: "a test" });
    expect(await waits()).toBe("a test");
  });

  it("waits for nothing once it is live, whoever's it is", async () => {
    for (const owner of [true, false]) {
      const key = await ticket("Ship it", { owner, waitingFor: "the deploy" });
      await tool("move_item", { key, to: "live" });
      expect((await tool("get_item", { key })).waitingFor).toBeNull();
      const { entries } = await tool("get_history", {
        key,
        include: ["activity"],
      });
      expect(entries).toContainEqual(
        expect.objectContaining({
          kind: "updated",
          data: { changes: { waitingFor: { from: "the deploy", to: null } } },
        }),
      );
      await tool("move_item", { key, to: "todo" });
      expect((await tool("get_item", { key })).waitingFor).toBeNull();
    }
  });
});
