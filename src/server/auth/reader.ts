/** What a reader is told when it tries to change something. */
export const READ_ONLY_REFUSAL =
  "This sign-in is read-only, so nothing was changed.";

/** Route handlers under /api a reader may GET. */
const READER_API = new Set(["/api/events"]);

/**
 * What the proxy lets a reader send: page loads, and Server Actions, where
 * each action decides (run() in actions.ts refuses). Every other write, and
 * any route under /api not listed here, stops before it reaches a handler.
 */
export function readerMaySend(
  method: string,
  pathname: string,
  headers: Headers,
): boolean {
  if (pathname.startsWith("/api/")) {
    return method === "GET" && READER_API.has(pathname);
  }
  if (method === "GET" || method === "HEAD") return true;
  return method === "POST" && headers.has("next-action");
}
