/**
 * Change events, sent with pg_notify inside the mutating transaction (so they
 * fire only on commit) and fanned out to browsers over SSE.
 */
export const EVENTS_CHANNEL = "tracker_events";

export type TrackerEvent =
  | { type: "item"; projectKey: string; itemKey: string; change: string }
  | { type: "project"; projectKey: string }
  | { type: "labels" }
  | { type: "connections" }
  /** The projects whose tickets have a Start button (TT-86). */
  | { type: "startable_projects" };

export function eventKey(event: TrackerEvent): string {
  switch (event.type) {
    case "item":
      return `item:${event.itemKey}:${event.change}`;
    case "project":
      return `project:${event.projectKey}`;
    case "labels":
    case "connections":
    case "startable_projects":
      return event.type;
  }
}
