import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { Agent, get, request, type IncomingMessage } from "node:http";
import { connect } from "node:net";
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

// One after the other: they stop a server on the same port.
test.describe.configure({ mode: "default" });

/** How long the image keeps a connection without requests, in ms. */
async function keepAliveTimeout() {
  const dockerfile = await readFile("Dockerfile", "utf8");
  return /KEEP_ALIVE_TIMEOUT=(\d+)/.exec(dockerfile)?.[1] ?? "";
}

/** A server of this test's own, on the database the others use. */
async function startServer() {
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      ...appEnv,
      PORT: String(STOPPING_PORT),
      PUBLIC_URL: STOPPING_URL,
      KEEP_ALIVE_TIMEOUT: await keepAliveTimeout(),
    },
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

/** A spare connection, as proxies and browsers open: it never sends anything. */
async function unusedConnection() {
  const socket = connect(STOPPING_PORT, "127.0.0.1");
  await once(socket, "connect");
  // The server takes connections in order, so once it answers on a later one
  // it has this one too.
  await (await fetch(`${STOPPING_URL}/healthz`)).text();
  return socket;
}

/** Asks on the agent's one connection. Says if it can be used again. */
async function askAgain(agent: Agent) {
  const [response] = (await once(
    get(`${STOPPING_URL}/healthz`, { agent }),
    "response",
  )) as [IncomingMessage];
  await text(response);
  return response.headers.connection;
}

/** A sign-in request the server has started on but not fully received. */
async function halfSentRequest(connection: Agent | false = false) {
  const agent = await registerAgent("Half-sent Agent", STOPPING_URL);
  const authorized = (await (await fetch(agent.authorizeUrl)).json()) as {
    url: string;
  };
  const query = new URL(authorized.url, STOPPING_URL).search.slice(1);
  const body = JSON.stringify({ query });
  const sending = request(`${STOPPING_URL}/connect/start`, {
    method: "POST",
    agent: connection,
    headers: { "content-type": "application/json", expect: "100-continue" },
  });
  const answered = once(sending, "response") as Promise<[IncomingMessage]>;
  sending.flushHeaders();
  await once(sending, "continue");
  sending.write(body.slice(0, 20));
  return async () => {
    sending.end(body.slice(20));
    const [response] = await answered;
    return {
      status: response.statusCode,
      body: await text(response),
      connection: response.headers.connection,
    };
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

test("a server told to stop closes connections that a proxy keeps open", async () => {
  const server = await startServer();
  // Keeps one connection for all its requests, as a proxy does.
  const proxy = new Agent({ keepAlive: true, maxSockets: 1 });
  const unused = await unusedConnection();
  try {
    expect(await askAgain(proxy)).toBe("keep-alive");
    const finishSending = await halfSentRequest(proxy);

    const exited = once(server, "exit");
    const unusedClosed = once(unused, "close");
    server.kill("SIGTERM");

    await unusedClosed;
    expect(server.exitCode, "still finishing its work").toBeNull();
    const finished = await finishSending();
    expect(finished.status, finished.body).toBe(200);
    // So that the proxy doesn't send its next request on it.
    expect(finished.connection).toBe("close");
    expect(await exited).toEqual([143, null]);
  } finally {
    unused.destroy();
    proxy.destroy();
    server.kill("SIGKILL");
  }
});

test("a server about to stop has proxies move to another one before it closes", async () => {
  // The signal Kubernetes gives, from the manifest: without it a request sent
  // on a kept connection just as SIGTERM closes it is lost.
  const manifest = await readFile("deploy/k8s/deployment.yaml", "utf8");
  expect(manifest).toContain('["sh", "-c", "kill -USR2 1; sleep 10"]');

  const server = await startServer();
  const proxy = new Agent({ keepAlive: true, maxSockets: 1 });
  const busyProxy = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    expect(await askAgain(proxy)).toBe("keep-alive");
    const finishSending = await halfSentRequest(busyProxy);

    server.kill("SIGUSR2");

    await expect.poll(() => askAgain(proxy)).toBe("close");
    const finished = await finishSending();
    expect(finished.status, finished.body).toBe(200);
    expect(finished.connection).toBe("close");
    // It still takes requests: some arrive until it is out of the Service.
    expect((await fetch(`${STOPPING_URL}/readyz`)).status).toBe(200);
    expect(server.exitCode).toBeNull();

    const exited = once(server, "exit");
    server.kill("SIGTERM");
    expect(await exited).toEqual([143, null]);
  } finally {
    proxy.destroy();
    busyProxy.destroy();
    server.kill("SIGKILL");
  }
});

test("a proxy closes an idle connection before the server does, except at a stop", async () => {
  const server = await startServer();
  const idle = connect(STOPPING_PORT, "127.0.0.1");
  try {
    idle.write("GET /healthz HTTP/1.1\r\nhost: localhost\r\n\r\n");
    const [answer] = (await once(idle, "data")) as [Buffer];
    // What Node tells the client is what it does. cloudflared, like Go's own
    // proxy, closes after 90 s: a request sent just as the server closes is lost.
    const seconds = /^keep-alive: timeout=(\d+)/im.exec(answer.toString())?.[1];
    expect(Number(seconds)).toBeGreaterThan(90);

    const exited = once(server, "exit");
    const closed = once(idle, "close");
    server.kill("SIGTERM");
    await closed;
    expect(await exited).toEqual([143, null]);
  } finally {
    idle.destroy();
    server.kill("SIGKILL");
  }
});
