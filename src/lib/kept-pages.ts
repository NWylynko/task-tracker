import type { TrackerEvent } from "@/server/domain/events";
import { affectsPage } from "./live-relevance";

/**
 * Next.js keeps the pages you leave and shows them as they were when you go
 * back or forward. This remembers which changes were heard of since the last
 * refresh, which throws all kept pages away, to tell whether one is outdated.
 */
export class KeptPages {
  private time = 0;
  /** What changed, and when last. Changes that affect the same pages are one. */
  private changes = new Map<string, { event: TrackerEvent; at: number }>();
  /** When a link last opened each address, so when its page was read. */
  private opened = new Map<string, number>();

  now() {
    return this.time;
  }

  changed(event: TrackerEvent) {
    this.time += 1;
    const project = "projectKey" in event ? event.projectKey : "";
    const change = "change" in event ? event.change : "";
    this.changes.set(`${event.type}:${project}:${change}`, {
      event,
      at: this.time,
    });
  }

  /** A link opened the page: it was read after `since`. */
  open(href: string, since: number) {
    this.opened.set(href, since);
  }

  refreshed() {
    this.changes.clear();
    this.opened.clear();
  }

  /** If it isn't known when the page was read, any change since counts. */
  isOutdated(href: string) {
    const read = this.opened.get(href) ?? 0;
    const { pathname } = new URL(href);
    return [...this.changes.values()].some(
      ({ event, at }) => at > read && affectsPage(event, pathname),
    );
  }
}
