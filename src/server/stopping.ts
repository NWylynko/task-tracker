import { subscribe } from "node:diagnostics_channel";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { logger } from "@/server/logger";

// One per process: instrumentation and the routes are separate bundles, and
// dev hot reloads load this file again.
const globalForStopping = globalThis as unknown as {
  __trackerStopping?: AbortController;
};

function stopping(): AbortController {
  return (globalForStopping.__trackerStopping ??= new AbortController());
}

/**
 * Aborts when the process is told to stop. Next.js then waits for every open
 * request, so one that waits for something to happen must end on this signal.
 * Requests that are doing work should ignore it: they get to finish.
 */
export function stoppingSignal(): AbortSignal {
  return stopping().signal;
}

/**
 * Called once at startup. Next.js has its own handler, which closes the server
 * and exits once every connection has ended. Node leaves two kinds open, for
 * as long as the proxy in front likes, so they are ended here (TT-73):
 * - One that never carried a request. Proxies and browsers open spare ones,
 *   and Node doesn't count those as idle.
 * - One that was busy at the stop and is then used for more requests.
 *
 * Node also closes idle connections at the stop. A proxy that is just sending a
 * request on one loses it, and doesn't send a POST again (TT-80). So the preStop
 * hook in deploy/k8s sends SIGUSR2 before the wait: from then on every
 * answer ends its connection, and none is in use when SIGTERM comes. Only one
 * that got no request in all that time is closed then. A request sent on it in
 * that very moment is still lost, which is rare: it went unused for 10 s (TT-83).
 *
 * Next.js owns the server, so Node's own diagnostics channels say what is open.
 */
export function listenForStop() {
  const unusedConnections = new Set<Socket>();
  const openResponses = new Set<ServerResponse>();
  let connectionsEnding = false;

  subscribe("net.server.socket", (message) => {
    const { socket } = message as { socket: Socket };
    unusedConnections.add(socket);
    socket.once("close", () => unusedConnections.delete(socket));
  });
  subscribe("http.server.request.start", (message) => {
    const { socket, response } = message as {
      socket: Socket;
      response: ServerResponse;
    };
    unusedConnections.delete(socket);
    openResponses.add(response);
    response.once("close", () => openResponses.delete(response));
    if (connectionsEnding) closeAfter(response);
  });

  function endConnections() {
    connectionsEnding = true;
    for (const response of openResponses) closeAfter(response);
  }

  process.once("SIGUSR2", () => {
    logger.info(
      { openRequests: openResponses.size },
      "about to stop: ending each connection with its answer",
    );
    endConnections();
  });

  process.once("SIGTERM", () => {
    // One that has sent something is in the middle of its first request.
    const unused = [...unusedConnections].filter((s) => s.bytesRead === 0);
    logger.info(
      { unusedConnections: unused.length, openRequests: openResponses.size },
      "stopping: closing unused connections, ending live streams and waiting sign-ins",
    );
    for (const socket of unused) socket.destroy();
    endConnections();
    stopping().abort();
  });
}

/** The connection ends with this response, and the client is told so. */
function closeAfter(response: ServerResponse) {
  // Too late once the headers are out. The next request on it is told instead.
  if (!response.headersSent) response.setHeader("connection", "close");
}
