import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";

export type StarterState = "starting" | "queued" | "running" | "failed";

/**
 * Stands in for the starter (TT-86) and follows its interface: the same start
 * ID gives the same agent, and a new one is refused while the ticket has an
 * agent. It starts nothing.
 */
export async function startStarterStub(projects: string[]) {
  /** By ticket: the agent there is, and the start it came from. */
  const agents = new Map<
    string,
    { startId: string; state: StarterState; error?: string }
  >();
  /** What the next POST /start for a ticket gets instead of an agent. */
  const refusals = new Map<string, { status: number; error: string }[]>();
  /** Tickets whose next POST makes the agent, but loses the answer. */
  const lost = new Set<string>();
  const starts: { ticket: string; startId: string }[] = [];
  const held: ServerResponse[] = [];
  const stub = {
    url: "",
    agents,
    lost,
    /** While true, it takes requests and never answers. */
    silent: false,
    /** Every POST /start for a ticket. */
    startsOf: (ticket: string) => starts.filter((s) => s.ticket === ticket),
    startsInAll: () => starts.length,
    refuseNext(ticket: string, status: number, error: string) {
      refusals.set(ticket, [
        ...(refusals.get(ticket) ?? []),
        { status, error },
      ]);
    },
    setState(ticket: string, state: StarterState, error?: string) {
      const agent = agents.get(ticket);
      if (!agent) throw new Error(`the stub has no agent for ${ticket}`);
      agents.set(ticket, {
        startId: agent.startId,
        state,
        ...(error ? { error } : {}),
      });
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };

  const server = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    };
    const url = new URL(request.url ?? "/", "http://starter");
    void (async () => {
      const isStart = request.method === "POST" && url.pathname === "/start";
      const asked = isStart
        ? ((await json(request)) as { ticket: string; startId: string })
        : undefined;
      if (asked) starts.push(asked);
      if (stub.silent) {
        held.push(response);
        return;
      }
      if (request.method === "GET" && url.pathname === "/projects") {
        send(200, { projects });
        return;
      }
      if (asked) {
        const { ticket, startId } = asked;
        if (Object.keys(asked).sort().join() !== "startId,ticket") {
          send(400, { error: "A start has a ticket and a startId." });
          return;
        }
        const refusal = refusals.get(ticket)?.shift();
        if (refusal) {
          send(refusal.status, { error: refusal.error });
          return;
        }
        const name = ticket.toLowerCase();
        const agent = agents.get(ticket);
        if (agent && agent.startId !== startId) {
          send(409, { error: `There is already an agent: ${name}.` });
          return;
        }
        if (!agent || agent.state === "failed")
          agents.set(ticket, { startId, state: "starting" });
        if (lost.delete(ticket)) {
          response.destroy();
          return;
        }
        send(202, { agent: name });
        return;
      }
      const startId = /^\/starts\/([^/]+)$/.exec(url.pathname)?.[1];
      const ticket = url.searchParams.get("ticket") ?? "";
      if (request.method === "GET" && startId) {
        const agent = agents.get(ticket);
        send(200, {
          agent: ticket.toLowerCase(),
          ...(agent?.startId === startId
            ? {
                state: agent.state,
                ...(agent.error ? { error: agent.error } : {}),
              }
            : { state: "failed", error: "There is no agent for this start." }),
        });
        return;
      }
      send(404, { error: "The starter doesn't do that." });
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  stub.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return stub;
}

export type StarterStub = Awaited<ReturnType<typeof startStarterStub>>;
