import type { ItemDetail, ItemSummary } from "./queries";

/**
 * TT-15: a ticket with sub-items (canceled ones don't count) is an
 * umbrella. Its work is in the sub-items, so find_work skips it and
 * claim_item points at them. Nothing moves it automatically: whoever
 * finishes the last sub-item moves it to Live.
 */
type Umbrella = Pick<ItemDetail, "key" | "status" | "hold"> & {
  children: Pick<ItemSummary, "key" | "status" | "hold" | "owner">[];
};

function activeChildren(item: Umbrella) {
  return item.children.filter((child) => child.hold?.kind !== "canceled");
}

/** "TT-2's work is in sub-items TT-11, TT-12; claim one of those." */
export function claimInsteadNote(item: Umbrella): string | null {
  const unfinished = activeChildren(item).filter(
    (child) => child.status !== "live" && child.owner === null,
  );
  if (unfinished.length === 0) return null;
  const keys = unfinished.map((child) => child.key).join(", ");
  return unfinished.length === 1
    ? `${item.key}'s work is in sub-item ${keys}; claim that instead.`
    : `${item.key}'s work is in sub-items ${keys}; claim one of those.`;
}

/** Every sub-item is live or canceled (at least one live), but it isn't. */
export function readyToFinish(item: Umbrella): boolean {
  const active = activeChildren(item);
  return (
    item.status !== "live" &&
    item.hold === null &&
    active.length > 0 &&
    active.every((child) => child.status === "live")
  );
}

/** The suggestion for an agent when `readyToFinish`. */
export function finishNote(item: Umbrella): string | null {
  return readyToFinish(item)
    ? `Every sub-item of ${item.key} is live or canceled. If nothing else is left, move ${item.key} to live.`
    : null;
}
