import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Transaction } from "@/server/db/client";
import {
  items,
  projects,
  workRecordItems,
  workRecordMoreItems,
  workRecords,
  type ItemStatus,
  type WorkState,
} from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import { recordWorkInput, removeWorkInput, repoSchema } from "./inputs";
import {
  assertMayChange,
  findItemId,
  itemKeyOf,
  lockItem,
  snapshotOf,
  touchItem,
  type LockedItem,
} from "./item-store";
import {
  lockLinks,
  mutation,
  parseInput,
  type MutationContext,
} from "./mutation";
import { claimRefusal } from "./pipeline";

export type WorkRecordRow = typeof workRecords.$inferSelect;

/** "owner/repo#12" for a PR, "owner/repo:branch" otherwise. */
export function workRef(record: {
  repo: string;
  branch: string;
  prNumber: number | null;
}): string {
  return record.prNumber !== null
    ? `${record.repo}#${record.prNumber}`
    : `${record.repo}:${record.branch}`;
}

/** Whether a record is of this repo: GitHub's repo names ignore case. */
const inRepo = (repo: string) =>
  sql`lower(${workRecords.repo}) = lower(${repo})`;

type StackTarget = { repo: string; pr?: number; branch?: string };

/** Parses '#12', 'owner/repo#12', 'owner/repo:branch' or 'branch'. */
export function parseStackRef(ref: string, defaultRepo: string): StackTarget {
  const value = ref.trim();
  const pr = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/.exec(value);
  if (pr?.[2]) return { repo: pr[1] ?? defaultRepo, pr: Number(pr[2]) };
  const qualified = /^([\w.-]+\/[\w.-]+):(.+)$/.exec(value);
  if (qualified?.[1] && qualified[2])
    return { repo: qualified[1], branch: qualified[2] };
  return { repo: defaultRepo, branch: value };
}

async function findRecord(tx: Executor, target: StackTarget) {
  const [record] = await tx
    .select()
    .from(workRecords)
    .where(
      and(
        inRepo(target.repo),
        target.pr !== undefined
          ? eq(workRecords.prNumber, target.pr)
          : eq(workRecords.branch, target.branch ?? ""),
      ),
    );
  return record;
}

async function assertNoStackCycle(
  tx: Executor,
  recordId: string,
  baseId: string,
) {
  let current: string | null = baseId;
  const seen = new Set<string>();
  while (current !== null) {
    if (current === recordId) {
      throw new DomainError("invalid", "That would make the stack circular.", {
        hint: "A branch can't be stacked on one of the branches stacked on it.",
      });
    }
    if (seen.has(current)) return;
    seen.add(current);
    const [row]: { stackedOnId: string | null }[] = await tx
      .select({ stackedOnId: workRecords.stackedOnId })
      .from(workRecords)
      .where(eq(workRecords.id, current));
    current = row?.stackedOnId ?? null;
  }
}

type Ticket = { id: string; key: string; title: string; status: ItemStatus };

/** Every ticket of each of these branches, a branch's first ticket first. */
export async function ticketsOf(
  tx: Executor,
  recordIds: string[],
): Promise<Map<string, Ticket[]>> {
  const rows = await tx
    .select({
      recordId: workRecordItems.workRecordId,
      id: items.id,
      number: items.number,
      title: items.title,
      status: items.status,
      projectKey: projects.key,
    })
    .from(workRecordItems)
    .innerJoin(items, eq(workRecordItems.itemId, items.id))
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(inArray(workRecordItems.workRecordId, recordIds))
    .orderBy(workRecordItems.addedAt, items.id);
  const tickets = new Map<string, Ticket[]>();
  for (const { recordId, projectKey, number, ...row } of rows) {
    const ticket = { ...row, key: itemKeyOf(projectKey, number) };
    tickets.set(recordId, [...(tickets.get(recordId) ?? []), ticket]);
  }
  return tickets;
}

/**
 * The branches of these tickets, oldest first. `itemId` is the ticket asked
 * about, so a branch on two of them comes twice.
 */
export async function workOf(
  tx: Executor,
  itemIds: string[],
): Promise<WorkRecordRow[]> {
  const rows = await tx
    .select({ record: workRecords, itemId: workRecordItems.itemId })
    .from(workRecords)
    .innerJoin(
      workRecordItems,
      eq(workRecordItems.workRecordId, workRecords.id),
    )
    .where(inArray(workRecordItems.itemId, itemIds))
    .orderBy(workRecords.createdAt);
  return rows.map(({ record, itemId }) => ({ ...record, itemId }));
}

