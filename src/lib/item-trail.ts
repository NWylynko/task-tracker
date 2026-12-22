/**
 * Which list a ticket was opened from (TT-26), so the item page can step to
 * the previous and next ticket in it. Lists are remembered per tab as they
 * looked when a ticket was opened from them, newest first. A few are kept:
 * after a detour (a sub-item, say) the ticket you come back to still finds
 * the list it came from.
 */

const STORAGE_KEY = "item-trails";
const MAX_TRAILS = 5;

export type Neighbours = { previous: string | null; next: string | null };

/** The raw stored value: a string, so it is stable between renders. */
export function readTrails(): string {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return ""; // Storage is blocked; the project's order is used instead.
  }
}

export function parseTrails(raw: string): string[][] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (trail): trail is string[] =>
        Array.isArray(trail) && trail.every((key) => typeof key === "string"),
    );
  } catch {
    return [];
  }
}

/** Remembers the list a ticket is being opened from, in the order shown. */
export function rememberTrail(keys: string[]) {
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([keys, ...parseTrails(readTrails())].slice(0, MAX_TRAILS)),
    );
  } catch {
    // Storage is blocked or full: nothing to remember.
  }
}

/** Neighbours in the newest list holding the ticket, or null if none does. */
export function trailNeighbours(
  trails: string[][],
  key: string,
): Neighbours | null {
  const trail = trails.find((keys) => keys.includes(key));
  if (!trail) return null;
  const index = trail.indexOf(key);
  return {
    previous: trail[index - 1] ?? null,
    next: trail[index + 1] ?? null,
  };
}

/** Neighbours in the project's order, for the tickets seen since loading. */
const projectOrder = new Map<string, Neighbours>();

export function rememberProjectOrder(key: string, neighbours: Neighbours) {
  projectOrder.set(key, neighbours);
}

/** The list the ticket was opened from, else the project's order if known. */
export function neighboursOf(key: string): Neighbours | null {
  return (
    trailNeighbours(parseTrails(readTrails()), key) ??
    projectOrder.get(key) ??
    null
  );
}
