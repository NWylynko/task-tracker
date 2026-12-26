import "server-only";
import { after } from "next/server";
import { mutation } from "@/server/domain/mutation";
import { askProjects } from "./starter-client";

/** How old the list may be before a page has it asked for again. */
const FRESH_MS = 60_000;

let known: ReadonlySet<string> = new Set();
let askedAt = -Infinity;

/**
 * The projects the starter accepts, as far as this pod knows: a page never
 * waits for the starter. If that is old, it is asked once the page is sent, and
 * open tickets are told when the answer is news. A starter that doesn't answer
 * changes nothing.
 */
export function startableProjects(): ReadonlySet<string> {
  if (Date.now() - askedAt > FRESH_MS) {
    askedAt = Date.now();
    after(refresh);
  }
  return known;
}

async function refresh() {
  const projects = await askProjects();
  if (!projects) return;
  const next = new Set(projects);
  if (next.symmetricDifference(known).size === 0) return;
  known = next;
  await mutation(({ emit }) => {
    emit({ type: "startable_projects" });
    return Promise.resolve();
  });
}
