import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Executor, Transaction } from "@/server/db/client";
import { db } from "@/server/db/client";
import { agentStarts, items, projects } from "@/server/db/schema";
import { recordActivity } from "@/server/domain/activity";
import type { OwnerActor } from "@/server/domain/actor";
import { DomainError } from "@/server/domain/errors";
import { agentStartInput } from "@/server/domain/inputs";
import {
  findItemId,
  lockItem,
  type LockedItem,
} from "@/server/domain/item-store";
import {
  mutation,
  parseInput,
  type MutationContext,
} from "@/server/domain/mutation";
import { canBePickedUp } from "@/server/domain/queries";
import { env } from "@/server/env";
import { askState, mayBeWaiting, sendStart } from "./starter-client";

/**
 * TT-86: the owner starts an agent on a ticket.
 *
 * A ticket has at most one unfinished start, which the database enforces. The
 * starter makes one agent per start ID, so everything that isn't certain (a
 * double click, a lost answer, a failure) sends the same ID again. A claim
 * finishes the start; then the ticket's next one gets a new ID.
 */

export type AgentStart = typeof agentStarts.$inferSelect;

/** After this many failures of one start ID, the next click uses a new one. */
const MAX_FAILURES = 2;

const NOT_CONNECTED =
  "The starter isn't connected to the agents, so it started none.";

export async function unfinishedStart(
  tx: Executor,
  itemId: string,
): Promise<AgentStart | undefined> {
  const [start] = await tx
    .select()
    .from(agentStarts)
    .where(and(eq(agentStarts.itemId, itemId), isNull(agentStarts.finishedAt)));
  return start;
}

/** Whether an agent could take the ticket now, as find_work sees it. */
export async function isReadyForAgent(
  tx: Executor,
  itemId: string,
): Promise<boolean> {
  const [ready] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(items.id, itemId), canBePickedUp(tx)));
  return ready !== undefined;
}

/** An agent has claimed the ticket. */
export async function finishAgentStart(tx: Transaction, itemId: string) {
  await tx
    .update(agentStarts)
    .set({ finishedAt: new Date() })
    .where(and(eq(agentStarts.itemId, itemId), isNull(agentStarts.finishedAt)));
}

async function change(
  { tx, emit }: MutationContext,
  item: LockedItem,
  start: AgentStart,
  patch: Partial<typeof agentStarts.$inferInsert>,
): Promise<AgentStart> {
  const [changed] = await tx
    .update(agentStarts)
    .set(patch)
    .where(eq(agentStarts.id, start.id))
    .returning();
  if (!changed) throw new Error("the start is gone");
  emit({
    type: "item",
    projectKey: item.projectKey,
    itemKey: item.key,
    change: "agent_start",
  });
  return changed;
}

/** The starter has an agent for this start: from here on it has a name. */
async function agentKnown(
  ctx: MutationContext,
  item: LockedItem,
  start: AgentStart,
  state: "starting" | "queued" | "running",
  agent: string,
) {
  if (start.agent === null) {
    // Whoever's request found out, it was the owner's click.
    await recordActivity(
      ctx.tx,
      item.id,
      { kind: "owner", name: env().OWNER_NAME, email: "" },
      "agent_started",
      { agent },
    );
  }
  await change(ctx, item, start, { state, agent, error: null });
}

/** Saves the click. Null when an agent is on its way already. */
async function saveClick(key: string): Promise<AgentStart | null> {
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, key);
    let start = await unfinishedStart(ctx.tx, item.id);
    if (start && ["starting", "queued", "running"].includes(start.state))
      return null;
    if (!(await isReadyForAgent(ctx.tx, item.id))) {
      throw new DomainError(
        "conflict",
        `${item.key} isn't ready for an agent, so none was started.`,
        {
          hint: "It has to be in Todo, unclaimed, not held or blocked, without open questions or sub-items.",
        },
      );
    }
    if (start && start.failures >= MAX_FAILURES) {
      await finishAgentStart(ctx.tx, item.id);
      start = undefined;
    }
    if (!start) {
      [start] = await ctx.tx
        .insert(agentStarts)
        .values({ id: randomUUID(), itemId: item.id, state: "sending" })
        .returning();
      if (!start) throw new Error("insert returned no row");
    }
    return change(ctx, item, start, {
      state: "sending",
      agent: null,
      error: null,
      sentAt: new Date(),
    });
  });
}

/**
 * Starts an agent on a ticket. `notice` is what the starter says when it isn't
 * connected. It can hold a sign-in code, so it goes to whoever clicked and
 * nowhere else: not to the database, an event, the history or the log.
 */
export async function startAgent(
  _owner: OwnerActor,
  raw: unknown,
): Promise<{ notice: string | null }> {
  const { key } = parseInput(agentStartInput, raw);
  if (!env().AGENT_STARTER_URL) {
    throw new DomainError("unavailable", "Starting agents isn't set up.");
  }
  const sent = await saveClick(key);
  if (!sent) return { notice: null };
  const answer = await sendStart(key, sent.id);

  await mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, key);
    const start = await unfinishedStart(ctx.tx, item.id);
    // Claimed meanwhile, or another request already knows the agent.
    if (start?.id !== sent.id || start.agent !== null) return;
    if (answer.kind === "accepted") {
      await agentKnown(ctx, item, start, "starting", answer.agent);
      return;
    }
    if (start.state !== "sending") return;
    await change(
      ctx,
      item,
      start,
      answer.kind === "unanswered"
        ? { state: "unanswered" }
        : {
            state: "failed",
            error: answer.kind === "refused" ? answer.reason : NOT_CONNECTED,
          },
    );
  });
  return { notice: answer.kind === "not_connected" ? answer.message : null };
}

/** Asks the starter how a ticket's start is going, and saves what is new. */
export async function checkAgentStart(raw: unknown): Promise<void> {
  const { key } = parseInput(agentStartInput, raw);
  const { id: itemId } = await findItemId(db(), key);
  const asked = await unfinishedStart(db(), itemId);
  if (!asked || asked.state === "failed") return;
  if (asked.state === "sending" && mayBeWaiting(asked.sentAt)) return;
  const answer = await askState(key, asked.id);

  await mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, key);
    const start = await unfinishedStart(ctx.tx, item.id);
    // Claimed or clicked again since it was asked.
    if (
      start?.id !== asked.id ||
      start.sentAt.getTime() !== asked.sentAt.getTime()
    )
      return;
    if (!answer) {
      // The pod that sent it is gone.
      if (start.state === "sending")
        await change(ctx, item, start, { state: "unanswered" });
      return;
    }
    if (answer.state === start.state) return;
    if (answer.state === "failed") {
      await change(ctx, item, start, {
        state: "failed",
        error: answer.error ?? "The starter didn't say why.",
        // Without a name the starter may never have had this start.
        failures: start.failures + (start.agent === null ? 0 : 1),
      });
      return;
    }
    await agentKnown(ctx, item, start, answer.state, answer.agent);
  });
}