/**
 * Finds the branch and locks the ticket and every other ticket of the branch.
 * `lockLinks` makes other calls that record work wait, so the branch and its
 * tickets stay as found. The tickets are locked in one order, for the calls
 * that lock a ticket without it.
 */
async function lockBranch(
  tx: Transaction,
  input: { key: string; repo: string; branch: string },
) {
  await lockLinks(tx);
  const { key } = await findItemId(tx, input.key);
  const existing = await findRecord(tx, {
    repo: input.repo,
    branch: input.branch,
  });
  const tickets = existing
    ? ((await ticketsOf(tx, [existing.id])).get(existing.id) ?? [])
    : [];
  const locked = new Map<string, LockedItem>();
  for (const each of [
    ...new Set([key, ...tickets.map((ticket) => ticket.key)]),
  ].sort()) {
    locked.set(each, await lockItem(tx, each));
  }
  const item = locked.get(key);
  if (!item) throw new Error(`${key} was not locked`);
  return {
    item,
    existing,
    /** Whether the branch is on this ticket already. */
    recorded: tickets.some((ticket) => ticket.id === item.id),
    /** The other tickets the branch is on. */
    others: [...locked.values()].filter((other) => other.id !== item.id),
  };
}

/** Marks the tickets as changed and refreshes their pages and boards. */
async function announce({ tx, emit }: MutationContext, tickets: LockedItem[]) {
  for (const { id, key, projectKey } of tickets) {
    await touchItem(tx, id);
    emit({ type: "item", projectKey, itemKey: key, change: "work" });
    emit({ type: "project", projectKey });
  }
}

export type RecordWorkResult = {
  key: string;
  projectKey: string;
  ref: string;
  /** The branch is new on this ticket (it may be on others already). */
  created: boolean;
  record: WorkRecordRow;
};

/**
 * Creates or updates the work record for (repo, branch) on an item: its PR,
 * state and what it is stacked on (possibly a branch on another ticket). A
 * branch another ticket has goes on this one too (TT-75): it stays one record,
 * so a change through any of its tickets is a change to all of them. The repo
 * matches in any case, and keeps the spelling it was first recorded with.
 */
