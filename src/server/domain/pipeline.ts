import { ITEM_STATUSES, type HoldKind, type ItemStatus } from "@/lib/enums";
import type { Actor, Reader } from "./actor";

/**
 * The pipeline rules, in one place. Pure functions over a snapshot of an
 * item, so the service layer, the UI and the MCP tools all agree, and the
 * rules are tested exhaustively (pipeline.test.ts).
 */

export type StageInfo = {
  status: ItemStatus;
  label: string;
  /** What the stage means. */
  meaning: string;
};

export const STAGES: readonly StageInfo[] = [
  {
    status: "backlog",
    label: "Backlog",
    meaning:
      "Raw issue (bug report, feature request or improvement idea) waiting for triage.",
  },
  {
    status: "triaged",
    label: "Triaged",
    meaning:
      "Turned into a well-defined ticket ready to hand to an agent; may still have open questions for the owner.",
  },
  {
    status: "todo",
    label: "Todo",
    meaning: "Ready to work on: no open questions. Agents pick work from here.",
  },
  {
    status: "in_progress",
    label: "In Progress",
    meaning: "Claimed and being worked on.",
  },
  {
    status: "in_pr",
    label: "In PR",
    meaning: "A pull request is open; CI and self-review in progress.",
  },
  {
    status: "in_review",
    label: "In Review",
    meaning: "Ready for the owner's review.",
  },
  { status: "live", label: "Live", meaning: "Merged and deployed." },
];

export const STAGE_BY_STATUS: Record<ItemStatus, StageInfo> =
  Object.fromEntries(STAGES.map((stage) => [stage.status, stage])) as Record<
    ItemStatus,
    StageInfo
  >;

export function stageLabel(status: ItemStatus): string {
  return STAGE_BY_STATUS[status].label;
}

export function stageIndex(status: ItemStatus): number {
  return ITEM_STATUSES.indexOf(status);
}

export const HOLD_LABELS: Record<HoldKind, string> = {
  parked: "Parked",
  canceled: "Canceled",
};

/** Stages before Todo, where open questions block moving forward. */
export function isBeforeTodo(status: ItemStatus): boolean {
  return stageIndex(status) < stageIndex("todo");
}

/** The facts about an item the rules need. */
export type ItemSnapshot = {
  key: string;
  status: ItemStatus;
  holdKind: HoldKind | null;
  claimedBy: string | null;
  /** The owner's to do by hand, so no agent claims it (TT-35). */
  owner: boolean;
  openQuestions: number;
};

export type Refusal = {
  code: "held" | "claimed_by_other" | "questions_open" | "no_change";
  reason: string;
  hint: string;
};

/** Whether `actor` may change an item's state (move, edit, hold, record work). */
export function claimRefusal(item: ItemSnapshot, actor: Actor): Refusal | null {
  if (actor.kind === "owner") return null;
  if (item.claimedBy !== null && item.claimedBy !== actor.name) {
    return {
      code: "claimed_by_other",
      reason: `${item.key} is claimed by ${item.claimedBy}.`,
      hint: "Only the claiming agent (or the owner) can change it. You can still comment or ask a question; pick other work with find_work.",
    };
  }
  return null;
}

export function holdRefusal(item: ItemSnapshot): Refusal | null {
  if (item.holdKind === null) return null;
  const label = HOLD_LABELS[item.holdKind].toLowerCase();
  return {
    code: "held",
    reason: `${item.key} is ${label}, so it can't move or be claimed.`,
    hint: "Lift the hold first (lift_hold) if work should continue.",
  };
}

/**
 * Checks a move to `to`. Returns null when allowed. Rules:
 * held items don't move; another agent's claim blocks agents; open questions
 * block leaving Backlog/Triaged for Todo or later.
 */
export function checkMove(
  item: ItemSnapshot,
  to: ItemStatus,
  actor: Actor,
): Refusal | null {
  if (item.status === to) {
    return {
      code: "no_change",
      reason: `${item.key} is already in ${stageLabel(to)}.`,
      hint: "Nothing to do.",
    };
  }
  const held = holdRefusal(item);
  if (held) return held;
  const claimed = claimRefusal(item, actor);
  if (claimed) return claimed;
  if (
    item.openQuestions > 0 &&
    isBeforeTodo(item.status) &&
    !isBeforeTodo(to)
  ) {
    const count = item.openQuestions;
    return {
      code: "questions_open",
      reason: `${item.key} has ${count} unanswered question${count === 1 ? "" : "s"}, so it can't move to ${stageLabel(to)} yet.`,
      hint: "The owner must answer them first (or the asker can withdraw one that no longer applies). Work on something else meanwhile.",
    };
  }
  return null;
}

export type AllowedMove = {
  status: ItemStatus;
  label: string;
  ok: boolean;
  reason?: string;
};

/**
 * Every other stage, with whether `viewer` could move the item there now. A
 * reader is shown the owner's page, so it gets the owner's answer; the move
 * itself is refused before it gets here.
 */
export function allowedMoves(
  item: ItemSnapshot,
  viewer: Actor | Reader,
): AllowedMove[] {
  const actor: Actor =
    viewer.kind === "reader"
      ? { kind: "owner", name: viewer.name, email: "" }
      : viewer;
  return STAGES.filter((stage) => stage.status !== item.status).map((stage) => {
    const refusal = checkMove(item, stage.status, actor);
    return refusal
      ? {
          status: stage.status,
          label: stage.label,
          ok: false,
          reason: refusal.reason,
        }
      : { status: stage.status, label: stage.label, ok: true };
  });
}

/** Effects a successful move has on the claim. */
export function claimAfterMove(
  item: ItemSnapshot,
  to: ItemStatus,
  actor: Actor,
  claim = true,
): "claim" | "release" | "keep" {
  if (to === "live" && item.claimedBy !== null) return "release";
  if (
    claim &&
    to === "in_progress" &&
    actor.kind === "agent" &&
    item.claimedBy === null &&
    !item.owner
  ) {
    return "claim";
  }
  return "keep";
}
