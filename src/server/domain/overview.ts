import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import type { Executor } from "@/server/db/client";
import {
  items,
  projects,
  questions,
  type ItemPriority,
  type ItemStatus,
} from "@/server/db/schema";
import { formatKey } from "./keys";
import {
  isMerged,
  isOpenQuestion,
  isUnfinished,
  laterOrder,
  manualOrder,
  manualWhere,
  openBlockers,
} from "./queries";

/** Times are milliseconds since 1970. */
export type Overview = {
  /** Without live and canceled tickets. No row where the count would be 0. */
  stages: {
    project: string;
    stage: Exclude<ItemStatus, "live"> | "parked";
    merged: boolean;
    count: number;
  }[];
  /** The oldest open ones. */
  questions: {
    total: number;
    shown: { key: string; text: string; askedAt: number }[];
  };
  /** What only the owner can do, and can do now, most urgent first. */
  yours: {
    total: number;
    shown: { key: string; title: string; priority: ItemPriority }[];
  };
  /**
   * What only the owner can do, but not yet (TT-93): those with a day to come
   * first, the soonest on top.
   */
  later: {
    total: number;
    shown: {
      key: string;
      title: string;
      waitingFor: string | null;
      /** A day like "2026-12-30", in the owner's time zone. */
      readyOn: string | null;
      /** The keys of the unfinished tickets that block it. */
      blockedBy: string[];
    }[];
  };
  /** In progress or in PR, the latest first. */
  inWork: {
    key: string;
    title: string;
    stage: ItemStatus;
    by: string | null;
    since: number;
  }[];
  /** How many went live in 24 hours and in 7 days, and the latest. */
  live: {
    day: number;
    week: number;
    shown: { key: string; title: string; at: number }[];
  };
};

const ofItem = {
  projectKey: projects.key,
  number: items.number,
  title: items.title,
};
const keyOf = (row: { projectKey: string; number: number }) =>
  formatKey(row.projectKey, row.number);

const total = sql<number>`count(*) over ()::int`;
const liveWithin = (interval: string) =>
  sql<number>`(count(*) filter (where ${items.statusChangedAt} > now() - ${interval}::interval) over ())::int`;

/** One line, short enough for a list. */
function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/**
 * TT-87: the state of all projects, for a page outside the tracker. It has no
 * descriptions, comments, attachments, sessions or email addresses: whoever
 * holds OVERVIEW_TOKEN reads all of this and nothing else.
 */
export async function readOverview(tx: Executor): Promise<Overview> {
  const ticket = tx
    .select({
      project: projects.key,
      // Null when parked, which sorts last.
      stage: sql<Exclude<
        ItemStatus,
        "live"
      > | null>`case when ${items.holdKind} is null then ${items.status} end`.as(
        "stage",
      ),
      merged: sql<boolean>`${isMerged}`.as("merged"),
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        ne(items.status, "live"),
        sql`${items.holdKind} is distinct from 'canceled'`,
        isNull(projects.archivedAt),
      ),
    )
    .as("ticket");
  const perStage = [ticket.project, ticket.stage, ticket.merged];
  const stages = await tx
    .select({
      project: ticket.project,
      stage: ticket.stage,
      merged: ticket.merged,
      count: count(),
    })
    .from(ticket)
    .groupBy(...perStage)
    .orderBy(...perStage);

  const open = await tx
    .select({
      ...ofItem,
      body: questions.body,
      askedAt: questions.createdAt,
      total,
    })
    .from(questions)
    .innerJoin(items, eq(questions.itemId, items.id))
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(isOpenQuestion, isUnfinished))
    .orderBy(asc(questions.createdAt))
    .limit(12);

  const yours = await tx
    .select({ ...ofItem, priority: items.priority, total })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(manualWhere(tx, true))
    .orderBy(...manualOrder())
    .limit(12);

  const later = await tx
    .select({
      ...ofItem,
      id: items.id,
      waitingFor: items.waitingFor,
      readyOn: items.readyOn,
      total,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(manualWhere(tx, false))
    .orderBy(...laterOrder())
    .limit(12);
  const blockers = await openBlockers(
    tx,
    later.map((row) => row.id),
  );

  const inWork = await tx
    .select({
      ...ofItem,
      stage: items.status,
      by: items.claimedBy,
      since: items.statusChangedAt,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(inArray(items.status, ["in_progress", "in_pr"]), isUnfinished))
    .orderBy(desc(items.statusChangedAt))
    .limit(30);

  // Also of projects archived since: archiving one doesn't undo its work.
  const live = await tx
    .select({
      ...ofItem,
      at: items.statusChangedAt,
      day: liveWithin("24 hours"),
      week: liveWithin("7 days"),
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(items.status, "live"), isNull(items.holdKind)))
    .orderBy(desc(items.statusChangedAt))
    .limit(14);

  return {
    stages: stages.map((row) => ({ ...row, stage: row.stage ?? "parked" })),
    questions: {
      total: open[0]?.total ?? 0,
      shown: open.map((row) => ({
        key: keyOf(row),
        text: short(row.body),
        askedAt: row.askedAt.getTime(),
      })),
    },
    yours: {
      total: yours[0]?.total ?? 0,
      shown: yours.map((row) => ({
        key: keyOf(row),
        title: short(row.title),
        priority: row.priority,
      })),
    },
    later: {
      total: later[0]?.total ?? 0,
      shown: later.map((row) => ({
        key: keyOf(row),
        title: short(row.title),
        waitingFor: row.waitingFor === null ? null : short(row.waitingFor),
        readyOn: row.readyOn,
        blockedBy: (blockers.get(row.id) ?? []).map(({ key }) => key),
      })),
    },
    inWork: inWork.map((row) => ({
      key: keyOf(row),
      title: short(row.title),
      stage: row.stage,
      by: row.by,
      since: row.since.getTime(),
    })),
    live: {
      day: live[0]?.day ?? 0,
      week: live[0]?.week ?? 0,
      shown: live.map((row) => ({
        key: keyOf(row),
        title: short(row.title),
        at: row.at.getTime(),
      })),
    },
  };
}
