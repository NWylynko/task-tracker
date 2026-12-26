/**
 * Enum values shared by the database schema, the domain layer and client
 * components. Kept free of server imports so the browser bundle can use them.
 */
export const ITEM_TYPES = ["bug", "feature", "improvement"] as const;
export const ITEM_PRIORITIES = [
  "urgent",
  "high",
  "medium",
  "low",
  "none",
] as const;
/** Pipeline stages, in order. */
export const ITEM_STATUSES = [
  "backlog",
  "triaged",
  "todo",
  "in_progress",
  "in_pr",
  "in_review",
  "live",
] as const;
export const HOLD_KINDS = ["parked", "canceled"] as const;
export const RELATION_KINDS = ["blocks", "related", "duplicate"] as const;
export const WORK_STATES = ["open", "merged", "closed"] as const;
export const COMMENT_KINDS = ["discussion", "progress"] as const;
export const ACTOR_KINDS = ["owner", "agent"] as const;
/** How far a click on Start got (src/server/agent-starts). */
export const AGENT_START_STATES = [
  /** Saved, and being sent to the starter. */
  "sending",
  /** The starter didn't answer, so there may or may not be an agent. */
  "unanswered",
  "starting",
  "queued",
  "running",
  "failed",
] as const;
export const LABEL_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "indigo",
  "purple",
  "pink",
] as const;

export type ItemType = (typeof ITEM_TYPES)[number];
/** How a project orders its tickets: by priority, or in one strict ranking. */
export const PROJECT_ORDERINGS = ["priority", "rank"] as const;
export type ProjectOrdering = (typeof PROJECT_ORDERINGS)[number];

export type ItemPriority = (typeof ITEM_PRIORITIES)[number];
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export type HoldKind = (typeof HOLD_KINDS)[number];
export type RelationKind = (typeof RELATION_KINDS)[number];
export type WorkState = (typeof WORK_STATES)[number];
export type CommentKind = (typeof COMMENT_KINDS)[number];
export type ActorKind = (typeof ACTOR_KINDS)[number];
export type AgentStartState = (typeof AGENT_START_STATES)[number];
export type LabelColor = (typeof LABEL_COLORS)[number];
