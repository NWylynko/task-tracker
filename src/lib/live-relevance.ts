import type { TrackerEvent } from "@/server/domain/events";

const BOARD = /^\/projects\/([A-Z][A-Z0-9]{1,9})$/;
const ITEM = /^\/([A-Z][A-Z0-9]{1,9})-\d{1,9}$/;

/** Whether a change could alter what the page at `pathname` shows. */
export function affectsPage(event: TrackerEvent, pathname: string): boolean {
  if (event.type === "labels") return true;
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
  if (pathname === "/manual" || pathname === "/in-progress") return true;
  if (pathname.startsWith("/settings")) return event.type !== "item";
  return false;
}
