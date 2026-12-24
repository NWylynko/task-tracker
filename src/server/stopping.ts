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

/** Called once at startup. Next.js has its own handler, which exits. */
export function listenForStop() {
  process.once("SIGTERM", () => {
    logger.info("stopping: ending live streams and waiting sign-ins");
    stopping().abort();
  });
}
