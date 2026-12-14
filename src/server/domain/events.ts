/**
 * Change events, sent with pg_notify inside the mutating transaction (so they
 * fire only on commit) and fanned out to browsers over SSE.
 */
export const EVENTS_CHANNEL = "tracker_events";

export type TrackerEvent =
  | { type: "item"; projectKey: string; itemKey: string; change: string }
  | { type: "project"; projectKey: string }
  | { type: "labels" }
  | { type: "connections" };

export function eventKey(event: TrackerEvent): string {
  switch (event.type) {
    case "item":
      return `item:${event.itemKey}:${event.change}`;
    case "project":
      return `project:${event.projectKey}`;
    case "labels":
    case "connections":
      return event.type;
  }
}
