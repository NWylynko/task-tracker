import "server-only";
import type { AgentStartState } from "@/lib/enums";
import type { Executor } from "@/server/db/client";
import type { ItemSummary } from "@/server/domain/queries";
import { env } from "@/server/env";
import { startableProjects } from "./startable-projects";
import { isReadyForAgent, unfinishedStart } from "./starts";

export type AgentStartView = {
  /** Start has a point now: an agent could take the ticket. */
  canStart: boolean;
  /** Of the ticket's unfinished start. */
  state: AgentStartState | null;
  error: string | null;
};

/** What a ticket's page shows of Start. Null: nothing. Never asks the starter. */
export async function agentStartView(
  tx: Executor,
  item: Pick<ItemSummary, "id" | "projectKey" | "claim">,
): Promise<AgentStartView | null> {
  if (!env().AGENT_STARTER_URL || item.claim) return null;
  const accepted = startableProjects().has(item.projectKey);
  const start = await unfinishedStart(tx, item.id);
  return {
    canStart: accepted && (await isReadyForAgent(tx, item.id)),
    state: start?.state ?? null,
    error: start?.error ?? null,
  };
}
