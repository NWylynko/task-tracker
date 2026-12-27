import { and, eq, ne } from "drizzle-orm";
import { comments, items, projects } from "@/server/db/schema";
import { actorConnectionId, type Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import { addCommentInput, editCommentInput, postProgressInput } from "./inputs";
import { assertMayChange, findItemId, lockItem, touchItem } from "./item-store";
import { applyUpdate } from "./items";
import { mutation, parseInput } from "./mutation";
import { workOf, workRef } from "./work";

export type CommentResult = { key: string; projectKey: string; id: string };

/** A discussion comment. Anyone may comment on any item. */
export async function addComment(
  actor: Actor,
  raw: unknown,
): Promise<CommentResult> {
  const input = parseInput(addCommentInput, raw);
  return mutation(async (ctx) => {
    const item = await findItemId(ctx.tx, input.key);
    const [created] = await ctx.tx
      .insert(comments)
      .values({
        itemId: item.id,
        kind: "discussion",
        body: input.body,
        authorKind: actor.kind,
        authorName: actor.name,
        authorConnectionId: actorConnectionId(actor),
      })
      .returning({ id: comments.id });
    if (!created) throw new Error("insert returned no row");
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "comment",
    });
    return { key: item.key, projectKey: item.projectKey, id: created.id };
  });
}

/**
 * A short progress update from the agent working the ticket, attached to the
 * branch/PR it is about. With no branch given, it attaches to the item's only
 * open work record, if there is exactly one. `waitingFor` edits the ticket, so
 * it follows update_item's rule: not on another agent's claim.
 */
export async function postProgress(
  actor: Actor,
  raw: unknown,
): Promise<CommentResult & { workRef: string | null }> {
  const input = parseInput(postProgressInput, raw);
  return mutation(async (ctx) => {
    // Any agent may post progress, under its own name: a manager reporting a
    // merge on another agent's claimed ticket, say. Moves and claims stay
    // with the claimant.
    const item = await lockItem(ctx.tx, input.key);
    if (input.waitingFor !== undefined) {
      assertMayChange(item, actor);
      await applyUpdate(ctx, actor, item, { waitingFor: input.waitingFor });
    }
    const records = await workOf(ctx.tx, [item.id]);
    let record: (typeof records)[number] | undefined;
    if (input.branch) {
      const matching = records.filter(
        (candidate) =>
          candidate.branch === input.branch &&
          (!input.repo ||
            candidate.repo.toLowerCase() === input.repo.toLowerCase()),
      );
      if (matching.length !== 1) {
        throw new DomainError(
          matching.length === 0 ? "not_found" : "invalid",
          matching.length === 0
            ? `Branch ${input.branch} isn't recorded on ${item.key}.`
            : `Branch ${input.branch} exists in several repos on ${item.key}; pass repo too.`,
          {
            hint: "Record branches with record_work before posting progress on them.",
          },
        );
      }
      record = matching[0];
    } else {
      const open = records.filter((candidate) => candidate.state === "open");
      if (open.length === 1) record = open[0];
    }
    const [created] = await ctx.tx
      .insert(comments)
      .values({
        itemId: item.id,
        kind: "progress",
        body: input.body,
        workRecordId: record?.id ?? null,
        authorKind: actor.kind,
        authorName: actor.name,
        authorConnectionId: actorConnectionId(actor),
      })
      .returning({ id: comments.id });
    if (!created) throw new Error("insert returned no row");
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "progress",
    });
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return {
      key: item.key,
      projectKey: item.projectKey,
      id: created.id,
      workRef: record ? workRef(record) : null,
    };
  });
}

async function lockComment(
  actor: Actor,
  id: string,
  tx: Parameters<typeof findItemId>[0],
) {
  const [comment] = await tx
    .select()
    .from(comments)
    .where(and(eq(comments.id, id), ne(comments.kind, "progress")))
    .for("update");
  if (!comment || comment.deletedAt) throw notFound("Comment");
  if (actor.kind === "agent" && comment.authorName !== actor.name) {
    throw new DomainError(
      "forbidden",
      "You can only change your own comments.",
    );
  }
  return comment;
}

export async function editComment(
  actor: Actor,
  raw: unknown,
): Promise<{ id: string }> {
  const input = parseInput(editCommentInput, raw);
  return mutation(async (ctx) => {
    const comment = await lockComment(actor, input.id, ctx.tx);
    await ctx.tx
      .update(comments)
      .set({ body: input.body, editedAt: new Date() })
      .where(eq(comments.id, comment.id));
    const item = await itemRefById(ctx.tx, comment.itemId);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "comment",
    });
    return { id: comment.id };
  });
}

export async function deleteComment(
  actor: Actor,
  id: string,
): Promise<{ id: string }> {
  return mutation(async (ctx) => {
    const comment = await lockComment(actor, id, ctx.tx);
    await ctx.tx
      .update(comments)
      .set({ deletedAt: new Date() })
      .where(eq(comments.id, comment.id));
    const item = await itemRefById(ctx.tx, comment.itemId);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "comment",
    });
    return { id: comment.id };
  });
}

async function itemRefById(
  tx: Parameters<typeof findItemId>[0],
  itemId: string,
) {
  const [row] = await tx
    .select({ number: items.number, projectKey: projects.key })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(eq(items.id, itemId));
  if (!row) throw notFound("Item");
  return { key: `${row.projectKey}-${row.number}`, projectKey: row.projectKey };
}
