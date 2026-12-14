import { and, eq } from "drizzle-orm";
import { itemLinks } from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError } from "./errors";
import { addLinkInput, removeLinkInput } from "./inputs";
import { assertMayChange, lockItem, touchItem } from "./item-store";
import { mutation, parseInput } from "./mutation";

/**
 * External links on an item: a URL outside the tracker (https only) with an
 * optional title. The tracker never fetches them.
 */

export type LinkResult = {
  key: string;
  url: string;
  title: string | null;
  /** add: whether anything changed (false when it was already linked as is). */
  changed: boolean;
};

/**
 * Adds a link, or updates its title if the item already links that URL.
 * Adding the same link again changes nothing, so retries are safe.
 */
export async function addLink(actor: Actor, raw: unknown): Promise<LinkResult> {
  const input = parseInput(addLinkInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    assertMayChange(item, actor);
    const [existing] = await ctx.tx
      .select({ id: itemLinks.id, title: itemLinks.title })
      .from(itemLinks)
      .where(and(eq(itemLinks.itemId, item.id), eq(itemLinks.url, input.url)));
    const title = input.title ?? existing?.title ?? null;
    if (existing && existing.title === title) {
      return { key: item.key, url: input.url, title, changed: false };
    }
    if (existing) {
      await ctx.tx
        .update(itemLinks)
        .set({ title })
        .where(eq(itemLinks.id, existing.id));
    } else {
      await ctx.tx.insert(itemLinks).values({
        itemId: item.id,
        url: input.url,
        title,
        addedByKind: actor.kind,
        addedByName: actor.name,
      });
    }
    await recordActivity(ctx.tx, item.id, actor, "link_added", {
      url: input.url,
      ...(title ? { title } : {}),
      ...(existing ? { retitled: true } : {}),
    });
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "link",
    });
    return { key: item.key, url: input.url, title, changed: true };
  });
}

export async function removeLink(
  actor: Actor,
  raw: unknown,
): Promise<LinkResult> {
  const input = parseInput(removeLinkInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    assertMayChange(item, actor);
    const [removed] = await ctx.tx
      .delete(itemLinks)
      .where(and(eq(itemLinks.itemId, item.id), eq(itemLinks.url, input.url)))
      .returning({ title: itemLinks.title });
    if (!removed) {
      throw new DomainError(
        "no_change",
        `${item.key} has no link to ${input.url}.`,
        { hint: "get_item lists the item's links." },
      );
    }
    await recordActivity(ctx.tx, item.id, actor, "link_removed", {
      url: input.url,
    });
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "link",
    });
    return {
      key: item.key,
      url: input.url,
      title: removed.title,
      changed: true,
    };
  });
}
