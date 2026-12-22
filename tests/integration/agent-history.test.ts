import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activity, agentConnections } from "@/server/db/schema";
import type { AgentActor } from "@/server/domain/actor";
import {
  agentHistory,
  agentsByConnection,
  getConnection,
} from "@/server/domain/agent-history";
import { addComment, postProgress } from "@/server/domain/comments";
import { claimItem, createItem, updateItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();
const DAY = 86_400_000;

async function connect(name: string) {
  const [row] = await database.db
    .insert(agentConnections)
    .values({ name, oauthClientId: `client-${name}`, clientName: "Test" })
    .returning();
  if (!row) throw new Error("insert returned no row");
  const via = (agent: string): AgentActor => ({
    kind: "agent",
    name: agent,
    connectionId: row.id,
    connectionName: name,
  });
  return { id: row.id, via };
}

let counter = 0;
async function ticket(title = "Something to do") {
  counter += 1;
  const key = `H${counter}X`;
  await createProject({ key, name: key, repos: [] });
  return (
    await createItem(owner, {
      project: key,
      title,
      type: "feature",
      status: "todo",
    })
  ).key;
}

describe("agents seen on a connection (TT-10)", () => {
  it("lists distinct names per connection, comments included, not the owner", async () => {
    const shared = await connect("shared");
    const laptop = await connect("laptop");
    const unused = await connect("unused");
    const key = await ticket();
    await claimItem(shared.via("fixer"), { key, start: true });
    await updateItem(shared.via("fixer"), { key, title: "Renamed" });
    // Only a comment: no activity row.
    await addComment(shared.via("reviewer"), { key, body: "Looks good." });
    // The same name through another connection is counted there.
    await addComment(laptop.via("fixer"), { key, body: "Hello." });
    await updateItem(owner, { key, title: "Renamed again" });

    const seen = await agentsByConnection(database.db, [
      shared.id,
      laptop.id,
      unused.id,
    ]);
    expect(seen.get(shared.id)?.map((agent) => agent.name)).toEqual([
      "reviewer",
      "fixer",
    ]);
    expect(seen.get(laptop.id)?.map((agent) => agent.name)).toEqual(["fixer"]);
    expect(seen.has(unused.id)).toBe(false);
    for (const agent of seen.get(shared.id) ?? []) {
      expect(agent.firstSeen.getTime()).toBeLessThanOrEqual(
        agent.lastSeen.getTime(),
      );
      expect(agent.older).toBe(false);
    }
    expect(await agentsByConnection(database.db, [])).toEqual(new Map());
  });

  it("takes first and last seen across activity and comments, and marks names unused for 30 days", async () => {
    const connection = await connect("ages");
    const key = await ticket();
    for (const [name, days] of [
      ["quiet", 31],
      ["active", 29],
      ["back", 90],
    ] as const) {
      await updateItem(connection.via(name), { key, title: `By ${name}` });
      await database.db
        .update(activity)
        .set({ createdAt: new Date(Date.now() - days * DAY) })
        .where(eq(activity.actorName, name));
    }
    await addComment(connection.via("back"), { key, body: "Back again." });

    const agents =
      (await agentsByConnection(database.db, [connection.id])).get(
        connection.id,
      ) ?? [];
    expect(agents.map(({ name, older }) => [name, older])).toEqual([
      ["back", false],
      ["active", false],
      ["quiet", true],
    ]);
    const back = agents[0];
    expect(
      Math.round(
        ((back?.lastSeen.getTime() ?? 0) - (back?.firstSeen.getTime() ?? 0)) /
          DAY,
      ),
    ).toBe(90);
  });

  it("pages one agent's history across tickets, newest first, skipping nothing", async () => {
    const connection = await connect("history");
    const other = await connect("history-other");
    const first = await ticket("First ticket");
    const second = await ticket("Second ticket");
    // Claiming and starting write several rows in one transaction.
    await claimItem(connection.via("fixer"), { key: first, start: true });
    await postProgress(connection.via("fixer"), { key: first, body: "Going." });
    await addComment(connection.via("fixer"), { key: second, body: "Note." });
    await addComment(connection.via("else"), { key: second, body: "No." });
    await addComment(other.via("fixer"), { key: second, body: "No." });

    const query = { connectionId: connection.id, agent: "fixer" };
    const all = await agentHistory(database.db, query);
    expect(all.nextBefore).toBeNull();
    expect(all.entries.length).toBeGreaterThanOrEqual(4);
    expect(all.entries[0]).toMatchObject({
      type: "comment",
      kind: "discussion",
      body: "Note.",
      item: { key: second, title: "Second ticket" },
    });
    expect(all.entries[1]).toMatchObject({
      type: "comment",
      kind: "progress",
      item: { key: first },
    });
    expect(all.entries.map((entry) => entry.kind)).toContain("claimed");

    const paged: string[] = [];
    let before: string | undefined;
    do {
      const page = await agentHistory(database.db, {
        ...query,
        limit: 1,
        ...(before ? { before } : {}),
      });
      paged.push(...page.entries.map((entry) => entry.id));
      before = page.nextBefore ?? undefined;
    } while (before);
    expect(paged).toEqual(all.entries.map((entry) => entry.id));
  });

  it("finds a connection by id, revoked or not", async () => {
    const { id } = await connect("gone");
    expect(await getConnection(database.db, id)).toMatchObject({
      name: "gone",
      revoked: false,
    });
    await database.db
      .update(agentConnections)
      .set({ revokedAt: new Date() })
      .where(eq(agentConnections.id, id));
    expect((await getConnection(database.db, id))?.revoked).toBe(true);
    expect(
      await getConnection(database.db, "00000000-0000-7000-8000-000000000000"),
    ).toBeNull();
  });
});
