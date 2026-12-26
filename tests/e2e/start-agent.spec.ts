import { spawn, type ChildProcess } from "node:child_process";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import postgres from "postgres";
import { startStarterStub, type StarterStub } from "../support/starter-stub";
import { accessToken, expect, signInOwner, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";
import { appEnv } from "./support/app-env";
import { callAction, callActionAt } from "./support/server-actions";
import {
  BASE_URL,
  DATABASE_URL,
  REVIEW_AGENT_CLIENT_ID,
  STARTER_APP_PORT,
  STARTER_APP_URL,
} from "./support/settings";

/**
 * TT-86: Start on a ticket starts one agent. The app under test is a server of
 * this file's own, with a stub as its starter. The agents use the server the
 * other tests share, on the same database, as with two pods.
 */

// One after the other: they share that server.
test.describe.configure({ mode: "default" });

let starter: StarterStub;
let app: ChildProcess;
let log = "";
/** The starter's list is read once a minute, so all of it is there up front. */
let accepted: string[];
const sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });

test.beforeAll(async () => {
  accepted = Array.from({ length: 10 }, () => uniqueKey("ST"));
  starter = await startStarterStub([...accepted]);
  app = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      ...appEnv,
      LOG_LEVEL: "trace",
      PORT: String(STARTER_APP_PORT),
      PUBLIC_URL: STARTER_APP_URL,
      CF_ACCESS_REVIEW_AGENT_CLIENT_ID: REVIEW_AGENT_CLIENT_ID,
      AGENT_STARTER_URL: starter.url,
    },
  });
  for (const stream of [app.stdout, app.stderr])
    stream?.on("data", (chunk: Buffer) => (log += chunk.toString()));
  await expect
    .poll(() =>
      fetch(`${STARTER_APP_URL}/readyz`).then(
        (response) => response.status,
        () => "refused",
      ),
    )
    .toBe(200);
});

test.afterAll(async () => {
  app.kill("SIGKILL");
  await starter.close();
  await sql.end();
});

type Agent = Awaited<ReturnType<typeof signInAgent>>;

