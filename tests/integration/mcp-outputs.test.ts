import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { activity, comments, items } from "@/server/db/schema";
import { TOOL_NAMES, droppedKeys, structuredOutput } from "@/server/mcp/tools";
import { RESOURCE, call, connectAgent } from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";

/**
 * TT-5: every tool's structured content must match its output schema as a
 * real MCP client checks it, and have no undeclared fields (tools.ts throws
 * on one outside production), on a ticket that has
 * everything: work records with and without a PR and stacked both ways,
 * answered, withdrawn and open questions, comments, progress, every kind of
 * relation, a parent, sub-items, a held relation and a stale claim.
 */

const database = setupTestDatabase();

let client: Client;
let transport: StreamableHTTPClientTransport;

/** Where a JSON Schema forbids unknown fields, at any depth. */
function closedObjects(schema: unknown, path = ""): string[] {
  if (schema === null || typeof schema !== "object") return [];
  return Object.entries(schema).flatMap(([key, value]) =>
    key === "additionalProperties" && value === false
      ? [path || "/"]
      : closedObjects(value, `${path}/${key}`),
  );
}

beforeAll(async () => {
  const { accessToken } = await connectAgent("bot-outputs");
  client = new Client({ name: "outputs-agent", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: (url, init) => call(url, init),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  // The client validates results only against output schemas it has listed.
  await client.listTools();
});

afterAll(async () => {
  await client.close();
});

type ToolResult = {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
};

/**
 * Calls a tool that must succeed. The client throws if the structured
 * content doesn't match the tool's output schema.
 */
async function ok(
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
  if (result.isError) {
    throw new Error(`${name} failed: ${result.content[0]?.text ?? ""}`);
  }
  return result.structuredContent ?? {};
}

type Question = {
  number: number;
  state: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  withdrawnReason: string | null;
  withdrawnBy: string | null;
};

describe("MCP tool outputs (TT-5)", () => {
  it("match their schemas for a fully populated ticket, through every tool", async () => {
    await ok("manage_project", {
      action: "create",
      key: "OUT",
      name: "Outputs",
      repos: ["acme/api"],
    });
    await ok("manage_labels", { action: "create", name: "api", color: "teal" });
    await ok("manage_labels", { action: "list" });
    await ok("manage_project", {
      action: "update",
      key: "OUT",
      description: "Every field populated.",
    });
    // The website is null until set, and null clears it (TT-22).
    const website = "https://outputs.example.com";
    const projectOut = async () =>
      (
        (await ok("list_projects")).projects as {
          key: string;
          website: string | null;
        }[]
      ).find((project) => project.key === "OUT");
    expect(await projectOut()).toMatchObject({ website: null });
    for (const value of [website, null, website]) {
      expect(
        await ok("manage_project", {
          action: "update",
          key: "OUT",
          website: value,
        }),
      ).toMatchObject({ key: "OUT", website: value });
      expect(await projectOut()).toMatchObject({ website: value });
    }

    // OUT-1 is the full ticket; OUT-2 and OUT-3 are its sub-items; OUT-4..6
    // are related to it in each way.
    await ok("create_item", {
      project: "OUT",
      title: "the full ticket",
      type: "bug",
    });
    await ok("triage_item", {
      key: "OUT-1",
      agent: "triager",
      title: "Full ticket",
      description: "## Acceptance\n- everything shows",
      priority: "high",
      labels: ["api"],
      questions: [
        {
          body: "First?",
          options: ["Yes, do it", "No, leave it"],
          recommended: 1,
        },
        "Second?",
        "Third?",
      ],
      subItems: [
        { title: "Sub one", type: "improvement" },
        { title: "Sub two" },
      ],
    });
    for (const title of ["Blocked by it", "Related to it", "Its duplicate"]) {
      await ok("create_item", {
        project: "OUT",
        title,
        type: "feature",
        status: "todo",
      });
    }

    // Questions: answered and withdrawn (one more is asked once started).
    await ok("answer_question", {
      key: "OUT-1",
      agent: "relay",
      question: 1,
      answer: "Yes, do it",
    });
    await ok("withdraw_question", {
      key: "OUT-1",
      agent: "triager",
      question: 2,
      reason: "Found it in the code.",
    });

    // The third question is still open (TT-9).
    expect(await ok("waiting_on_owner", { project: "OUT" })).toMatchObject({
      total: 1,
      projects: [
        {
          key: "OUT",
          items: [
            {
              key: "OUT-1",
              review: false,
              merged: false,
              questions: [{ number: 3, body: "Third?" }],
            },
          ],
        },
      ],
    });
    await ok("answer_question", {
      key: "OUT-1",
      agent: "relay",
      question: 3,
      answer: "Third answer.",
    });

    // Relations of every kind, both directions, one of them held.
    const linked = await ok("link_items", {
      from: "OUT-1",
      to: "OUT-4",
      kind: "blocks",
    });
    expect(linked).toEqual({
      from: "OUT-1",
      to: "OUT-4",
      kind: "blocks",
      changed: true,
    });
    await ok("link_items", { from: "OUT-5", to: "OUT-1", kind: "related" });
    await ok("link_items", { from: "OUT-6", to: "OUT-1", kind: "duplicate" });
    await ok("link_items", { from: "OUT-2", to: "OUT-1", kind: "blocks" });
    await ok("hold_item", {
      key: "OUT-5",
      kind: "parked",
      reason: "Waiting on a vendor.",
    });

    // Re-linking is idempotent: success, no duplicate, no error.
    const again = await ok("link_items", {
      from: "OUT-1",
      to: "OUT-4",
      kind: "blocks",
    });
    expect(again).toEqual({
      from: "OUT-1",
      to: "OUT-4",
      kind: "blocks",
      changed: false,
    });
    const reversed = await ok("link_items", {
      from: "OUT-1",
      to: "OUT-5",
      kind: "related",
    });
    expect(reversed.changed).toBe(false);

    // Marked as the owner's and handed back (TT-35).
    expect(
      await ok("update_item", { key: "OUT-1", owner: true }),
    ).toMatchObject({ owner: true });
    expect(
      await ok("search_items", { project: "OUT", owner: true }),
    ).toMatchObject({ total: 1, items: [{ key: "OUT-1", owner: true }] });
    expect(
      await ok("update_item", { key: "OUT-1", owner: false }),
    ).toMatchObject({ owner: false });

    // Claim and work records: one with a PR, one without, stacked on it.
    await ok("update_item", { key: "OUT-1", priority: "urgent" });
    await ok("claim_item", { key: "OUT-1", agent: "fixer", start: true });
    // Asked after Todo, so it stays open without blocking anything.
    await ok("ask_questions", {
      key: "OUT-1",
      agent: "fixer",
      questions: ["Fourth?"],
    });
    await ok("add_comment", { key: "OUT-1", agent: "fixer", body: "A note." });
    await ok("record_work", {
      key: "OUT-1",
      agent: "fixer",
      repo: "acme/api",
      branch: "fix/base",
      pr: {
        number: 7,
        url: "https://github.com/acme/api/pull/7",
        title: "Base",
      },
    });
    await ok("record_work", {
      key: "OUT-1",
      agent: "fixer",
      repo: "acme/api",
      branch: "fix/top",
      stackedOn: "#7",
    });
    const shared = { key: "OUT-2", repo: "acme/api", branch: "fix/base" };
    await ok("record_work", shared);
    const onBoth = await ok("get_item", { key: "OUT-2" });
    expect(onBoth.workRecords).toMatchObject([
      { ref: "acme/api#7", alsoOn: ["OUT-1"], stackedBy: [{}] },
    ]);
    expect(await ok("remove_work", shared)).toEqual({
      key: "OUT-2",
      ref: "acme/api#7",
      stillOn: ["OUT-1"],
    });
    await ok("post_progress", {
      key: "OUT-1",
      agent: "fixer",
      repo: "acme/api",
      branch: "fix/base",
      body: "Plan settled.",
    });
    await ok("post_progress", {
      key: "OUT-1",
      agent: "fixer",
      body: "Unattached update.",
    });
    // External links (TT-17), with and without a title; re-adding is a no-op.
    const LINEAR = "https://linear.app/acme/issue/TASK-260/full-ticket";
    expect(
      await ok("add_link", {
        key: "OUT-1",
        agent: "fixer",
        url: LINEAR,
        title: "TASK-260",
      }),
    ).toEqual({ key: "OUT-1", url: LINEAR, title: "TASK-260", changed: true });
    expect(
      (await ok("add_link", { key: "OUT-1", agent: "fixer", url: LINEAR }))
        .changed,
    ).toBe(false);
    await ok("add_link", {
      key: "OUT-1",
      agent: "fixer",
      url: "https://github.com/acme/api/issues/3",
    });
    await ok("move_item", { key: "OUT-1", agent: "fixer", to: "in_pr" });

    // A sub-item with a claim that has gone stale.
    await ok("claim_item", { key: "OUT-3", agent: "sleepy" });
    const longAgo = sql`now() - interval '30 days'`;
    const [sub] = await database.db
      .select({ id: items.id })
      .from(items)
      .where(eq(items.title, "Sub two"));
    if (!sub) throw new Error("sub-item missing");
    await database.db
      .update(items)
      .set({ claimedAt: longAgo })
      .where(eq(items.id, sub.id));
    await database.db
      .update(activity)
      .set({ createdAt: longAgo })
      .where(eq(activity.itemId, sub.id));
    await database.db
      .update(comments)
      .set({ createdAt: longAgo })
      .where(eq(comments.itemId, sub.id));

    // Every read tool, on all of it.
    const item = await ok("get_item", { key: "OUT-1" });
    const questions = item.questions as Question[];
    expect(questions.map((q) => q.state)).toEqual([
      "answered",
      "withdrawn",
      "answered",
      "open",
    ]);
    // Agents can read the answer, who relayed it and when.
    expect(questions[0]).toMatchObject({
      answer: "Yes, do it",
      answeredBy: "relay",
      answeredAt: expect.any(String) as unknown,
    });
    expect(questions[1]).toMatchObject({
      withdrawnReason: "Found it in the code.",
      withdrawnBy: "triager",
    });
    expect(item.workRecords).toHaveLength(2);
    expect(item.links).toEqual([
      expect.objectContaining({
        url: LINEAR,
        title: "TASK-260",
        addedBy: "fixer",
      }),
      expect.objectContaining({
        url: "https://github.com/acme/api/issues/3",
        title: null,
      }),
    ]);
    const byLink = await ok("search_items", { query: "TASK-260" });
    expect((byLink.items as { key: string }[]).map((i) => i.key)).toEqual([
      "OUT-1",
    ]);
    expect(item.relations).toHaveLength(4);
    expect(item.children).toHaveLength(2);
    expect(item.latestProgress).not.toBeNull();
    expect(item.recentDiscussion).toHaveLength(1);
    expect(
      (
        item.children as { key: string; claim: { stale: boolean } | null }[]
      ).find((child) => child.key === "OUT-3")?.claim?.stale,
    ).toBe(true);

    const child = await ok("get_item", { key: "OUT-2" });
    expect(child.parent).toMatchObject({ key: "OUT-1" });
    const stale = await ok("get_item", { key: "OUT-3" });
    expect(stale.claim).toMatchObject({ agent: "sleepy", stale: true });
    const held = await ok("get_item", { key: "OUT-5" });
    expect(held.hold).toMatchObject({ kind: "parked" });

    const mine = await ok("my_work", { agent: "fixer" });
    expect((mine.items as { key: string }[]).map((i) => i.key)).toEqual([
      "OUT-1",
    ]);
    await ok("my_work", { agent: "sleepy" });
    await ok("find_work", { project: "OUT" });
    const found = await ok("search_items", {
      project: "OUT",
      held: "include",
      limit: 2,
    });
    expect(found.nextCursor).toBe("2");
    await ok("search_items", { project: "OUT", cursor: "2" });
    await ok("list_projects", { includeArchived: true });
    await ok("get_stack", { repo: "acme/api", ref: "#7" });
    await ok("get_stack", { repo: "acme/api", ref: "fix/top" });

    const history = await ok("get_history", { key: "OUT-1", limit: 200 });
    const answered = (
      history.entries as { kind?: string; data?: { answer?: string } }[]
    ).filter((entry) => entry.kind === "question_answered");
    expect(answered.map((entry) => entry.data?.answer).sort()).toEqual([
      "Third answer.",
      "Yes, do it",
    ]);
    await ok("get_history", { key: "OUT-1", include: ["comments"] });
    await ok("get_guide");

    // The rest of the write tools, still on the full ticket.
    await ok("unlink_items", { from: "OUT-6", to: "OUT-1", kind: "duplicate" });
    await ok("lift_hold", { key: "OUT-5" });
    await ok("remove_link", {
      key: "OUT-1",
      agent: "fixer",
      url: "https://github.com/acme/api/issues/3",
    });
    await ok("release_item", {
      key: "OUT-3",
      agent: "owner-relay",
      force: true,
      note: "Stale.",
    });
    await ok("manage_project", {
      action: "update",
      key: "OUT",
      ordering: "rank",
    });
    const ranked = await ok("rank_item", { key: "OUT-3", before: "OUT-2" });
    expect(ranked.changed).toBe(true);
    expect(typeof ranked.rank).toBe("number");
    await ok("get_item", { key: "OUT-3" });
    await ok("find_work", { project: "OUT" });
    await ok("move_item", { key: "OUT-1", agent: "fixer", to: "in_review" });
    await ok("record_work", {
      key: "OUT-1",
      agent: "fixer",
      repo: "acme/api",
      branch: "fix/base",
      state: "merged",
    });
    await ok("hold_item", {
      key: "OUT-6",
      kind: "canceled",
      reason: "Duplicate.",
      duplicateOf: "OUT-1",
    });
    await ok("move_item", { key: "OUT-1", agent: "fixer", to: "live" });
    await ok("get_item", { key: "OUT-1" });
    await ok("get_item", { key: "OUT-6" });
  });
});

describe("move_item claim: false (TT-16)", () => {
  it("moves to in_progress unclaimed and says so", async () => {
    await ok("manage_project", {
      action: "create",
      key: "MIG",
      name: "Migration",
    });
    await ok("create_item", {
      project: "MIG",
      title: "Migrated ticket",
      type: "feature",
      status: "todo",
    });
    const result = (await client.callTool({
      name: "move_item",
      arguments: {
        key: "MIG-1",
        agent: "migrator",
        to: "in_progress",
        claim: false,
      },
    })) as ToolResult;
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain(
      "Moved MIG-1: todo → in_progress, unclaimed.",
    );
    expect(result.structuredContent).toMatchObject({
      status: "in_progress",
      claim: null,
    });
    const claimed = await ok("claim_item", { key: "MIG-1", agent: "worker" });
    expect(claimed).toMatchObject({
      alreadyClaimed: false,
      claim: { agent: "worker" },
    });
  });
});

describe("parents with sub-items (TT-15)", () => {
  it("claim_item and move_item return a note about them", async () => {
    await ok("manage_project", {
      action: "create",
      key: "UMB",
      name: "Umbrellas",
    });
    const create = async (extra: Record<string, unknown> = {}) =>
      String(
        (
          await ok("create_item", {
            project: "UMB",
            title: "Umbrella work",
            type: "feature",
            status: "todo",
            ...extra,
          })
        ).key,
      );
    const parent = await create();
    const child = await create({ parent });

    const claimed = await ok("claim_item", { key: parent, agent: "worker" });
    expect(claimed.note).toBe(
      `${parent}'s work is in sub-item ${child}; claim that instead.`,
    );
    await ok("release_item", { key: parent, agent: "worker" });
    expect(
      (await ok("claim_item", { key: child, agent: "worker" })).note,
    ).toBeNull();

    const moved = await ok("move_item", {
      key: child,
      agent: "worker",
      to: "live",
    });
    expect(moved.note).toContain(`move ${parent} to live`);
    const finished = await ok("move_item", {
      key: parent,
      agent: "worker",
      to: "live",
    });
    expect(finished.note).toBeNull();
  });
});

describe("a deploy that adds fields to an answer (TT-97)", () => {
  it("lists output schemas that allow unknown fields at every level", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [...TOOL_NAMES].sort(),
    );
    for (const tool of tools) {
      expect(tool.outputSchema?.properties, tool.name).toBeDefined();
      expect(closedObjects(tool.outputSchema), tool.name).toEqual([]);
    }
  });

  it("doesn't break a client that connected before it", async () => {
    await ok("manage_project", {
      action: "create",
      key: "NEWER",
      name: "Newer server",
    });
    const { key } = await ok("create_item", {
      project: "NEWER",
      title: "Claimed after a deploy",
      type: "bug",
    });
    // The client keeps the schemas it listed. Its answers now come from a
    // newer server: one more field at the top, in a nullable object and in
    // an object in a list.
    const receive = transport.onmessage;
    transport.onmessage = (message) => {
      const { result } = message as { result?: ToolResult };
      const answer = result?.structuredContent as
        { claim: object; allowedMoves: object[] } | undefined;
      if (answer) {
        Object.assign(answer, { addedLater: 1 });
        Object.assign(answer.claim, { addedLater: 2 });
        for (const move of answer.allowedMoves) {
          Object.assign(move, { addedLater: 3 });
        }
      }
      receive?.(message);
    };
    try {
      const claimed = await ok("claim_item", { key, agent: "worker" });
      expect(claimed).toMatchObject({
        key,
        addedLater: 1,
        claim: { agent: "worker", addedLater: 2 },
      });
      expect((claimed.allowedMoves as object[])[0]).toMatchObject({
        addedLater: 3,
      });
    } finally {
      transport.onmessage = receive;
    }
  });
});

describe("structuredOutput", () => {
  const schema = z.object({
    a: z.string(),
    list: z.array(z.object({ b: z.number() })),
  });

  it("passes declared fields through", () => {
    expect(structuredOutput("t", schema, { a: "x", list: [{ b: 1 }] })).toEqual(
      { a: "x", list: [{ b: 1 }] },
    );
  });

  it("refuses undeclared fields outside production", () => {
    expect(() =>
      structuredOutput("t", schema, { a: "x", list: [{ b: 1, id: "leak" }] }),
    ).toThrow("/list/0/id");
  });

  it("strips undeclared fields in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(
        structuredOutput("t", schema, {
          a: "x",
          id: "leak",
          list: [{ b: 1, id: "leak" }],
        }),
      ).toEqual({ a: "x", list: [{ b: 1 }] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("finds every dropped path", () => {
    expect(
      droppedKeys(
        { a: 1, extra: 2, nested: { keep: 1, drop: 2 }, list: [{ x: 1 }] },
        { a: 1, nested: { keep: 1 }, list: [{}] },
      ),
    ).toEqual(["/extra", "/nested/drop", "/list/0/x"]);
  });
});
