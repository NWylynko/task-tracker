import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Executor } from "@/server/db/client";
import {
  itemLabels,
  items,
  labels,
  projects,
  questions,
} from "@/server/db/schema";
import type { Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import { formatKey, parseItemKey } from "./keys";
import { claimRefusal, type ItemSnapshot, type Refusal } from "./pipeline";

export type ItemRow = typeof items.$inferSelect;
export type LockedItem = ItemRow & { projectKey: string; key: string };

/** Loads an item by key and locks its row for the rest of the transaction. */
export async function lockItem(
  tx: Executor,
  rawKey: string,
): Promise<LockedItem> {
  const { projectKey, number, key } = parseItemKey(rawKey);
  const [row] = await tx
    .select({ item: items, projectKey: projects.key })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(projects.key, projectKey), eq(items.number, number)))
    .for("update", { of: items })
    .limit(1);
  if (!row) {
    throw notFound(
      `Item ${key}`,
      "Check the key, or find items with search_items.",
    );
  }
  return { ...row.item, projectKey: row.projectKey, key };
}

/** Resolves an item key to its id without locking. */
export async function findItemId(
  tx: Executor,
  rawKey: string,
): Promise<{ id: string; key: string; projectKey: string }> {
  const { projectKey, number, key } = parseItemKey(rawKey);
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(projects.key, projectKey), eq(items.number, number)))
    .limit(1);
  if (!row) {
    throw notFound(
      `Item ${key}`,
      "Check the key, or find items with search_items.",
    );
  }
  return { id: row.id, key, projectKey };
}

export async function countOpenQuestions(
  tx: Executor,
  itemId: string,
): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(questions)
    .where(
      and(
        eq(questions.itemId, itemId),
        isNull(questions.answer),
        isNull(questions.withdrawnAt),
      ),
    );
  return row?.value ?? 0;
}

export function snapshotOf(
  item: LockedItem,
  openQuestions: number,
): ItemSnapshot {
  return {
    key: item.key,
    status: item.status,
    holdKind: item.holdKind,
    claimedBy: item.claimedBy,
    owner: item.owner,
    openQuestions,
  };
}

export function refuse(
  refusal: Refusal,
  details?: Record<string, unknown>,
): never {
  throw new DomainError(refusal.code, refusal.reason, {
    hint: refusal.hint,
    ...(details ? { details } : {}),
  });
}

/** Agents may only change items that are unclaimed or claimed by them. */
export function assertMayChange(item: LockedItem, actor: Actor) {
  const refusal = claimRefusal(snapshotOf(item, 0), actor);
  if (refusal) refuse(refusal, { claimedBy: item.claimedBy });
}

/** Applies a patch to the item row and bumps its revision. */
export async function patchItem(
  tx: Executor,
  item: LockedItem,
  patch: Partial<typeof items.$inferInsert>,
): Promise<LockedItem> {
  const [updated] = await tx
    .update(items)
    .set({
      ...patch,
      revision: sql`${items.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(items.id, item.id))
    .returning();
  if (!updated) throw notFound(`Item ${item.key}`);
  return { ...updated, projectKey: item.projectKey, key: item.key };
}

/** Marks the item as recently active without changing its revision. */
export async function touchItem(tx: Executor, itemId: string) {
  await tx
    .update(items)
    .set({ updatedAt: new Date() })
    .where(eq(items.id, itemId));
}

export function itemKeyOf(projectKey: string, number: number) {
  return formatKey(projectKey, number);
}

/**
 * Resolves label names (case-insensitively). The owner creates missing labels
 * on the fly; agents must use existing ones, so the vocabulary stays tidy.
 */
export async function resolveLabels(
  tx: Executor,
  names: string[],
  actor: Actor,
): Promise<{ id: string; name: string }[]> {
  const firstSpelling = new Map<string, string>();
  for (const name of names) {
    if (!firstSpelling.has(name.toLowerCase()))
      firstSpelling.set(name.toLowerCase(), name);
  }
  const wanted = [...firstSpelling.values()];
  if (wanted.length === 0) return [];
  const existing = await tx
    .select({ id: labels.id, name: labels.name })
    .from(labels)
    .where(
      inArray(
        sql`lower(${labels.name})`,
        wanted.map((name) => name.toLowerCase()),
      ),
    );
  const found = new Map(
    existing.map((label) => [label.name.toLowerCase(), label]),
  );
  const missing = wanted.filter((name) => !found.has(name.toLowerCase()));
  if (missing.length > 0) {
    if (actor.kind === "agent") {
      const all = await tx
        .select({ name: labels.name })
        .from(labels)
        .orderBy(labels.name);
      throw new DomainError(
        "invalid",
        `Unknown label${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.`,
        {
          hint: `Existing labels: ${all.map((label) => label.name).join(", ") || "(none)"}. Use one of those, or create a new label with manage_labels only if none fits.`,
        },
      );
    }
    const created = await tx
      .insert(labels)
      .values(missing.map((name) => ({ name })))
      .onConflictDoNothing()
      .returning({ id: labels.id, name: labels.name });
    for (const label of created) found.set(label.name.toLowerCase(), label);
  }
  return wanted.flatMap((name) => {
    const label = found.get(name.toLowerCase());
    return label ? [label] : [];
  });
}

export async function currentLabels(tx: Executor, itemId: string) {
  return tx
    .select({ id: labels.id, name: labels.name })
    .from(itemLabels)
    .innerJoin(labels, eq(itemLabels.labelId, labels.id))
    .where(eq(itemLabels.itemId, itemId))
    .orderBy(labels.name);
}

/** Sets the item's labels; returns the names added and removed. */
export async function setLabels(
  tx: Executor,
  itemId: string,
  next: { id: string; name: string }[],
): Promise<{ added: string[]; removed: string[] }> {
  const current = await currentLabels(tx, itemId);
  const currentIds = new Set(current.map((label) => label.id));
  const nextIds = new Set(next.map((label) => label.id));
  const added = next.filter((label) => !currentIds.has(label.id));
  const removed = current.filter((label) => !nextIds.has(label.id));
  if (removed.length > 0) {
    await tx.delete(itemLabels).where(
      and(
        eq(itemLabels.itemId, itemId),
        inArray(
          itemLabels.labelId,
          removed.map((label) => label.id),
        ),
      ),
    );
  }
  if (added.length > 0) {
    await tx
      .insert(itemLabels)
      .values(added.map((label) => ({ itemId, labelId: label.id })))
      .onConflictDoNothing();
  }
  return {
    added: added.map((label) => label.name),
    removed: removed.map((label) => label.name),
  };
}
