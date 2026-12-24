import { and, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "@/server/db/client";
import {
  itemRelations,
  items,
  projects,
  type RelationKind,
} from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError } from "./errors";
import { linkItemsInput } from "./inputs";
import { findItemId, itemKeyOf, touchItem } from "./item-store";
import { lockLinks, mutation, parseInput } from "./mutation";

/** `related` is symmetric: store it once, with the smaller id first. */
function orient(kind: RelationKind, fromId: string, toId: string) {
  if (kind === "related" && fromId > toId)
    return { fromId: toId, toId: fromId };
  return { fromId, toId };
}

type ItemNode = { id: string; key: string };

/**
 * The keys along stored links of this kind, from one ticket to another, or
 * null when they don't lead there. Takes one step further per query and looks
 * at each ticket once, so a loop that is already stored can't keep it going.
 * With `canceledOnly`, it only follows links from tickets canceled now.
 */
async function linkPath(
  tx: Executor,
  kind: RelationKind,
  start: ItemNode,
  end: ItemNode,
  { canceledOnly = false } = {},
): Promise<string[] | null> {
  const source = alias(items, "source");
  /** Each ticket reached, with the one before it on the way there. */
  const reached = new Map<string, { key: string; previous: string | null }>([
    [start.id, { key: start.key, previous: null }],
  ]);
  let step = [start.id];
  while (step.length > 0 && !reached.has(end.id)) {
    const links = await tx
      .select({
        id: items.id,
        number: items.number,
        projectKey: projects.key,
        previous: itemRelations.fromItemId,
      })
      .from(itemRelations)
      .innerJoin(source, eq(source.id, itemRelations.fromItemId))
      .innerJoin(items, eq(items.id, itemRelations.toItemId))
      .innerJoin(projects, eq(projects.id, items.projectId))
      .where(
        and(
          inArray(itemRelations.fromItemId, step),
          eq(itemRelations.kind, kind),
          canceledOnly ? eq(source.holdKind, "canceled") : undefined,
        ),
      );
    step = [];
    for (const { id, number, projectKey, previous } of links) {
      if (reached.has(id)) continue;
      reached.set(id, { key: itemKeyOf(projectKey, number), previous });
      step.push(id);
    }
  }
  if (!reached.has(end.id)) return null;

  const path: string[] = [];
  let node = reached.get(end.id);
  while (node) {
    path.unshift(node.key);
    node = node.previous ? reached.get(node.previous) : undefined;
  }
  return path;
}

/**
 * TT-49: refuses a `blocks` link that would close a loop, where every ticket
 * waits for another one.
 *
 * Every link counts, also from a blocker that is live, merged or canceled:
 * stages go backwards and cancels are lifted without checking links again, so
 * a loop allowed because one ticket is done could start blocking later.
 */
async function assertNoBlockingLoop(
  tx: Executor,
  from: ItemNode,
  to: ItemNode,
) {
  const path = await linkPath(tx, "blocks", to, from);
  if (!path) return;
  throw new DomainError(
    "conflict",
    path.length === 2
      ? `${to.key} already blocks ${from.key}; two items can't block each other.`
      : `${from.key} can't block ${to.key}: that would close a loop, because these already block each other in turn: ${path.join(" → ")}.`,
    {
      hint: "Links of live and canceled tickets count too. If one of these links is wrong, remove it with unlink_items first.",
    },
  );
}

/**
 * TT-50: refuses to cancel a ticket as a duplicate of one that is itself
 * canceled as a duplicate of it, directly or through other tickets: all of
 * them would be canceled and the work lost.
 *
 * Only tickets canceled now count, because a lifted cancel puts a ticket back
 * on the boards (its `duplicate` link stays). Call it under `lockLinks`.
 */
