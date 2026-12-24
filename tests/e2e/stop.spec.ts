import { spawn } from "node:child_process";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import {
  approveInSettings,
  openConnect,
  registerAgent,
  returnedToAgent,
} from "./support/agent";
import { appEnv } from "./support/app-env";
import { STOPPING_PORT, STOPPING_URL } from "./support/settings";

/** A server of this test's own, on the database the others use. */
async function startServer() {
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: { ...appEnv, PORT: String(STOPPING_PORT), PUBLIC_URL: STOPPING_URL },
    stdio: "inherit",
  });
  await expect
    .poll(() =>
      fetch(`${STOPPING_URL}/readyz`).then(
        (response) => response.status,
        () => "refused",
      ),
    )
    .toBe(200);
  return server;
}

/** A sign-in request the server has started on but not fully received. */
async function halfSentRequest() {
  const agent = await registerAgent("Half-sent Agent", STOPPING_URL);
  const authorized = (await (await fetch(agent.authorizeUrl)).json()) as {
    url: string;
  };
  const query = new URL(authorized.url, STOPPING_URL).search.slice(1);
  const body = JSON.stringify({ query });
  const sending = request(`${STOPPING_URL}/connect/start`, {
    method: "POST",
    agent: false,
    headers: { "content-type": "application/json", expect: "100-continue" },
  });
  const answered = once(sending, "response") as Promise<[IncomingMessage]>;
  sending.flushHeaders();
  await once(sending, "continue");
  sending.write(body.slice(0, 20));
  return async () => {
    sending.end(body.slice(20));
    const [response] = await answered;
    return { status: response.statusCode, body: await text(response) };
  };
}

test("a server told to stop lets go of waiting pages, finishes its work and exits", async ({
  page,
  context,
  browser,
}) => {
  const key = uniqueKey();
  await createProject(page, key);
  let server = await startServer();
  const agentContext = await browser.newContext();
  try {
    // Open on the server that stops: a board, a waiting sign-in and a request
    // that is still being sent.
    const watcher = await context.newPage();
    await watcher.goto(`${STOPPING_URL}/projects/${key}`);
    const live = watcher.getByTestId("live-status");
    await expect(live).toHaveAttribute("data-state", "live");
    const agent = await registerAgent("Waiting Agent", STOPPING_URL);
    const agentPage = await agentContext.newPage();
    const code = await openConnect(agentPage, agent.authorizeUrl);
    await expect(agentPage.getByText("Waiting for approval")).toBeVisible();
    const finishSending = await halfSentRequest();

    const exited = once(server, "exit");
    const waitAnswered = agentPage.waitForResponse(/\/connect\/wait/);
    server.kill("SIGTERM");

    await expect(live).toHaveAttribute("data-state", "connecting");
    expect(await (await waitAnswered).json()).toEqual({ status: "pending" });
    expect(server.exitCode, "still finishing its work").toBeNull();
    const finished = await finishSending();
    expect(finished.status, finished.body).toBe(200);
    // 143: Next.js finished its own shutdown after a SIGTERM.
    expect(await exited).toEqual([143, null]);

    // Both happen on another server while these pages have none.
    await createItem(page, "Made while disconnected");
    await approveInSettings(page, code, "waiting-bot", "Waiting Agent");

    server = await startServer();
    await expect(live).toHaveAttribute("data-state", "live");
    await expect(
      watcher.getByRole("link", { name: "Made while disconnected" }),
    ).toBeVisible();
    const callback = await returnedToAgent(agentPage);
    expect(callback.searchParams.get("code")).toBeTruthy();
  } finally {
    await agentContext.close();
    server.kill("SIGKILL");
  }
});
