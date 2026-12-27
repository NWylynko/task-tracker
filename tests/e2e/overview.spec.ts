import { spawn } from "node:child_process";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { accessToken, expect, test, uniqueKey } from "./fixtures";
import {
  approveInSettings,
  exchangeCode,
  MCP_URL,
  openConnect,
  registerAgent,
  returnedToAgent,
} from "./support/agent";
import { appEnv } from "./support/app-env";
import { seedProjectWithWork } from "./support/seed";
import { serverActions } from "./support/server-actions";
import {
  BASE_URL,
  INTERNAL_PORT,
  NO_READER_URL,
  OVERVIEW_TOKEN,
  REVIEW_AGENT_CLIENT_ID,
} from "./support/settings";

/**
 * TT-87: another program reads the overview with a token of its own. It calls
 * the app directly, so its requests carry no Cloudflare Access token.
 */

const OVERVIEW_URL = `${BASE_URL}/api/overview`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

test("the overview token reads the overview and opens nothing else", async () => {
  const project = uniqueKey();
  const key = await seedProjectWithWork({
    key: project,
    name: "Overview",
    repos: ["acme/web"],
    title: "Seen from outside",
    prs: [Math.floor(Math.random() * 1_000_000_000)],
  });

  const response = await fetch(OVERVIEW_URL, {
    headers: bearer(OVERVIEW_TOKEN),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const overview = (await response.json()) as Record<string, unknown>;
  expect(Object.keys(overview).sort()).toEqual([
    "inWork",
    "later",
    "live",
    "questions",
    "stages",
    "tickets",
    "yours",
  ]);
  expect(overview.stages).toContainEqual({
    project,
    stage: "in_pr",
    merged: false,
    count: 1,
  });
  expect(overview.inWork).toContainEqual({
    key,
    title: "Seen from outside",
    stage: "in_pr",
    by: null,
    since: expect.any(Number) as unknown,
  });
  const { tickets } = overview as { tickets: { shown: unknown[] } };
  expect(tickets.shown).toContainEqual(
    expect.objectContaining({
      key,
      stage: "in_pr",
      claim: null,
      work: [expect.objectContaining({ repo: "acme/web", state: "open" })],
    }),
  );

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const write = await fetch(OVERVIEW_URL, {
      method,
      headers: bearer(OVERVIEW_TOKEN),
    });
    expect(write.status, `${method} /api/overview`).toBe(405);
  }

  const [actionId] = serverActions().values();
  if (!actionId) throw new Error("no Server Action in the build");
  const elsewhere: [string, string, number, Record<string, string>?][] = [
    ["POST", MCP_URL, 401],
    ["GET", `${BASE_URL}/`, 403],
    ["GET", `${BASE_URL}/${key}`, 403],
    ["POST", `${BASE_URL}/settings`, 403, { "next-action": actionId }],
    ["GET", `${BASE_URL}/api/events`, 403],
    ["POST", `${BASE_URL}/api/uploads`, 403],
    ["GET", `${OVERVIEW_URL}/more`, 403],
  ];
  for (const [method, url, status, headers] of elsewhere) {
    const refused = await fetch(url, {
      method,
      headers: { ...bearer(OVERVIEW_TOKEN), ...headers },
    });
    expect(refused.status, `${method} ${url}`).toBe(status);
  }
});

test("nothing but the overview token opens the overview", async ({
  page,
  browser,
}) => {
  // A real agent's token, which works on /mcp.
  const agent = await registerAgent();
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  const code = await openConnect(agentPage, agent.authorizeUrl);
  await approveInSettings(page, code, `overview-${uniqueKey()}`, "E2E Agent");
  const callback = await returnedToAgent(agentPage);
  const { access_token: agentToken } = await exchangeCode(
    agent,
    callback.searchParams.get("code") ?? "",
  );
  await agentContext.close();
  const onMcp = await fetch(MCP_URL, {
    method: "POST",
    headers: bearer(agentToken),
  });
  expect(onMcp.status).not.toBe(401);

  const signedIn = (token: string) => ({ "cf-access-jwt-assertion": token });
  const refused: Record<string, Record<string, string>> = {
    "no token": {},
    "an empty token": { authorization: "Bearer " },
    "a wrong token": bearer("wrong"),
    "a wrong token of the same length": bearer(
      OVERVIEW_TOKEN.replace(/.$/, "X"),
    ),
    "the token without Bearer": { authorization: OVERVIEW_TOKEN },
    "an agent's token": bearer(agentToken),
    "the owner's sign-in": signedIn(await accessToken()),
    "the review agent's sign-in": signedIn(
      await accessToken({ service: REVIEW_AGENT_CLIENT_ID }),
    ),
  };
  for (const [what, headers] of Object.entries(refused)) {
    const response = await fetch(OVERVIEW_URL, { headers });
    expect(response.status, what).toBe(401);
    expect(await response.json(), what).toEqual({ error: "unauthorized" });
  }
});

test("there is no overview until its token is set", async () => {
  for (const headers of [{}, bearer(OVERVIEW_TOKEN), bearer("")]) {
    const response = await fetch(`${NO_READER_URL}/api/overview`, { headers });
    expect(response.status).toBe(404);
  }
});

/** Asks as a program inside the cluster does: plain HTTP, another host name. */
async function askInternally(
  path: string,
  options: { method?: string; token?: string } = {},
) {
  const sending = request({
    host: "127.0.0.1",
    port: INTERNAL_PORT,
    path,
    method: options.method ?? "GET",
    agent: false,
    headers: {
      host: "tracker.internal",
      ...(options.token ? bearer(options.token) : {}),
    },
  });
  sending.end();
  const [response] = (await once(sending, "response")) as [IncomingMessage];
  return {
    status: response.statusCode,
    location: response.headers.location,
    body: await text(response),
  };
}

test("the overview answers on an internal address, and only the overview", async () => {
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      ...appEnv,
      PORT: String(INTERNAL_PORT),
      PUBLIC_URL: "https://tracker.example.com",
      OVERVIEW_TOKEN,
    },
    stdio: "inherit",
  });
  try {
    await expect
      .poll(() =>
        fetch(`http://127.0.0.1:${String(INTERNAL_PORT)}/readyz`).then(
          (response) => response.status,
          () => "refused",
        ),
      )
      .toBe(200);

    const token = OVERVIEW_TOKEN;
    const answer = await askInternally("/api/overview", { token });
    expect(answer).toMatchObject({ status: 200, location: undefined });
    expect(JSON.parse(answer.body)).toHaveProperty("stages");

    // The refusals are the same as on the public address.
    const refused: [string, Parameters<typeof askInternally>[1], number][] = [
      ["/api/overview", {}, 401],
      ["/api/overview", { token: "wrong" }, 401],
      ["/api/overview", { token, method: "POST" }, 405],
      // Pages still need Access, and /mcp still refuses the host itself.
      ["/", { token }, 403],
      ["/api/events", { token }, 403],
      ["/mcp", { token, method: "POST" }, 403],
    ];
    for (const [path, options, status] of refused) {
      const { status: got } = await askInternally(path, options);
      expect(got, `${path} ${JSON.stringify(options)}`).toBe(status);
    }
  } finally {
    server.kill("SIGKILL");
  }
});