export async function recordWork(
  actor: Actor,
  raw: unknown,
): Promise<RecordWorkResult> {
  const input = parseInput(recordWorkInput, raw);
  return mutation(async (ctx) => {
    const { tx } = ctx;
    const { item, existing, recorded, others } = await lockBranch(tx, input);

    // Another agent (a manager merging the PR, say) may update the state of
    // a branch already recorded here; anything else is the claimant's.
    const stateOnly =
      recorded &&
      input.state !== undefined &&
      input.pr === undefined &&
      input.stackedOn === undefined;
    if (!stateOnly) assertMayChange(item, actor);

    if (input.pr) {
      const [prOwner] = await tx
        .select({ id: workRecords.id, branch: workRecords.branch })
        .from(workRecords)
        .where(
          and(inRepo(input.repo), eq(workRecords.prNumber, input.pr.number)),
        );
      if (prOwner && prOwner.id !== existing?.id) {
        throw new DomainError(
          "conflict",
          `${input.repo}#${input.pr.number} is already recorded for branch ${prOwner.branch}.`,
          {
            hint: `To put that PR on this ticket too, call record_work with branch ${prOwner.branch}.`,
          },
        );
      }
    }

    let stackedOnId: string | null | undefined;
    let stackedOnRef: string | null | undefined;
    if (input.stackedOn === null) {
      stackedOnId = null;
      stackedOnRef = null;
    } else if (input.stackedOn !== undefined) {
      const target = parseStackRef(input.stackedOn, input.repo);
      const base = await findRecord(tx, target);
      if (!base) {
        throw new DomainError(
          "not_found",
          `stackedOn "${input.stackedOn}" isn't a recorded branch or PR.`,
          {
            hint: "Record the base branch/PR first with record_work (it may belong to another ticket).",
          },
        );
      }
      if (existing) await assertNoStackCycle(tx, existing.id, base.id);
      stackedOnId = base.id;
      stackedOnRef = workRef(base);
    }

    const values = {
      ...(input.pr
        ? {
            prNumber: input.pr.number,
            ...(input.pr.url !== undefined ? { prUrl: input.pr.url } : {}),
            ...(input.pr.title !== undefined
              ? { prTitle: input.pr.title }
              : {}),
          }
        : {}),
      ...(input.state !== undefined ? { state: input.state } : {}),
      ...(stackedOnId !== undefined ? { stackedOnId } : {}),
    };

    let record: WorkRecordRow;
    if (existing) {
      const changed = (Object.keys(values) as (keyof typeof values)[]).filter(
        (field) => values[field] !== existing[field],
      );
      if (changed.some((field) => field !== "state")) {
        for (const other of others)
          assertMayChangeShared(existing, other, actor);
      }
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (changed.includes("prNumber")) {
        changes.pr = { from: existing.prNumber, to: values.prNumber };
      }
      if (changed.includes("state")) {
        changes.state = { from: existing.state, to: values.state };
      }
      if (changed.includes("stackedOnId")) {
        changes.stackedOn = {
          from: existing.stackedOnId ? "(previous)" : null,
          to: stackedOnRef,
        };
      }
      record = existing;
      if (changed.length > 0) {
        const [updated] = await tx
          .update(workRecords)
          .set(values)
          .where(eq(workRecords.id, existing.id))
          .returning();
        if (!updated) throw new Error("update returned no row");
        record = updated;
      }
      if (!recorded) {
        await tx
          .insert(workRecordMoreItems)
          .values({ workRecordId: record.id, itemId: item.id });
      }
      if (Object.keys(changes).length > 0) {
        for (const ticket of recorded ? [item, ...others] : others) {
          await recordActivity(tx, ticket.id, actor, "work_updated", {
            ref: workRef(record),
            changes,
          });
        }
      }
      if (recorded && changed.length === 0) {
        return {
          key: item.key,
          projectKey: item.projectKey,
          ref: workRef(record),
          created: false,
          record,
        };
      }
    } else {
      const [inserted] = await tx
        .insert(workRecords)
        .values({
          itemId: item.id,
          repo: input.repo,
          branch: input.branch,
          createdByName: actor.name,
          ...values,
        })
        .returning();
      if (!inserted) throw new Error("insert returned no row");
      record = inserted;
    }
    if (!recorded) {
      await recordActivity(tx, item.id, actor, "work_recorded", {
        ref: workRef(record),
        branch: record.branch,
        state: record.state,
        ...(stackedOnRef ? { stackedOn: stackedOnRef } : {}),
      });
    }
    await announce(ctx, [item, ...others]);
    return {
      key: item.key,
      projectKey: item.projectKey,
      ref: workRef(record),
      created: !recorded,
      record,
    };
  });
}

/** The PR and `stackedOn` belong to every ticket of the branch. */
function assertMayChangeShared(
  record: WorkRecordRow,
  other: LockedItem,
  actor: Actor,
) {
  if (!claimRefusal(snapshotOf(other, 0), actor)) return;
  throw new DomainError(
    "claimed_by_other",
    `${workRef(record)} is also on ${other.key}, which is claimed by ${other.claimedBy ?? "nobody"}: its PR and stackedOn are the same on every ticket.`,
    {
      hint: `Leave pr and stackedOn out to add the branch to your ticket or to set its state, or ask the agent on ${other.key} to change them.`,
      details: { claimedBy: other.claimedBy },
    },
  );
}

/**
 * Takes a branch off a ticket it was put on by mistake. The branch keeps its
 * PR, state and stack on its other tickets; its only ticket can't lose it.
 */