/** An agent with a project of its own that the starter accepts. */
async function setUp(browser: Browser, page: Page) {
  const project = accepted.pop();
  if (!project) throw new Error("no accepted project left");
  const agent = await signInAgent(browser, page, `starts-${project}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key: project,
    name: `Starts ${project}`,
  });
  return { agent, project };
}

async function newTicket(
  agent: Agent,
  project: string,
  options: Record<string, unknown> = {},
) {
  const { key } = await callTool(agent, "create_item", {
    project,
    title: "Add a dark mode",
    type: "feature",
    status: "todo",
    ...options,
  });
  return String(key);
}

const open = (page: Page, ticket: string) =>
  page.goto(`${STARTER_APP_URL}/${ticket}`);
const claimBox = (page: Page) => page.getByRole("region", { name: "Claim" });
const startButton = (page: Page) =>
  page.getByRole("button", { name: "Start", exact: true });
const history = (page: Page) => page.getByRole("list", { name: "History" });
const idsSent = (ticket: string) =>
  new Set(starter.startsOf(ticket).map(({ startId }) => startId));

/** An event reaches the page as soon as it is live. */
async function live(page: Page) {
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
}

/** Every table that has the text in any of its rows. */
async function tablesWith(text: string) {
  const tables = await sql<{ name: string }[]>`
    select quote_ident(schemaname) || '.' || quote_ident(tablename) as name
    from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`;
  const found: string[] = [];
  for (const { name } of tables) {
    const [row] = await sql.unsafe(
      `select 1 from ${name} t where t::text like $1 limit 1`,
      [`%${text}%`],
    );
    if (row) found.push(name);
  }
  return found;
}

test("one click starts one agent, and the ticket follows it until the claim", async ({
  page,
  context,
  browser,
}) => {
  test.slow();
  const { agent, project } = await setUp(browser, page);
  const ticket = await newTicket(agent, project);
  const name = ticket.toLowerCase();
  const other = await context.newPage();
  await open(page, ticket);
  await open(other, ticket);
  await expect(startButton(other)).toBeVisible();
  await live(other);

  // A double click here, while a request of the second tab arrives as well.
  await Promise.all([
    startButton(page).dblclick(),
    callActionAt(
      page.request,
      `${STARTER_APP_URL}/${ticket}`,
      await accessToken(),
      "startAgentAction",
      { key: ticket },
    ),
  ]);
  for (const tab of [page, other]) {
    await expect(claimBox(tab)).toContainText("Starting");
    await expect(startButton(tab)).toHaveCount(0);
  }
  expect(idsSent(ticket).size).toBe(1);
  await expect(history(other)).toContainText(`Owner started the agent ${name}`);
  await expect(history(other).getByText("started the agent")).toHaveCount(1);

  // It can wait for hours: live, and after a reload.
  starter.setState(ticket, "queued");
  await expect(claimBox(other)).toContainText("Waiting for a slot", {
    timeout: 20_000,
  });
  await page.reload();
  await expect(claimBox(page)).toContainText("Waiting for a slot");
  await expect(startButton(page)).toHaveCount(0);

  // The agent claims its ticket, and the Claim box takes over.
  await callTool(agent, "claim_item", {
    key: ticket,
    agent: name,
    start: true,
  });
  for (const tab of [page, other]) {
    await expect(tab.getByTestId("claimed-by")).toHaveText(name);
    await expect(tab.getByTestId("agent-start")).toHaveCount(0);
  }

  // Back in Todo with its agent gone, it can be started anew.
  await callTool(agent, "move_item", { key: ticket, agent: name, to: "todo" });
  await callTool(agent, "release_item", { key: ticket, agent: name });
  starter.agents.delete(ticket);
  await startButton(page).click();
  await expect(claimBox(page)).toContainText("Starting");
  await expect.poll(() => idsSent(ticket).size).toBe(2);
});

test("a failed start says why, and the next click tries the same one again", async ({
  page,
  browser,
}) => {
  const { agent, project } = await setUp(browser, page);
  const ticket = await newTicket(agent, project);
  await open(page, ticket);
  starter.refuseNext(ticket, 409, "An agent called night-owl has this ticket.");
  await startButton(page).click();
  await expect(claimBox(page).getByRole("alert")).toHaveText(
    "An agent called night-owl has this ticket.",
  );

  await startButton(page).click();
  await expect(claimBox(page)).toContainText("Starting");
  await expect(claimBox(page).getByRole("alert")).toHaveCount(0);
  await expect
    .poll(() => starter.agents.get(ticket)?.state, "it has an agent")
    .toBe("starting");

  // The agent fails before it claims, and the open page says so by itself.
  starter.setState(ticket, "failed", "The machine it ran on went away.");
  await expect(claimBox(page).getByRole("alert")).toHaveText(
    "The machine it ran on went away.",
    { timeout: 20_000 },
  );
  await page.reload();
  await expect(claimBox(page).getByRole("alert")).toHaveText(
    "The machine it ran on went away.",
  );
  await startButton(page).click();
  await expect(claimBox(page)).toContainText("Starting");
  await expect.poll(() => starter.startsOf(ticket).length).toBe(3);
  expect(idsSent(ticket).size).toBe(1);
});

test("a sign-in code is shown to whoever clicked, and kept nowhere", async ({
  page,
  context,
  browser,
}) => {
  const { agent, project } = await setUp(browser, page);
  const ticket = await newTicket(agent, project);
  const code = `CODE-${uniqueKey()}`;
  const events: string[] = [];
  const listening = await sql.listen("tracker_events", (payload) =>
    events.push(payload),
  );
  const other = await context.newPage();
  await open(page, ticket);
  await open(other, ticket);
  await live(other);

  starter.refuseNext(
    ticket,
    503,
    `Not connected. Approve ${code}, then retry.`,
  );
  await startButton(page).click();
  await expect(claimBox(page).getByRole("alert")).toContainText(code);

  // Everyone else hears only that it failed, and so does a reload.
  const kept = "The starter isn't connected to the agents, so it started none.";
  await expect(claimBox(other).getByRole("alert")).toHaveText(kept);
  expect(await other.content()).not.toContain(code);
  await page.reload();
  await expect(claimBox(page).getByRole("alert")).toHaveText(kept);
  expect(await page.content()).not.toContain(code);

  expect(events.filter((event) => event.includes(ticket))).not.toEqual([]);
  expect(events.join("\n")).not.toContain(code);
  expect(await tablesWith(ticket.split("-")[0] ?? "")).toContain(
    "public.projects",
  );
  expect(await tablesWith(code)).toEqual([]);
  expect(
    JSON.stringify(await callTool(agent, "get_history", { key: ticket })),
  ).not.toContain(code);
  expect(log).toContain("the starter refused a start");
  expect(log).not.toContain(code);
  await listening.unlisten();
});

test("the button is only where an agent could take the ticket", async ({
  page,
  browser,
  request,
}) => {
  test.slow();
  const { agent, project } = await setUp(browser, page);
  const ready = await newTicket(agent, project);
  const blocked = await newTicket(agent, project);
  await callTool(agent, "link_items", {
    from: ready,
    to: blocked,
    kind: "blocks",
  });
  const parent = await newTicket(agent, project);
  const child = await newTicket(agent, project, { parent });
  const claimed = await newTicket(agent, project);
  await callTool(agent, "claim_item", { key: claimed, agent: "someone" });
  const asked = await newTicket(agent, project);
  await callTool(agent, "ask_questions", { key: asked, questions: ["Blue?"] });
  const parked = await newTicket(agent, project);
  const owner = await accessToken();
  await callAction(request, owner, "holdItemAction", {
    key: parked,
    kind: "parked",
    reason: "Later",
  });
  const manual = await newTicket(agent, project, { owner: true });
  const triaged = await newTicket(agent, project, { status: "triaged" });

  const { items } = await callTool(agent, "find_work", { project });
  const offered = (items as { key: string }[]).map(({ key }) => key);
  expect(offered.sort()).toEqual([ready, child].sort());

  await open(page, ready);
  await expect(startButton(page)).toBeVisible();
  for (const ticket of [
    ready,
    blocked,
    parent,
    child,
    claimed,
    asked,
    parked,
    manual,
    triaged,
  ]) {
    await open(page, ticket);
    await expect(startButton(page), ticket).toHaveCount(
      offered.includes(ticket) ? 1 : 0,
    );
  }

  // An old page still has the button. The server looks again.
  const refused = await callActionAt(
    request,
    `${STARTER_APP_URL}/${asked}`,
    owner,
    "startAgentAction",
    { key: asked },
  );
  expect(refused).toContain("isn't ready for an agent");
  expect(starter.startsOf(asked)).toEqual([]);

  // A project the starter doesn't know, and an app without a starter.
  const elsewhere = uniqueKey("NO");
  await callTool(agent, "manage_project", {
    action: "create",
    key: elsewhere,
    name: "Not accepted",
  });
  await open(page, await newTicket(agent, elsewhere));
  await expect(claimBox(page)).toContainText("Unclaimed");
  await expect(startButton(page)).toHaveCount(0);
  await page.goto(`${BASE_URL}/${ready}`);
  await expect(claimBox(page)).toContainText("Unclaimed");
  await expect(startButton(page)).toHaveCount(0);
  expect(
    await callAction(request, owner, "startAgentAction", { key: ready }),
  ).toContain("Starting agents isn't set up");
});

test("only the owner can start an agent", async ({
  page,
  browser,
  request,
}) => {
  const { agent, project } = await setUp(browser, page);
  const ticket = await newTicket(agent, project);
  const before = starter.startsInAll();
  const saved = () => sql`select * from agent_starts order by id`;
  const rows = await saved();
  const reader = await accessToken({ service: REVIEW_AGENT_CLIENT_ID });
  const start = (path: string, token: string | null) =>
    callActionAt(
      request,
      `${STARTER_APP_URL}${path}`,
      token,
      "startAgentAction",
      { key: ticket },
    );

  // The paths Cloudflare Access lets through, and one it doesn't.
  for (const path of [
    "/connect",
    "/connect/start",
    "/mcp",
    "/api/auth/oauth2/token",
    "/skill.md",
    "/healthz",
    "/readyz",
    "/.well-known/oauth-protected-resource",
    `/${ticket}`,
  ]) {
    const answer = await start(path, null);
    expect(answer, path).not.toContain('"ok":true');
    expect(await start(path, "not-a-token"), path).not.toContain('"ok":true');
    expect(await start(path, reader), path).not.toContain('"ok":true');
  }
  expect(await start(`/${ticket}`, reader)).toContain(
    "This sign-in is read-only",
  );

  // The route that asks for news is the owner's too.
  for (const signIn of ["", reader]) {
    const response = await request.post(`${STARTER_APP_URL}/api/agent-starts`, {
      headers: {
        origin: STARTER_APP_URL,
        "cf-access-jwt-assertion": signIn,
      },
      data: { key: ticket },
    });
    expect(response.status()).toBe(403);
  }

  // Agents have no tool for it, and taking a ticket doesn't start another.
  const { tools } = await agent.listTools();
  expect(tools.map((tool) => tool.name)).toContain("claim_item");
  expect(tools.filter(({ name }) => /start|spawn|launch/i.test(name))).toEqual(
    [],
  );
  await callTool(agent, "claim_item", { key: ticket, start: true, agent: "a" });

  expect(starter.startsInAll()).toBe(before);
  expect(await saved()).toEqual(rows);

  // The owner's same request works, so it was the sign-in that refused.
  const own = await newTicket(agent, project);
  expect(
    await callActionAt(
      request,
      `${STARTER_APP_URL}/connect`,
      await accessToken(),
      "startAgentAction",
      { key: own },
    ),
  ).toContain('"ok":true');
  expect(starter.startsInAll()).toBe(before + 1);
});

test("a starter that hangs never holds up a ticket", async ({ browser }) => {
  test.slow();
  // An app that has never heard from its starter.
  const silent = await startStarterStub([]);
  silent.silent = true;
  const port = STARTER_APP_PORT + 1;
  const url = `http://127.0.0.1:${String(port)}`;
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      ...appEnv,
      PORT: String(port),
      PUBLIC_URL: url,
      AGENT_STARTER_URL: silent.url,
    },
    stdio: "ignore",
  });
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext();
    await signInOwner(context);
    const page = await context.newPage();
    const { agent, project } = await setUp(browser, page);
    const ticket = await newTicket(agent, project);
    await expect
      .poll(() =>
        fetch(`${url}/readyz`).then(
          (r) => r.status,
          () => 0,
        ),
      )
      .toBe(200);
    /** Until the whole response is in, not only its first part. */
    const loadTime = async (address: string) => {
      const started = performance.now();
      const response = await page.request.get(address);
      expect(response.status()).toBe(200);
      expect(await response.text()).toContain("Add a dark mode");
      return performance.now() - started;
    };
    expect(await loadTime(`${url}/${ticket}`)).toBeLessThan(3_000);
    expect(await loadTime(`${url}/${ticket}`)).toBeLessThan(3_000);

    // One that worked, and hangs from the click on.
    await open(page, ticket);
    await expect(startButton(page)).toBeVisible();
    starter.silent = true;
    await startButton(page).click();
    await expect(claimBox(page)).toContainText("Starting");
    await expect.poll(() => starter.startsOf(ticket).length).toBe(1);
    expect(await loadTime(`${STARTER_APP_URL}/${ticket}`)).toBeLessThan(3_000);
    await expect(claimBox(page).getByRole("alert")).toContainText(
      "didn't answer in time",
      { timeout: 30_000 },
    );
    await expect(startButton(page)).toBeVisible();

    // It did get the first one. The same ID again, so there is one agent.
    starter.silent = false;
    await startButton(page).click();
    await expect(history(page)).toContainText("started the agent");
    expect(idsSent(ticket).size).toBe(1);
  } finally {
    starter.silent = false;
    server.kill("SIGKILL");
    await silent.close();
    await context?.close();
  }
});
