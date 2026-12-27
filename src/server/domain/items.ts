import { and, eq, isNull, max, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "@/server/db/client";
import {
  itemRelations,
  items,
  projects,
  questions,
  type ItemStatus,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { finishAgentStart } from "@/server/agent-starts/starts";
import { recordActivity } from "./activity";
import { actorConnectionId, type Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import {
  claimItemInput,
  createItemWithUploadsInput,
  type createItemInput,
  holdItemInput,
  liftHoldInput,
  moveItemInput,
  type QuestionInput,
  releaseItemInput,
  triageItemInput,
  updateItemInput,
} from "./inputs";
import {
  assertMayChange,
  countOpenQuestions,
  currentLabels,
  findItemId,
  itemKeyOf,
  lockItem,
  patchItem,
  refuse,
  resolveLabels,
  setLabels,
  snapshotOf,
  type LockedItem,
} from "./item-store";
import {
  lockLinks,
  mutation,
  parseInput,
  type MutationContext,
} from "./mutation";
import { attachPendingUploads } from "./pending-uploads";
import { bottomRank } from "./ranking";
import { assertNotDuplicateOfItself } from "./relations";
import {
  checkMove,
  claimAfterMove,
  holdRefusal,
  HOLD_LABELS,
  stageIndex,
  stageLabel,
} from "./pipeline";

export type ItemRef = { key: string; projectKey: string };

function itemChanged(ctx: MutationContext, item: ItemRef, change: string) {
  ctx.emit({
    type: "item",
    projectKey: item.projectKey,
    itemKey: item.key,
    change,
  });
}

/** Only the owner's tickets have a day (TT-93). */
function assertMayHaveDay(owner: boolean, readyOn?: string | null) {
  if (owner || !readyOn) return;
  throw new DomainError(
    "invalid",
    "Only the owner's tickets can have a readyOn, and this one is for agents.",
    {
      hint: "Leave it out, or pass owner: true if only the owner can do it. Say what an agent's ticket waits for in waitingFor.",
    },
  );
}

/* ------------------------------------------------------------------ create */

async function insertItem(
  ctx: MutationContext,
  actor: Actor,
  input: z.infer<typeof createItemInput> & { parentId?: string | null },
): Promise<ItemRef & { id: string }> {
  const { tx } = ctx;
  assertMayHaveDay(input.owner ?? false, input.readyOn);
  let parentId = input.parentId ?? null;
  if (input.parent) {
    parentId = (await findItemId(tx, input.parent)).id;
    // The insert below takes this same lock for its foreign key. Taken here,
    // it comes before the project's, as everywhere else (see ranking.ts).
    await tx
      .select({ id: items.id })
      .from(items)
      .where(eq(items.id, parentId))
      .for("key share");
  }
  const [allocated] = await tx
    .update(projects)
    .set({ nextNumber: sql`${projects.nextNumber} + 1` })
    .where(and(eq(projects.key, input.project), isNull(projects.archivedAt)))
    .returning({
      id: projects.id,
      ordering: projects.ordering,
      number: sql<number>`${projects.nextNumber} - 1`,
    });
  if (!allocated) {
    throw notFound(
      `Project ${input.project}`,
      "It may not exist or be archived. List projects with list_projects.",
    );
  }
  const resolvedLabels = await resolveLabels(tx, input.labels ?? [], actor);
  const [created] = await tx
    .insert(items)
    .values({
      projectId: allocated.id,
      number: allocated.number,
      title: input.title,
      description: input.description ?? "",
      type: input.type,
      priority: input.priority ?? "none",
      status: input.status ?? "backlog",
      parentId,
      owner: input.owner ?? false,
      waitingFor: input.waitingFor ?? null,
      readyOn: input.readyOn ?? null,
      // At the bottom of the project, so of its stage too.
      ...(allocated.ordering === "rank"
        ? { rank: bottomRank(allocated.id) }
        : {}),
      createdByKind: actor.kind,
      createdByName: actor.name,
      createdByConnectionId: actorConnectionId(actor),
    })
    .returning({ id: items.id });
  if (!created) throw new Error("insert returned no row");
  const ref = {
    id: created.id,
    key: itemKeyOf(input.project, allocated.number),
    projectKey: input.project,
  };
  await setLabels(tx, created.id, resolvedLabels);
  await recordActivity(tx, created.id, actor, "created", {
    title: input.title,
    status: input.status ?? "backlog",
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.owner ? { owner: true } : {}),
    ...(input.waitingFor ? { waitingFor: input.waitingFor } : {}),
    ...(input.readyOn ? { readyOn: input.readyOn } : {}),
  });
  itemChanged(ctx, ref, "created");
  ctx.emit({ type: "project", projectKey: input.project });
  return ref;
}

export async function createItem(actor: Actor, raw: unknown): Promise<ItemRef> {
  const { uploads, ...input } = parseInput(createItemWithUploadsInput, raw);
  return mutation(async (ctx) => {
    const ref = await insertItem(ctx, actor, input);
    await attachPendingUploads(ctx.tx, actor, ref.id, uploads);
    return { key: ref.key, projectKey: ref.projectKey };
  });
}

/* ------------------------------------------------------------------ update */

async function assertNoParentCycle(
  tx: Executor,
  itemId: string,
  parentId: string,
) {
  let current: string | null = parentId;
  const seen = new Set<string>();
  while (current !== null) {
    if (current === itemId) {
      throw new DomainError("invalid", "An item can't be its own ancestor.", {
        hint: "Pick a parent that isn't one of this item's sub-items.",
      });
    }
    if (seen.has(current)) break;
    seen.add(current);
    const [row]: { parentId: string | null }[] = await tx
      .select({ parentId: items.parentId })
      .from(items)
      .where(eq(items.id, current));
    current = row?.parentId ?? null;
  }
}

type FieldUpdate = Omit<z.infer<typeof updateItemInput>, "key" | "ifRevision">;

export async function applyUpdate(
  ctx: MutationContext,
  actor: Actor,
  item: LockedItem,
  fields: FieldUpdate,
): Promise<{ item: LockedItem; changed: boolean }> {
  const { tx } = ctx;
  assertMayHaveDay(fields.owner ?? item.owner, fields.readyOn);
  // What it waited for is nothing to whoever gets it now.
  const handedOver = fields.owner !== undefined && fields.owner !== item.owner;
  const input = handedOver
    ? {
        ...fields,
        waitingFor: fields.waitingFor ?? null,
        readyOn: fields.readyOn ?? null,
      }
    : fields;
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const patch: Partial<typeof items.$inferInsert> = {};
  for (const field of [
    "title",
    "description",
    "type",
    "priority",
    "owner",
    "waitingFor",
    "readyOn",
  ] as const) {
    const next = input[field];
    if (next !== undefined && next !== item[field]) {
      changes[field] = { from: item[field], to: next };
      Object.assign(patch, { [field]: next });
    }
  }
  if (input.parent !== undefined) {
    const parent =
      input.parent === null ? null : await findItemId(tx, input.parent);
    if ((parent?.id ?? null) !== item.parentId) {
      if (parent) await assertNoParentCycle(tx, item.id, parent.id);
      let fromKey: string | null = null;
      if (item.parentId) {
        const [previous] = await tx
          .select({ number: items.number, projectKey: projects.key })
          .from(items)
          .innerJoin(projects, eq(items.projectId, projects.id))
          .where(eq(items.id, item.parentId));
        fromKey = previous
          ? itemKeyOf(previous.projectKey, previous.number)
          : null;
      }
      changes.parent = { from: fromKey, to: parent?.key ?? null };
      patch.parentId = parent?.id ?? null;
    }
  }

  let labelChange = { added: [] as string[], removed: [] as string[] };
  if (input.labels !== undefined || input.addLabels || input.removeLabels) {
    const current = await currentLabels(tx, item.id);
    let names = input.labels ?? current.map((label) => label.name);
    if (input.addLabels) names = [...names, ...input.addLabels];
    if (input.removeLabels) {
      const removing = new Set(
        input.removeLabels.map((name) => name.toLowerCase()),
      );
      names = names.filter((name) => !removing.has(name.toLowerCase()));
    }
    labelChange = await setLabels(
      tx,
      item.id,
      await resolveLabels(tx, names, actor),
    );
  }

  let updated = item;
  const fieldsChanged = Object.keys(changes).length > 0;
  const labelsChanged =
    labelChange.added.length + labelChange.removed.length > 0;
  if (fieldsChanged || labelsChanged) {
    updated = await patchItem(tx, item, patch);
  }
  if (fieldsChanged)
    await recordActivity(tx, item.id, actor, "updated", { changes });
  if (labelsChanged)
    await recordActivity(tx, item.id, actor, "labels_changed", labelChange);
  if (fieldsChanged || labelsChanged) itemChanged(ctx, item, "updated");
  // The owner's tickets have no agent on them.
  if (patch.owner && updated.claimedBy) {
    updated = await setClaim(ctx, actor, updated, null, {
      reason: "marked as the owner's",
    });
  }
  return { item: updated, changed: fieldsChanged || labelsChanged };
}

export async function updateItem(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { changed: boolean }> {
  const { key, ifRevision, ...fields } = parseInput(updateItemInput, raw);
  return mutation(async (ctx) => {
    if (fields.parent) await lockLinks(ctx.tx);
    const item = await lockItem(ctx.tx, key);
    assertMayChange(item, actor);
    if (ifRevision !== undefined && ifRevision !== item.revision) {
      throw new DomainError(
        "revision_mismatch",
        `${item.key} changed since you read it (revision ${item.revision}, you had ${ifRevision}).`,
        { hint: "Read it again with get_item, merge your change, and retry." },
      );
    }
    const { changed } = await applyUpdate(ctx, actor, item, fields);
    return { key: item.key, projectKey: item.projectKey, changed };
  });
}

/* -------------------------------------------------------------------- move */

async function setClaim(
  ctx: MutationContext,
  actor: Actor,
  item: LockedItem,
  claim: {
    agent: string;
    connectionId: string | null;
    sessionUrl?: string | undefined;
  } | null,
  data: Record<string, unknown> = {},
): Promise<LockedItem> {
  const claimedAt = claim ? new Date() : null;
  const sessionUrl = claim?.sessionUrl ?? null;
  const updated = await patchItem(ctx.tx, item, {
    claimedBy: claim?.agent ?? null,
    claimedAt,
    claimConnectionId: claim?.connectionId ?? null,
    claimSessionUrl: sessionUrl,
    claimSessionClaimedAt: sessionUrl === null ? null : claimedAt,
  });
  if (claim) {
    await finishAgentStart(ctx.tx, item.id);
    await recordActivity(ctx.tx, item.id, actor, "claimed", {
      agent: claim.agent,
      ...data,
    });
  } else if (item.claimedBy) {
    await recordActivity(ctx.tx, item.id, actor, "released", {
      agent: item.claimedBy,
      ...data,
    });
  }
  itemChanged(ctx, item, claim ? "claimed" : "released");
  return updated;
}

async function applyMove(
  ctx: MutationContext,
  actor: Actor,
  item: LockedItem,
  to: ItemStatus,
  note?: string,
  options: { claim?: boolean } = {},
): Promise<LockedItem> {
  const snapshot = snapshotOf(item, await countOpenQuestions(ctx.tx, item.id));
  const refusal = checkMove(snapshot, to, actor);
  if (refusal) refuse(refusal);
  const effect = claimAfterMove(snapshot, to, actor, options.claim ?? true);
  // An agent chose not to claim work it moved into In Progress.
  const unclaimed =
    to === "in_progress" &&
    actor.kind === "agent" &&
    snapshot.claimedBy === null &&
    effect !== "claim";
  let updated = await patchItem(ctx.tx, item, {
    status: to,
    statusChangedAt: new Date(),
  });
  await recordActivity(ctx.tx, item.id, actor, "moved", {
    from: item.status,
    to,
    ...(note ? { note } : {}),
    ...(unclaimed ? { unclaimed: true } : {}),
  });
  if (to === "live")
    updated = (await applyUpdate(ctx, actor, updated, { waitingFor: null }))
      .item;
  itemChanged(ctx, item, "moved");
  ctx.emit({ type: "project", projectKey: item.projectKey });
  if (effect === "claim" && actor.kind === "agent") {
    updated = await setClaim(
      ctx,
      actor,
      updated,
      {
        agent: actor.name,
        connectionId: actor.connectionId,
      },
      { reason: "started work" },
    );
  } else if (effect === "release") {
    updated = await setClaim(ctx, actor, updated, null, {
      reason: `moved to ${stageLabel(to)}`,
    });
  }
  return updated;
}

export async function moveItem(
  actor: Actor,
  raw: unknown,
): Promise<
  ItemRef & { from: ItemStatus; to: ItemStatus; claimedBy: string | null }
> {
  const input = parseInput(moveItemInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    const moved = await applyMove(ctx, actor, item, input.to, input.note, {
      claim: input.claim ?? true,
    });
    return {
      key: item.key,
      projectKey: item.projectKey,
      from: item.status,
      to: input.to,
      claimedBy: moved.claimedBy,
    };
  });
}

/* ------------------------------------------------------------------- holds */

export async function holdItem(actor: Actor, raw: unknown): Promise<ItemRef> {
  const input = parseInput(holdItemInput, raw);
  return mutation(async (ctx) => {
    const { tx } = ctx;
    if (input.duplicateOf) await lockLinks(tx);
    const item = await lockItem(tx, input.key);
    assertMayChange(item, actor);
    if (item.holdKind) {
      throw new DomainError(
        "conflict",
        `${item.key} is already ${HOLD_LABELS[item.holdKind].toLowerCase()} (${item.holdReason ?? ""}).`,
        { hint: "Lift the current hold first if you want to change it." },
      );
    }
    let duplicateOf: string | undefined;
    if (input.duplicateOf) {
      if (input.kind !== "canceled") {
        throw new DomainError(
          "invalid",
          "duplicateOf only applies when canceling.",
        );
      }
      const target = await findItemId(tx, input.duplicateOf);
      if (target.id === item.id) {
        throw new DomainError("invalid", "An item can't duplicate itself.");
      }
      await assertNotDuplicateOfItself(tx, item, target);
      await tx
        .insert(itemRelations)
        .values({ fromItemId: item.id, toItemId: target.id, kind: "duplicate" })
        .onConflictDoNothing();
      duplicateOf = target.key;
      await recordActivity(tx, item.id, actor, "relation_added", {
        kind: "duplicate",
        direction: "outgoing",
        other: target.key,
      });
      await recordActivity(tx, target.id, actor, "relation_added", {
        kind: "duplicate",
        direction: "incoming",
        other: item.key,
      });
      ctx.emit({
        type: "item",
        projectKey: target.projectKey,
        itemKey: target.key,
        change: "relation",
      });
    }
    let updated = item;
    if (item.claimedBy) {
      updated = await setClaim(ctx, actor, item, null, {
        reason: input.kind,
      });
    }
    await patchItem(tx, updated, {
      holdKind: input.kind,
      holdReason: input.reason,
      heldAt: new Date(),
      heldByKind: actor.kind,
      heldByName: actor.name,
    });
    await recordActivity(tx, item.id, actor, "held", {
      kind: input.kind,
      reason: input.reason,
      ...(duplicateOf ? { duplicateOf } : {}),
    });
    itemChanged(ctx, item, "held");
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return { key: item.key, projectKey: item.projectKey };
  });
}

export async function liftHold(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { status: ItemStatus }> {
  const input = parseInput(liftHoldInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    assertMayChange(item, actor);
    if (!item.holdKind) {
      throw new DomainError("no_change", `${item.key} has no hold to lift.`);
    }
    await patchItem(ctx.tx, item, {
      holdKind: null,
      holdReason: null,
      heldAt: null,
      heldByKind: null,
      heldByName: null,
    });
    await recordActivity(ctx.tx, item.id, actor, "hold_lifted", {
      kind: item.holdKind,
      reason: item.holdReason,
      status: item.status,
      ...(input.note ? { note: input.note } : {}),
    });
    itemChanged(ctx, item, "hold_lifted");
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return { key: item.key, projectKey: item.projectKey, status: item.status };
  });
}

/* ------------------------------------------------------------------ claims */

export async function claimItem(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { alreadyClaimed: boolean; started: boolean }> {
  const input = parseInput(claimItemInput, raw);
  return mutation(async (ctx) => {
    let item = await lockItem(ctx.tx, input.key);
    const held = holdRefusal(snapshotOf(item, 0));
    if (held) refuse(held);
    if (item.owner) {
      throw new DomainError(
        "forbidden",
        `${item.key} is ${env().OWNER_NAME}'s; ask them before working on it.`,
        { hint: "It needs doing by hand. Pick other work with find_work." },
      );
    }
    if (item.claimedBy !== null && item.claimedBy !== actor.name) {
      const since = item.claimedAt?.toISOString() ?? "earlier";
      throw new DomainError(
        "claimed_by_other",
        `${item.key} is already claimed by ${item.claimedBy} (since ${since}).`,
        {
          hint: "Only one claim at a time. Pick other work with find_work; the owner can release a stale claim.",
          details: { claimedBy: item.claimedBy },
        },
      );
    }
    const alreadyClaimed = item.claimedBy === actor.name;
    if (!alreadyClaimed) {
      item = await setClaim(ctx, actor, item, {
        agent: actor.name,
        connectionId: actorConnectionId(actor),
        sessionUrl: input.sessionUrl,
      });
    } else if (input.sessionUrl !== undefined) {
      item = await patchItem(ctx.tx, item, {
        claimSessionUrl: input.sessionUrl,
        claimSessionClaimedAt: item.claimedAt,
      });
      itemChanged(ctx, item, "claimed");
    }
    let started = false;
    if (input.start && stageIndex(item.status) < stageIndex("in_progress")) {
      await applyMove(ctx, actor, item, "in_progress", "started work");
      started = true;
    }
    return {
      key: item.key,
      projectKey: item.projectKey,
      alreadyClaimed,
      started,
    };
  });
}

export async function releaseItem(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { released: string }> {
  const input = parseInput(releaseItemInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    if (!item.claimedBy) {
      throw new DomainError("not_claimed", `${item.key} isn't claimed.`);
    }
    const ownClaim = item.claimedBy === actor.name;
    if (actor.kind === "agent" && !ownClaim && !input.force) {
      throw new DomainError(
        "claimed_by_other",
        `${item.key} is claimed by ${item.claimedBy}, not you.`,
        {
          hint: "Release only your own claims. force: true exists for when the owner explicitly asks you to free it.",
        },
      );
    }
    const released = item.claimedBy;
    await setClaim(ctx, actor, item, null, {
      ...(input.note ? { note: input.note } : {}),
      ...(!ownClaim ? { forced: true } : {}),
    });
    return { key: item.key, projectKey: item.projectKey, released };
  });
}

/* -------------------------------------------------------------- questions */

async function insertQuestions(
  ctx: MutationContext,
  actor: Actor,
  item: LockedItem,
  asked: QuestionInput[],
): Promise<number[]> {
  const { tx } = ctx;
  const [row] = await tx
    .select({ value: max(questions.number) })
    .from(questions)
    .where(eq(questions.itemId, item.id));
  let next = (row?.value ?? 0) + 1;
  const numbers: number[] = [];
  for (const question of asked) {
    const { body, options, recommended } =
      typeof question === "string"
        ? { body: question, options: [], recommended: undefined }
        : question;
    await tx.insert(questions).values({
      itemId: item.id,
      number: next,
      body,
      options: options ?? [],
      recommended: recommended ?? null,
      askedByKind: actor.kind,
      askedByName: actor.name,
      askedByConnectionId: actorConnectionId(actor),
    });
    await recordActivity(tx, item.id, actor, "question_asked", {
      number: next,
    });
    numbers.push(next);
    next += 1;
  }
  itemChanged(ctx, item, "questions");
  return numbers;
}

export const questionInternals = { insertQuestions };

/* ------------------------------------------------------------------ triage */

export type TriageResult = ItemRef & {
  status: ItemStatus;
  questions: number[];
  openQuestions: number;
  subItems: string[];
};

/**
 * Turns a raw issue into a ticket in one step: rewrite it, add questions,
 * split off sub-items, and move it to Triaged (or Todo when `ready` and no
 * questions are open).
 */
export async function triageItem(
  actor: Actor,
  raw: unknown,
): Promise<TriageResult> {
  const input = parseInput(triageItemInput, raw);
  return mutation(async (ctx) => {
    let item = await lockItem(ctx.tx, input.key);
    assertMayChange(item, actor);
    const held = holdRefusal(snapshotOf(item, 0));
    if (held) refuse(held);
    if (stageIndex(item.status) > stageIndex("triaged")) {
      throw new DomainError(
        "invalid",
        `${item.key} is already in ${stageLabel(item.status)}; triage is for Backlog and Triaged items.`,
        {
          hint: "Use update_item to edit it, or ask_questions to raise questions.",
        },
      );
    }
    item = (
      await applyUpdate(ctx, actor, item, {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.labels !== undefined ? { labels: input.labels } : {}),
        ...(input.owner !== undefined ? { owner: input.owner } : {}),
        ...(input.waitingFor !== undefined
          ? { waitingFor: input.waitingFor }
          : {}),
        ...(input.readyOn !== undefined ? { readyOn: input.readyOn } : {}),
      })
    ).item;
    const asked = input.questions?.length
      ? await insertQuestions(ctx, actor, item, input.questions)
      : [];
    const subItems: string[] = [];
    for (const sub of input.subItems ?? []) {
      const ref = await insertItem(ctx, actor, {
        project: item.projectKey,
        title: sub.title,
        type: sub.type ?? item.type,
        status: "triaged",
        parentId: item.id,
        priority: sub.priority ?? item.priority,
        ...(sub.description !== undefined
          ? { description: sub.description }
          : {}),
      });
      subItems.push(ref.key);
    }
    const openQuestions = await countOpenQuestions(ctx.tx, item.id);
    const target: ItemStatus =
      input.ready && openQuestions === 0 ? "todo" : "triaged";
    if (item.status !== target) {
      item = await applyMove(ctx, actor, item, target, "triaged");
    }
    return {
      key: item.key,
      projectKey: item.projectKey,
      status: item.status,
      questions: asked,
      openQuestions,
      subItems,
    };
  });
}
