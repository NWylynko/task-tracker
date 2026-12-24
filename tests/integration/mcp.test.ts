import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import {
  listConnections,
  revokeConnection,
} from "@/server/auth/agents/connections";
import { items } from "@/server/db/schema";
import { INSTRUCTION_RULES } from "@/server/mcp/guide";
import { TOOL_NAMES } from "@/server/mcp/tools";
import { RESOURCE, call, connectAgent } from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();

const clients: Client[] = [];

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
});

/** An MCP client signed in through the PIN flow as connection `name`. */
async function connect(name: string, token?: string) {
  const accessToken = token ?? (await connectAgent(name)).accessToken;
  const client = new Client({ name: "integration-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: (url, init) => call(url, init),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  // Real agents list tools first. The client only validates structured
  // content against output schemas it has seen, so do the same: without
  // this, a result that real agents reject passes here (TT-5).
  await client.listTools();
  clients.push(client);
  return { client, accessToken };
}

type ToolResult = {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
};

async function tool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

/** Calls a tool that must succeed; returns its structured content. */
async function ok(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = await tool(client, name, args);
  if (result.isError) {
    throw new Error(`${name} failed: ${result.content[0]?.text ?? ""}`);
  }
  expect(result.content[0]?.type).toBe("text");
  return result.structuredContent ?? {};
}

function text(result: ToolResult): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

describe("MCP server", () => {
  it("ends a client's change stream at once, so none holds up a stop (TT-62)", async () => {
    const { accessToken } = await connectAgent("bot-listening");
    const client = new Client(
      { name: "listening-agent", version: "1.0.0" },
      { versionNegotiation: { mode: "auto" } },
    );
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(RESOURCE), {
        fetch: (url, init) => call(url, init),
        requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
      }),
    );
    const subscription = await client.listen({
      toolsListChanged: true,
      promptsListChanged: true,
      resourcesListChanged: true,
    });
    expect(await subscription.closed).toBe("graceful");
  });

  it("introduces itself: instructions, tools, resources and prompts", async () => {
    const { client } = await connect("bot-intro");
    const instructions = client.getInstructions() ?? "";
    for (const { rule } of INSTRUCTION_RULES) {
      expect(instructions).toContain(rule);
    }

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.description, t.name).toBeTruthy();
      expect(t.outputSchema, t.name).toBeDefined();
    }
    const claim = tools.find((t) => t.name === "claim_item");
    expect(claim?.inputSchema.required).toContain("agent");

    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("tracker://guide");
    expect(uris).toContain("tracker://projects");

    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual([
      "triage-backlog",
      "work-ticket",
    ]);

    const guide = await client.readResource({ uri: "tracker://guide" });
    const guideText = (guide.contents[0] as { text: string }).text;
    expect(guideText).toContain("# Working in the task tracker");
    const fromTool = await ok(client, "get_guide");
    expect(fromTool.markdown).toBe(guideText);

    // The Skills extension publishes the same file.
    const skill = await client.readResource({
      uri: "skill://task-tracker/SKILL.md",
    });
    expect((skill.contents[0] as { text: string }).text).toBe(guideText);
  });

  it("works a ticket through the pipeline with the rules enforced", async () => {
    const { client } = await connect("bot-3");

    await ok(client, "manage_project", {
      action: "create",
      key: "MCP",
      name: "MCP test",
      repos: ["acme/api"],
    });
    await ok(client, "manage_labels", {
      action: "create",
      name: "backend",
      color: "blue",
    });

    const raw = await ok(client, "create_item", {
      project: "MCP",
      title: "webhooks broken",
      type: "bug",
      description: "Deliveries fail and never retry.",
    });
    expect(raw).toMatchObject({ key: "MCP-1", status: "backlog" });
    expect(raw.url).toBe("http://tracker.test/MCP-1");

    const triaged = await ok(client, "triage_item", {
      key: "MCP-1",
      agent: "triager",
      title: "Retry failed webhook deliveries",
      description: "## Acceptance\n- retries with backoff",
      priority: "high",
      labels: ["backend"],
      questions: ["How many retries? (a) 3 (b) 5. I recommend (b)."],
      ready: true,
    });
    expect(triaged).toMatchObject({ status: "triaged", questions: [1] });

    // The question gate holds over MCP, and says why.
    const gated = await tool(client, "move_item", {
      key: "MCP-1",
      to: "todo",
    });
    expect(gated.isError).toBe(true);
    expect(text(gated)).toMatch(/unanswered question/);
    expect(text(gated)).toContain("questions_open");

    const item = await ok(client, "get_item", { key: "MCP-1" });
    const todoMove = (
      item.allowedMoves as { status: string; ok: boolean; reason?: string }[]
    ).find((move) => move.status === "todo");
    expect(todoMove?.ok).toBe(false);
    expect(todoMove?.reason).toBeTruthy();

    await ok(client, "answer_question", {
      key: "MCP-1",
      question: 1,
      answer: "5 retries.",
    });
    await ok(client, "move_item", {
      key: "MCP-1",
      to: "todo",
      note: "answered",
    });

    const work = await ok(client, "find_work", { project: "MCP" });
    expect((work.items as { key: string }[]).map((i) => i.key)).toContain(
      "MCP-1",
    );

    // claim_item needs an agent name.
    const nameless = await tool(client, "claim_item", { key: "MCP-1" });
    expect(nameless.isError).toBe(true);

    const claimed = await ok(client, "claim_item", {
      key: "MCP-1",
      agent: "fixer-1",
      start: true,
    });
    expect(claimed).toMatchObject({
      status: "in_progress",
      started: true,
      claim: { agent: "fixer-1", connectionName: "bot-3" },
    });
    expect(claimed.description).toContain("retries with backoff");

    // Another agent can't take it, but can comment.
    const stolen = await tool(client, "claim_item", {
      key: "MCP-1",
      agent: "fixer-2",
    });
    expect(stolen.isError).toBe(true);
    expect(text(stolen)).toContain("fixer-1");
    await ok(client, "add_comment", {
      key: "MCP-1",
      agent: "fixer-2",
      body: "I can take the tests.",
    });

    await ok(client, "record_work", {
      key: "MCP-1",
      agent: "fixer-1",
      repo: "acme/api",
      branch: "fix/webhook-retry",
    });
    await ok(client, "post_progress", {
      key: "MCP-1",
      agent: "fixer-1",
      repo: "acme/api",
      branch: "fix/webhook-retry",
      body: "Plan: backoff in the worker.",
    });
    const pr = await ok(client, "record_work", {
      key: "MCP-1",
      agent: "fixer-1",
      repo: "acme/api",
      branch: "fix/webhook-retry",
      pr: { number: 12, url: "https://github.com/acme/api/pull/12" },
    });
    expect(pr).toMatchObject({ created: false });
    await ok(client, "move_item", {
      key: "MCP-1",
      agent: "fixer-1",
      to: "in_pr",
    });

    // A follow-up ticket stacked on that PR.
    await ok(client, "create_item", {
      project: "MCP",
      title: "Dead-letter queue for webhooks",
      type: "feature",
      status: "todo",
    });
    await ok(client, "claim_item", {
      key: "MCP-2",
      agent: "fixer-1",
      start: true,
    });
    await ok(client, "record_work", {
      key: "MCP-2",
      agent: "fixer-1",
      repo: "acme/api",
      branch: "feat/dlq",
      stackedOn: "#12",
    });
    await ok(client, "link_items", {
      from: "MCP-1",
      to: "MCP-2",
      kind: "blocks",
    });

    const stack = await ok(client, "get_stack", {
      repo: "acme/api",
      ref: "#12",
    });
    const nodes = stack.nodes as {
      ref: string;
      items: { key: string }[];
    }[];
    expect(nodes.map((n) => n.items.map((i) => i.key))).toEqual([
      ["MCP-1"],
      ["MCP-2"],
    ]);

    const mine = await ok(client, "my_work", { agent: "fixer-1" });
    const minePayload = mine.items as {
      key: string;
      latestProgress: { body: string } | null;
    }[];
    expect(minePayload.map((i) => i.key).sort()).toEqual(["MCP-1", "MCP-2"]);
    expect(
      minePayload.find((i) => i.key === "MCP-1")?.latestProgress?.body,
    ).toBe("Plan: backoff in the worker.");

    // Moving to live releases the claim.
    await ok(client, "move_item", {
      key: "MCP-1",
      agent: "fixer-1",
      to: "in_review",
    });
    await ok(client, "record_work", {
      key: "MCP-1",
      agent: "fixer-1",
      repo: "acme/api",
      branch: "fix/webhook-retry",
      state: "merged",
    });
    const live = await ok(client, "move_item", {
      key: "MCP-1",
      agent: "fixer-1",
      to: "live",
    });
    expect(live).toMatchObject({ status: "live", claim: null });

    // History attributes changes to the agent and its connection.
    const history = await ok(client, "get_history", {
      key: "MCP-1",
      include: ["activity"],
    });
    const actors = (history.entries as { actor?: string }[]).map(
      (entry) => entry.actor,
    );
    expect(actors).toContain("fixer-1");
    expect(actors).toContain("triager");

    const search = await ok(client, "search_items", { query: "webhook" });
    expect((search.items as { key: string }[]).map((i) => i.key)).toContain(
      "MCP-1",
    );

    const pasted = await ok(client, "search_items", {
      query: `webhook ${"-".repeat(60)}`,
    });
    expect((pasted.items as { key: string }[]).map((i) => i.key)).toContain(
      "MCP-1",
    );

    // Holds: park freezes the stage and hides it from find_work.
    await ok(client, "hold_item", {
      key: "MCP-2",
      agent: "fixer-1",
      kind: "parked",
      reason: "Waiting on the queue vendor.",
    });
    const blocked = await tool(client, "move_item", {
      key: "MCP-2",
      to: "in_pr",
    });
    expect(blocked.isError).toBe(true);
    const lifted = await ok(client, "lift_hold", { key: "MCP-2" });
    expect(lifted).toMatchObject({ status: "in_progress", hold: null });

    const ticket = await client.readResource({
      uri: "tracker://items/MCP-1",
    });
    const markdown = (ticket.contents[0] as { text: string }).text;
    expect(markdown).toContain("# MCP-1: Retry failed webhook deliveries");
    expect(markdown).toContain("PR #12 merged");

    const prompt = await client.getPrompt({
      name: "work-ticket",
      arguments: { key: "MCP-2" },
    });
    expect(JSON.stringify(prompt.messages)).toContain("claim_item MCP-2");
  });

  it("validates tool input before calling the domain", async () => {
    const { client } = await connect("bot-input");
    const bad = await tool(client, "get_item", { key: "not a key" });
    expect(bad.isError).toBe(true);
    const missing = await tool(client, "get_item", { key: "NOPE-1" });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/not found/i);
  });

  it("stops answering a revoked connection", async () => {
    const { client, accessToken } = await connect("bot-gone");
    await ok(client, "list_projects");
    const connection = (await listConnections()).find(
      (c) => c.name === "bot-gone",
    );
    await revokeConnection(connection?.id ?? "");
    await expect(client.listTools()).rejects.toThrow();
    const raw = await call(RESOURCE, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(raw.status).toBe(401);
  });

  it("refuses requests for another host or from a foreign web origin", async () => {
    const { accessToken } = await connect("bot-hosts");
    const wrongHost = await call(RESOURCE, {
      method: "POST",
      headers: {
        host: "evil.example",
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(wrongHost.status).toBeGreaterThanOrEqual(400);
    expect(wrongHost.status).not.toBe(401);
    const foreignOrigin = await call(RESOURCE, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(foreignOrigin.status).toBe(403);
  });

  it("serves the guide at /skill.md", async () => {
    const response = await call("/skill.md");
    expect(response.headers.get("content-type")).toContain("text/markdown");
    expect(await response.text()).toContain("name: task-tracker");
  });
});

describe("search_items updatedSince (TT-71)", () => {
  type Found = { key: string; updatedAt: string };

  it("lists what changed since the last look, newest first", async () => {
    const { client } = await connect("bot-since");
    const agent = "watcher";
    const search = async (args: Record<string, unknown>) =>
      (await ok(client, "search_items", {
        project: "SINCE",
        held: "include",
        ...args,
      })) as { items: Found[]; total: number; nextCursor: string | null };
    const keys = (found: { items: Found[] }) => found.items.map((i) => i.key);

    await ok(client, "manage_project", {
      action: "create",
      key: "SINCE",
      name: "Since",
    });
    for (const priority of ["low", "urgent", "medium"]) {
      await ok(client, "create_item", {
        project: "SINCE",
        title: `A ${priority} ticket`,
        type: "bug",
        priority,
      });
    }

    // Every event a manager looks for brings its ticket back, and only it.
    const key = "SINCE-1";
    const branch = { repo: "acme/api", branch: "fix/since" };
    const url = "https://example.com/since";
    const events: [name: string, args: Record<string, unknown>][] = [
      ["update_item", { key, title: "A renamed ticket" }],
      ["add_comment", { key, body: "A comment." }],
      ["post_progress", { key, body: "Some progress." }],
      ["ask_questions", { key, questions: ["First?", "Second?"] }],
      ["answer_question", { key, question: 1, answer: "Yes." }],
      ["withdraw_question", { key, question: 2, reason: "Found it." }],
      ["move_item", { key, to: "todo" }],
      ["claim_item", { key }],
      ["record_work", { key, ...branch }],
      ["record_work", { key, ...branch, state: "merged" }],
      ["add_link", { key, url }],
      ["remove_link", { key, url }],
      ["release_item", { key }],
      ["hold_item", { key, kind: "parked", reason: "Waiting." }],
      ["lift_hold", { key }],
    ];
    // Creation times carry microseconds, so start from a time after them.
    let since = new Date().toISOString();
    for (const [name, args] of events) {
      expect(keys(await search({ updatedSince: since })), name).toEqual([]);
      await ok(client, name, { ...args, agent });
      const changed = await search({ updatedSince: since });
      expect(keys(changed), name).toEqual([key]);
      since = changed.items[0]?.updatedAt ?? "";
    }
    // A shared branch is a change to all its tickets (TT-75).
    const shared = { key: "SINCE-2", ...branch };
    for (const [name, args] of [
      ["record_work", shared],
      ["record_work", { ...shared, state: "closed" }],
      ["remove_work", shared],
    ] as const) {
      expect(keys(await search({ updatedSince: since })), name).toEqual([]);
      await ok(client, name, { ...args, agent });
      const changed = await search({ updatedSince: since });
      expect(keys(changed).sort(), name).toEqual(["SINCE-1", "SINCE-2"]);
      since = changed.items[0]?.updatedAt ?? "";
    }
    // A relation is a change to both its tickets, added or removed (TT-72).
    const link = { from: "SINCE-2", to: "SINCE-3", kind: "blocks" };
    for (const name of ["link_items", "unlink_items"]) {
      expect(keys(await search({ updatedSince: since })), name).toEqual([]);
      await ok(client, name, { ...link, agent });
      const changed = await search({ updatedSince: since });
      expect(keys(changed).sort(), name).toEqual(["SINCE-2", "SINCE-3"]);
      since = changed.items[0]?.updatedAt ?? "";
    }

    // Known times, in an order that neither priority nor rank gives. The
    // newest has microseconds, which the answer cuts off.
    for (const [number, updatedAt] of [
      [1, "2030-01-01T00:00:02Z"],
      [2, "2030-01-01T00:00:01Z"],
      [3, "2030-01-01T00:00:03.123456Z"],
    ] as const) {
      await database.db
        .update(items)
        .set({ updatedAt: sql`${updatedAt}::timestamptz` })
        .where(eq(items.number, number));
    }
    const start = "2030-01-01T00:00:00Z";
    for (const ordering of ["priority", "rank"]) {
      await ok(client, "manage_project", {
        action: "update",
        key: "SINCE",
        ordering,
      });
      const plain = keys(await search({}));
      expect(plain, ordering).toEqual(["SINCE-2", "SINCE-3", "SINCE-1"]);
      const first = await search({ updatedSince: start, limit: 2 });
      expect(keys(first), ordering).toEqual(["SINCE-3", "SINCE-1"]);
      expect(first.total).toBe(3);
      const next = { updatedSince: start, limit: 2, cursor: first.nextCursor };
      const second = await search(next);
      expect(keys(second), ordering).toEqual(["SINCE-2"]);
      expect(second.nextCursor).toBeNull();
    }

    // Later than, not at; the newest time seen never skips a change.
    const at = (updatedSince: string) => search({ updatedSince });
    expect(keys(await at("2030-01-01T00:00:02Z"))).toEqual(["SINCE-3"]);
    expect(keys(await at("2030-01-01T10:00:02+10:00"))).toEqual(["SINCE-3"]);
    const newest = (await at(start)).items[0]?.updatedAt ?? "";
    expect(newest).toBe("2030-01-01T00:00:03.123Z");
    expect(keys(await at(newest))).toEqual(["SINCE-3"]);

    // With other filters, and with a query.
    const low = { updatedSince: start, priority: ["low"] };
    expect(keys(await search(low))).toEqual(["SINCE-1"]);
    const query = { query: "ticket", updatedSince: "2030-01-01T00:00:01Z" };
    expect(keys(await search(query)).sort()).toEqual(["SINCE-1", "SINCE-3"]);

    for (const updatedSince of [
      "yesterday",
      "2030-01-01",
      "2030-13-01T00:00Z",
    ]) {
      const refused = await tool(client, "search_items", { updatedSince });
      expect(refused.isError, updatedSince).toBe(true);
      expect(text(refused)).toContain("2026-12-24T16:19:03.561Z");
    }
  });
});
