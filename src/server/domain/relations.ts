import { and, eq, or } from "drizzle-orm";
import { itemRelations, type RelationKind } from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError } from "./errors";
import { linkItemsInput } from "./inputs";
import { findItemId, touchItem } from "./item-store";
import { lockLinks, mutation, parseInput } from "./mutation";

/** `related` is symmetric: store it once, with the smaller id first. */
function orient(kind: RelationKind, fromId: string, toId: string) {
  if (kind === "related" && fromId > toId)
    return { fromId: toId, toId: fromId };
  return { fromId, toId };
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
    if (input.kind === "blocks") {
      const [reverse] = await ctx.tx
        .select({ id: itemRelations.id })
        .from(itemRelations)
        .where(
          and(
            eq(itemRelations.fromItemId, to.id),
            eq(itemRelations.toItemId, from.id),
            eq(itemRelations.kind, "blocks"),
          ),
        );
      if (reverse) {
        throw new DomainError(
          "conflict",
          `${to.key} already blocks ${from.key}; two items can't block each other.`,
        );
      }
    }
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
