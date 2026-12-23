import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/server/db/client";
import {
  items,
  projects,
  workRecords,
  type ItemStatus,
  type WorkState,
} from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import { recordWorkInput, repoSchema } from "./inputs";
import { assertMayChange, itemKeyOf, lockItem, touchItem } from "./item-store";
import { lockLinks, mutation, parseInput } from "./mutation";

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

export type RecordWorkResult = {
  key: string;
  projectKey: string;
  ref: string;
  created: boolean;
  record: WorkRecordRow;
};

/**
 * Creates or updates the work record for (repo, branch) on an item: its PR,
 * state and what it is stacked on (possibly a branch on another ticket). The
 * repo matches in any case, and keeps the spelling it was first recorded with.
 */
export async function recordWork(
  actor: Actor,
  raw: unknown,
): Promise<RecordWorkResult> {
  const input = parseInput(recordWorkInput, raw);
  return mutation(async (ctx) => {
    const { tx } = ctx;
    if (input.stackedOn) await lockLinks(tx);
    const item = await lockItem(tx, input.key);

    const [existing] = await tx
      .select()
      .from(workRecords)
      .where(and(inRepo(input.repo), eq(workRecords.branch, input.branch)))
      .for("update");
    if (existing && existing.itemId !== item.id) {
      const [owner] = await tx
        .select({ number: items.number, projectKey: projects.key })
        .from(items)
        .innerJoin(projects, eq(items.projectId, projects.id))
        .where(eq(items.id, existing.itemId));
      const ownerKey = owner
        ? itemKeyOf(owner.projectKey, owner.number)
        : "another item";
      throw new DomainError(
        "conflict",
        `Branch ${input.repo}:${input.branch} is already recorded on ${ownerKey}.`,
        {
          hint: "Each branch belongs to one ticket. Record it there, or use a different branch for this ticket.",
        },
      );
    }
    // Another agent (a manager merging the PR, say) may update the state of
    // a branch already recorded here; anything else is the claimant's.
    const stateOnly =
      existing !== undefined &&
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
    let created = false;
    if (existing) {
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (
        values.prNumber !== undefined &&
        values.prNumber !== existing.prNumber
      ) {
        changes.pr = { from: existing.prNumber, to: values.prNumber };
      }
      if (values.state !== undefined && values.state !== existing.state) {
        changes.state = { from: existing.state, to: values.state };
      }
      if (stackedOnId !== undefined && stackedOnId !== existing.stackedOnId) {
        changes.stackedOn = {
          from: existing.stackedOnId ? "(previous)" : null,
          to: stackedOnRef,
        };
      }
      const [updated] = await tx
        .update(workRecords)
        .set(values)
        .where(eq(workRecords.id, existing.id))
        .returning();
      if (!updated) throw new Error("update returned no row");
      record = updated;
      if (Object.keys(changes).length > 0) {
        await recordActivity(tx, item.id, actor, "work_updated", {
          ref: workRef(record),
          changes,
        });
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
      created = true;
      await recordActivity(tx, item.id, actor, "work_recorded", {
        ref: workRef(record),
        branch: record.branch,
        state: record.state,
        ...(stackedOnRef ? { stackedOn: stackedOnRef } : {}),
      });
    }
    await touchItem(tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "work",
    });
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return {
      key: item.key,
      projectKey: item.projectKey,
      ref: workRef(record),
      created,
      record,
    };
  });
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
  item: { key: string; title: string; status: ItemStatus };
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
  const itemRows = await tx
    .select({
      id: items.id,
      number: items.number,
      title: items.title,
      status: items.status,
      projectKey: projects.key,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      inArray(items.id, [
        ...new Set(records.map(({ record }) => record.itemId)),
      ]),
    );
  const itemsById = new Map(itemRows.map((row) => [row.id, row]));
  const refsById = new Map(
    records.map(({ record }) => [record.id, workRef(record)]),
  );
  return {
    focus: workRef(start),
    nodes: records.map(({ record, depth }) => {
      const owner = itemsById.get(record.itemId);
      return {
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
        item: owner
          ? {
              key: itemKeyOf(owner.projectKey, owner.number),
              title: owner.title,
              status: owner.status,
            }
          : { key: "?", title: "?", status: "backlog" },
      };
    }),
  };
}