export async function removeWork(
  actor: Actor,
  raw: unknown,
): Promise<{ key: string; ref: string; stillOn: string[] }> {
  const input = parseInput(removeWorkInput, raw);
  return mutation(async (ctx) => {
    const { tx } = ctx;
    const { item, existing, recorded, others } = await lockBranch(tx, input);
    if (!existing || !recorded) {
      throw new DomainError(
        "no_change",
        `Branch ${input.repo}:${input.branch} isn't recorded on ${item.key}.`,
        { hint: "get_item lists the ticket's branches." },
      );
    }
    assertMayChange(item, actor);
    const ref = workRef(existing);
    if (others.length === 0) {
      throw new DomainError(
        "conflict",
        `${item.key} is the only ticket ${ref} is on, so removing it would lose the record.`,
        {
          hint: "Put it on the right ticket with record_work first, then remove it here. If the branch was given up, set its state to closed instead.",
        },
      );
    }
    if (existing.itemId === item.id) {
      // The ticket that got the branch next becomes its first one.
      const [next] = await tx
        .select({ itemId: workRecordMoreItems.itemId })
        .from(workRecordMoreItems)
        .where(eq(workRecordMoreItems.workRecordId, existing.id))
        .orderBy(workRecordMoreItems.createdAt, workRecordMoreItems.itemId)
        .limit(1);
      if (!next) throw new Error(`${ref} has no further ticket`);
      await tx
        .update(workRecords)
        .set({ itemId: next.itemId })
        .where(eq(workRecords.id, existing.id));
      await removeMoreItem(tx, existing.id, next.itemId);
    } else {
      await removeMoreItem(tx, existing.id, item.id);
    }
    await recordActivity(tx, item.id, actor, "work_removed", { ref });
    await announce(ctx, [item, ...others]);
    return { key: item.key, ref, stillOn: others.map((other) => other.key) };
  });
}

async function removeMoreItem(
  tx: Transaction,
  workRecordId: string,
  itemId: string,
) {
  await tx
    .delete(workRecordMoreItems)
    .where(
      and(
        eq(workRecordMoreItems.workRecordId, workRecordId),
        eq(workRecordMoreItems.itemId, itemId),
      ),
    );
}

/* ------------------------------------------------------------------ stacks */

export type StackNode = {
  ref: string;
  repo: string;
  branch: string;
  prNumber: number | null;
  prUrl: string | null;
  prTitle: string | null;
  state: WorkState;
  stackedOn: string | null;
  depth: number;
  /** Every ticket the branch is on. */
  items: { key: string; title: string; status: ItemStatus }[];
};

export const getStackInput = z.object({
  repo: repoSchema,
  ref: z.string().trim().min(1).describe("A branch name, or a PR as '#12'"),
});

/**
 * The whole stack around a branch or PR, across tickets: walks down to the
 * base, then lists everything stacked on it, base first.
 */
export async function getStack(
  tx: Executor,
  raw: unknown,
): Promise<{ focus: string; nodes: StackNode[] }> {
  const input = parseInput(getStackInput, raw);
  const start = await findRecord(tx, parseStackRef(input.ref, input.repo));
  if (!start) {
    throw notFound(
      `Work record ${input.repo} ${input.ref}`,
      "Record it with record_work first.",
    );
  }
  let root = start;
  const seen = new Set([root.id]);
  while (root.stackedOnId && !seen.has(root.stackedOnId)) {
    const [parent] = await tx
      .select()
      .from(workRecords)
      .where(eq(workRecords.id, root.stackedOnId));
    if (!parent) break;
    seen.add(parent.id);
    root = parent;
  }
  const records: { record: WorkRecordRow; depth: number }[] = [
    { record: root, depth: 0 },
  ];
  let frontier = [root.id];
  const visited = new Set([root.id]);
  for (let depth = 1; frontier.length > 0 && depth < 50; depth += 1) {
    const children = await tx
      .select()
      .from(workRecords)
      .where(inArray(workRecords.stackedOnId, frontier))
      .orderBy(workRecords.createdAt);
    frontier = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      records.push({ record: child, depth });
      frontier.push(child.id);
    }
  }
  const tickets = await ticketsOf(
    tx,
    records.map(({ record }) => record.id),
  );
  const refsById = new Map(
    records.map(({ record }) => [record.id, workRef(record)]),
  );
  return {
    focus: workRef(start),
    nodes: records.map(({ record, depth }) => ({
      ref: workRef(record),
      repo: record.repo,
      branch: record.branch,
      prNumber: record.prNumber,
      prUrl: record.prUrl,
      prTitle: record.prTitle,
      state: record.state,
      stackedOn: record.stackedOnId
        ? (refsById.get(record.stackedOnId) ?? null)
        : null,
      depth,
      items: (tickets.get(record.id) ?? []).map(({ key, title, status }) => ({
        key,
        title,
        status,
      })),
    })),
  };
}
