import { activity } from "@/server/db/schema";
import type { Executor } from "@/server/db/client";
import { actorConnectionId, type Actor } from "./actor";

/** Activity kinds; `data` holds the details (from/to values, notes). */
export type ActivityKind =
  | "created"
  | "updated"
  | "labels_changed"
  | "moved"
  | "ranked"
  | "held"
  | "hold_lifted"
  | "claimed"
  | "released"
  | "agent_started"
  | "question_asked"
  | "question_answered"
  | "question_withdrawn"
  | "relation_added"
  | "relation_removed"
  | "link_added"
  | "link_removed"
  | "work_recorded"
  | "work_updated"
  | "work_removed"
  | "attachment_added"
  | "attachment_removed";

export async function recordActivity(
  tx: Executor,
  itemId: string,
  actor: Actor,
  kind: ActivityKind,
  data: Record<string, unknown> = {},
) {
  await tx.insert(activity).values({
    itemId,
    actorKind: actor.kind,
    actorName: actor.name,
    actorConnectionId: actorConnectionId(actor),
    kind,
    data,
  });
}
