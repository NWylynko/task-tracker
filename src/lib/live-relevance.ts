import type { TrackerEvent } from "@/server/domain/events";

const BOARD = /^\/projects\/([A-Z][A-Z0-9]{1,9})$/;
const ITEM = /^\/([A-Z][A-Z0-9]{1,9})-\d{1,9}$/;

/**
 * Changes that can alter the sidebar's Inbox or Manual count. A ticket of the
 * owner's becomes ready when its blocker is merged ("work") or its `blocks`
 * link goes ("relation").
 */
const SIDEBAR_CHANGES = [
  "created",
  "questions",
  "moved",
  "held",
  "hold_lifted",
  "updated",
  "work",
  "relation",
];

/** Whether a change could alter what the page at `pathname` shows. */
export function affectsPage(event: TrackerEvent, pathname: string): boolean {
  if (event.type === "labels") return true;
  if (event.type === "startable_projects") return ITEM.test(pathname);
  // Every page of the app has the sidebar with these counts (TT-9).
  if (
    event.type === "item" &&
    SIDEBAR_CHANGES.includes(event.change) &&
    !pathname.startsWith("/connect")
  )
    return true;
  const board = BOARD.exec(pathname);
  if (board) {
    return (
      (event.type === "item" || event.type === "project") &&
      event.projectKey === board[1]
    );
  }
  const item = ITEM.exec(pathname);
  if (item) {
    // The item itself, and its parent, children and relations, which are
    // almost always in the same project.
    return event.type === "item" && event.projectKey === item[1];
  }
  if (pathname === "/" || pathname === "/parked" || pathname === "/canceled") {
    return event.type === "project";
  }
  // Tickets from every project.
  if (["/inbox", "/manual", "/in-progress"].includes(pathname)) return true;
  if (pathname.startsWith("/settings")) return event.type !== "item";
  return false;
}