export async function assertNotDuplicateOfItself(
  tx: Executor,
  item: ItemNode,
  target: ItemNode,
) {
  const path = await linkPath(tx, "duplicate", target, item, {
    canceledOnly: true,
  });
  if (!path) return;
  const through = path.length === 2 ? "" : ` (${path.join(" → ")})`;
  throw new DomainError(
    "conflict",
    `${target.key} is already canceled as a duplicate of ${item.key}${through}, so ${item.key} is the one to keep: canceling it too would lose the work.`,
    {
      hint: `Leave ${item.key} as it is. To keep ${target.key} instead, lift its cancel with lift_hold first, then cancel ${item.key}.`,
    },
  );
}

export async function linkItems(
  actor: Actor,
  raw: unknown,
): Promise<{ from: string; to: string; kind: RelationKind; created: boolean }> {
  const input = parseInput(linkItemsInput, raw);
  return mutation(async (ctx) => {
    await lockLinks(ctx.tx);
    const from = await findItemId(ctx.tx, input.from);
    const to = await findItemId(ctx.tx, input.to);
    if (from.id === to.id) {
      throw new DomainError("invalid", "An item can't be related to itself.");
    }
    if (input.kind === "blocks") await assertNoBlockingLoop(ctx.tx, from, to);
    const { fromId, toId } = orient(input.kind, from.id, to.id);
    const inserted = await ctx.tx
      .insert(itemRelations)
      .values({ fromItemId: fromId, toItemId: toId, kind: input.kind })
      .onConflictDoNothing()
      .returning({ id: itemRelations.id });
    const created = inserted.length > 0;
    if (created) {
      await recordActivity(ctx.tx, from.id, actor, "relation_added", {
        kind: input.kind,
        direction: "outgoing",
        other: to.key,
      });
      await recordActivity(ctx.tx, to.id, actor, "relation_added", {
        kind: input.kind,
        direction: "incoming",
        other: from.key,
      });
      for (const item of [from, to]) {
        await touchItem(ctx.tx, item.id);
        ctx.emit({
          type: "item",
          projectKey: item.projectKey,
          itemKey: item.key,
          change: "relation",
        });
      }
    }
    return { from: from.key, to: to.key, kind: input.kind, created };
  });
}

export async function unlinkItems(
  actor: Actor,
  raw: unknown,
): Promise<{ from: string; to: string; kind: RelationKind; removed: boolean }> {
  const input = parseInput(linkItemsInput, raw);
  return mutation(async (ctx) => {
    await lockLinks(ctx.tx);
    const from = await findItemId(ctx.tx, input.from);
    const to = await findItemId(ctx.tx, input.to);
    const matches =
      input.kind === "related"
        ? or(
            and(
              eq(itemRelations.fromItemId, from.id),
              eq(itemRelations.toItemId, to.id),
            ),
            and(
              eq(itemRelations.fromItemId, to.id),
              eq(itemRelations.toItemId, from.id),
            ),
          )
        : and(
            eq(itemRelations.fromItemId, from.id),
            eq(itemRelations.toItemId, to.id),
          );
    const deleted = await ctx.tx
      .delete(itemRelations)
      .where(and(eq(itemRelations.kind, input.kind), matches))
      .returning({ id: itemRelations.id });
    const removed = deleted.length > 0;
    if (!removed) {
      throw new DomainError(
        "no_change",
        `There is no "${input.kind}" relation from ${from.key} to ${to.key}.`,
      );
    }
    await recordActivity(ctx.tx, from.id, actor, "relation_removed", {
      kind: input.kind,
      direction: "outgoing",
      other: to.key,
    });
    await recordActivity(ctx.tx, to.id, actor, "relation_removed", {
      kind: input.kind,
      direction: "incoming",
      other: from.key,
    });
    for (const item of [from, to]) {
      await touchItem(ctx.tx, item.id);
      ctx.emit({
        type: "item",
        projectKey: item.projectKey,
        itemKey: item.key,
        change: "relation",
      });
    }
    return { from: from.key, to: to.key, kind: input.kind, removed };
  });
}
