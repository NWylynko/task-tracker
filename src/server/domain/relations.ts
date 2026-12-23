import { and, eq, inArray, or } from "drizzle-orm";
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
 * TT-49: refuses a `blocks` link that would close a loop, where every ticket
 * waits for another one. Follows the stored links from `to`, one step further
 * per query, looking for `from`. It looks at each ticket once, so a loop that
 * is already stored can't keep it going.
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
  /** Each ticket reached, with the one that blocks it on the way there. */
  const reached = new Map<string, { key: string; blockedBy: string | null }>([
    [to.id, { key: to.key, blockedBy: null }],
  ]);
  let step = [to.id];
  while (step.length > 0 && !reached.has(from.id)) {
    const links = await tx
      .select({
        id: items.id,
        number: items.number,
        projectKey: projects.key,
        blockedBy: itemRelations.fromItemId,
      })
      .from(itemRelations)
      .innerJoin(items, eq(items.id, itemRelations.toItemId))
      .innerJoin(projects, eq(projects.id, items.projectId))
      .where(
        and(
          inArray(itemRelations.fromItemId, step),
          eq(itemRelations.kind, "blocks"),
        ),
      );
    step = [];
    for (const { id, number, projectKey, blockedBy } of links) {
      if (reached.has(id)) continue;
      reached.set(id, { key: itemKeyOf(projectKey, number), blockedBy });
      step.push(id);
    }
  }
  if (!reached.has(from.id)) return;

  const path: string[] = [];
  let node = reached.get(from.id);
  while (node) {
    path.unshift(node.key);
    node = node.blockedBy ? reached.get(node.blockedBy) : undefined;
  }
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
