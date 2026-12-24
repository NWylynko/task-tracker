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
 * Next.js owns the server, so Node's own diagnostics channels say what is open.
 */
export function listenForStop() {
  const unusedConnections = new Set<Socket>();
  const openResponses = new Set<ServerResponse>();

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
    if (stoppingSignal().aborted) closeAfter(response);
  });

  process.once("SIGTERM", () => {
    // One that has sent something is in the middle of its first request.
    const unused = [...unusedConnections].filter((s) => s.bytesRead === 0);
    logger.info(
      { unusedConnections: unused.length, openRequests: openResponses.size },
      "stopping: closing unused connections, ending live streams and waiting sign-ins",
    );
    for (const socket of unused) socket.destroy();
    for (const response of openResponses) closeAfter(response);
    stopping().abort();
  });
}

/** The connection ends with this response, and the client is told so. */
function closeAfter(response: ServerResponse) {
  // Too late once the headers are out. The next request on it is told instead.
  if (!response.headersSent) response.setHeader("connection", "close");
}
