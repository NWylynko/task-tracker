import { and, eq, gt, lt, max, min, ne, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "@/server/db/client";
import { items, projects } from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError } from "./errors";
import { rankItemInput } from "./inputs";
import { findItemId, lockItem } from "./item-store";
import { mutation, parseInput } from "./mutation";

/**
 * TT-34: a project's strict order. Ranks are exact decimals, lowest first,
 * unique in their project. New ranks are worked out while holding the
 * project's row, so two changes can't pick the same one. Items are always
 * locked before their project.
 */

/** Highest priority first. */
export const PRIORITY_ORDER = sql`array_position(array['urgent','high','medium','low','none']::item_priority[], ${items.priority})`;

/** The rank after every item of a project; its row must be locked. */
export function bottomRank(projectId: string): SQL {
  return sql`(select coalesce(max(ranked.rank), 0) + 1 from ${items} ranked where ranked.project_id = ${projectId})`;
}

/**
 * Ranks the items that have no rank yet below those that do, in the order
 * find_work gave them: by priority, then the longest waiting.
 */
export async function rankUnranked(tx: Executor, projectId: string) {
  await tx.execute(sql`
    update ${items} set rank = ${bottomRank(projectId)} - 1 + unranked.place
    from (
      select ${items.id} as id, row_number() over (
        order by ${PRIORITY_ORDER}, ${items.statusChangedAt}, ${items.number}
      ) as place
      from ${items}
      where ${items.projectId} = ${projectId} and ${items.rank} is null
    ) unranked
    where ${items.id} = unranked.id`);
}

/**
 * Puts an item right above or below another in its project's ranking. It
 * isn't an edit of the ticket: the revision stays, and an agent may pass on
 * the owner's order for tickets that others have claimed.
 */
export async function rankItem(
  actor: Actor,
  raw: unknown,
): Promise<{ key: string; projectKey: string; changed: boolean }> {
  const input: z.infer<typeof rankItemInput> = parseInput(rankItemInput, raw);
  const target = input.before ?? input.after;
  if (!target || (input.before && input.after)) {
    throw new DomainError("invalid", "Pass one of before and after.", {
      hint: "before ranks the ticket right above another one, after right below it.",
    });
  }
  return mutation(async (ctx) => {
    const { tx } = ctx;
    const item = await lockItem(tx, input.key);
    const [project] = await tx
      .select({ ordering: projects.ordering })
      .from(projects)
      .where(eq(projects.id, item.projectId))
      .for("no key update");
    if (project?.ordering !== "rank") {
      throw new DomainError(
        "invalid",
        `${item.projectKey} orders its tickets by priority, so ${item.key} has no rank.`,
        {
          hint: "Set its priority with update_item. If the owner wants a strict order, switch the project with manage_project (ordering: rank).",
        },
      );
    }
    const other = await findItemId(tx, target);
    if (other.projectKey !== item.projectKey) {
      throw new DomainError(
        "invalid",
        `${other.key} is in another project; each project has its own ranking.`,
      );
    }
    if (other.id === item.id) {
      throw new DomainError(
        "invalid",
        "An item can't be ranked against itself.",
      );
    }
    const [row] = await tx
      .select({ rank: items.rank })
      .from(items)
      .where(eq(items.id, other.id));
    const anchor = row?.rank;
    if (!anchor) throw new Error(`${other.key} has no rank`);

    const others = and(
      eq(items.projectId, item.projectId),
      ne(items.id, item.id),
    );
    const above = input.before !== undefined;
    const [next] = await tx
      .select({ rank: above ? max(items.rank) : min(items.rank) })
      .from(items)
      .where(
        and(others, above ? lt(items.rank, anchor) : gt(items.rank, anchor)),
      );
    const neighbour = next?.rank ?? null;
    const [place] = await tx
      .select({
        // Already there: between the same two.
        same: sql<boolean>`${
          above
            ? sql`${items.rank} < ${anchor}::numeric and (${neighbour}::numeric is null or ${items.rank} > ${neighbour}::numeric)`
            : sql`${items.rank} > ${anchor}::numeric and (${neighbour}::numeric is null or ${items.rank} < ${neighbour}::numeric)`
        }`,
      })
      .from(items)
      .where(eq(items.id, item.id));
    if (!place?.same) {
      await tx
        .update(items)
        .set({
          rank:
            neighbour === null
              ? sql`${anchor}::numeric + ${above ? -1 : 1}`
              : sql`(${anchor}::numeric + ${neighbour}::numeric) * 0.5`,
        })
        .where(eq(items.id, item.id));
      await recordActivity(tx, item.id, actor, "ranked", {
        [above ? "before" : "after"]: other.key,
      });
      ctx.emit({
        type: "item",
        projectKey: item.projectKey,
        itemKey: item.key,
        change: "ranked",
      });
    }
    return {
      key: item.key,
      projectKey: item.projectKey,
      changed: !place?.same,
    };
  });
}
