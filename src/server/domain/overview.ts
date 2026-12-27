import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { Executor } from "@/server/db/client";
import {
  items,
  projects,
  questions,
  type ItemPriority,
  type ItemStatus,
  type WorkState,
} from "@/server/db/schema";
import { formatKey } from "./keys";
import {
  claimsOf,
  hasWorkIn,
  heldUpBy,
  IN_PROGRESS_STAGES,
  isMerged,
  isOpenQuestion,
  isUnfinished,
  laterOrder,
  manualOrder,
  manualWhere,
  openBlockers,
} from "./queries";
import { workOf } from "./work";

/** Times are milliseconds since 1970. */
export type Overview = {
  /** Without live and canceled tickets. No row where the count would be 0. */
  stages: {
    project: string;
    stage: Exclude<ItemStatus, "live"> | "parked";
    merged: boolean;
    count: number;
  }[];
  /**
   * The oldest open ones. `holdsUp`, here and below: the keys of the unfinished
   * tickets that this one still blocks. A question also holds up its own.
   */
  questions: {
    total: number;
    shown: {
      key: string;
      text: string;
      askedAt: number;
      holdsUp: string[];
    }[];
  };
  /** What only the owner can do, and can do now, most urgent first. */
  yours: {
    total: number;
    shown: {
      key: string;
      title: string;
      priority: ItemPriority;
      holdsUp: string[];
    }[];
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
      holdsUp: string[];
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
  /**
   * TT-91: every ticket in progress, in PR or in review, and those in Todo with
   * an open branch. Up to 200, the latest stage change first.
   */
  tickets: {
    total: number;
    shown: {
      key: string;
      title: string;
      stage: ItemStatus;
      /** When it came into this stage. */
      since: number;
      /** As in `stages`. */
      merged: boolean;
      /** The owner's to do by hand. */
      yours: boolean;
      /** `session` is the agent's Claude session, if it gave its address. */
      claim: { by: string; session: string | null; active: number } | null;
      /** As the agents recorded it, the oldest first. */
      work: {
        repo: string;
        branch: string;
        pr: number | null;
        state: WorkState;
      }[];
      /** The unfinished ones. */
      blockedBy: { key: string; title: string; yours: boolean }[];
      waitingFor: string | null;
      readyOn: string | null;
    }[];
  };
  /**
   * How many went live in 24 hours and in 7 days, and the latest: all of the 24
   * hours, up to 100, and at least 14 if there are that many.
   */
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
const movedWithin = (interval: string) =>
  sql<boolean>`${items.statusChangedAt} > now() - ${interval}::interval`;
const liveWithin = (interval: string) =>
  sql<number>`(count(*) filter (where ${movedWithin(interval)}) over ())::int`;

/** One line, short enough for a list. */
function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/**
 * TT-87: the state of all projects, for a page outside the tracker. It has no
 * descriptions, comments, attachments or email addresses: whoever holds
 * OVERVIEW_TOKEN reads all of this and nothing else. The number of queries
 * doesn't depend on the number of tickets, because it is read every 30 seconds.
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
      id: items.id,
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
    .select({ ...ofItem, id: items.id, priority: items.priority, total })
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

  const tickets = await tx
    .select({
      ...ofItem,
      id: items.id,
      stage: items.status,
      since: items.statusChangedAt,
      merged: isMerged,
      yours: items.owner,
      waitingFor: items.waitingFor,
      readyOn: items.readyOn,
      claimedBy: items.claimedBy,
      claimedAt: items.claimedAt,
      claimConnectionId: items.claimConnectionId,
      claimSessionUrl: items.claimSessionUrl,
      claimSessionClaimedAt: items.claimSessionClaimedAt,
      total,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        isUnfinished,
        or(
          inArray(items.status, [...IN_PROGRESS_STAGES]),
          and(eq(items.status, "todo"), hasWorkIn("open")),
        ),
      ),
    )
    .orderBy(desc(items.statusChangedAt), desc(items.id))
    .limit(200);
  const ids = tickets.map((row) => row.id);
  const claims = await claimsOf(tx, tickets);
  const work = Map.groupBy(await workOf(tx, ids), (record) => record.itemId);

  const blockers = await openBlockers(tx, [
    ...ids,
    ...later.map((row) => row.id),
  ]);
  const heldUp = await heldUpBy(
    tx,
    [...open, ...yours, ...later].map((row) => row.id),
  );
  const holdsUp = (row: { id: string }) => heldUp.get(row.id) ?? [];

  // Also of projects archived since: archiving one doesn't undo its work.
  const live = await tx
    .select({
      ...ofItem,
      at: items.statusChangedAt,
      day: liveWithin("24 hours"),
      week: liveWithin("7 days"),
      today: movedWithin("24 hours"),
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(items.status, "live"), isNull(items.holdKind)))
    .orderBy(desc(items.statusChangedAt))
    .limit(100);

  return {
    stages: stages.map((row) => ({ ...row, stage: row.stage ?? "parked" })),
    questions: {
      total: open[0]?.total ?? 0,
      shown: open.map((row) => ({
        key: keyOf(row),
        text: short(row.body),
        askedAt: row.askedAt.getTime(),
        holdsUp: holdsUp(row),
      })),
    },
    yours: {
      total: yours[0]?.total ?? 0,
      shown: yours.map((row) => ({
        key: keyOf(row),
        title: short(row.title),
        priority: row.priority,
        holdsUp: holdsUp(row),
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
        holdsUp: holdsUp(row),
      })),
    },
    inWork: inWork.map((row) => ({
      key: keyOf(row),
      title: short(row.title),
      stage: row.stage,
      by: row.by,
      since: row.since.getTime(),
    })),
    tickets: {
      total: tickets[0]?.total ?? 0,
      shown: tickets.map((row) => {
        const claim = claims.get(row.id);
        return {
          key: keyOf(row),
          title: short(row.title),
          stage: row.stage,
          since: row.since.getTime(),
          merged: row.merged,
          yours: row.yours,
          claim: claim
            ? {
                by: claim.agent,
                session: claim.sessionUrl,
                active: claim.lastActiveAt.getTime(),
              }
            : null,
          work: (work.get(row.id) ?? []).map((record) => ({
            repo: record.repo,
            branch: record.branch,
            pr: record.prNumber,
            state: record.state,
          })),
          blockedBy: (blockers.get(row.id) ?? []).map((blocker) => ({
            key: blocker.key,
            title: short(blocker.title),
            yours: blocker.owner,
          })),
          waitingFor: row.waitingFor === null ? null : short(row.waitingFor),
          readyOn: row.readyOn,
        };
      }),
    },
    live: {
      day: live[0]?.day ?? 0,
      week: live[0]?.week ?? 0,
      shown: live
        .filter((row, index) => row.today || index < 14)
        .map((row) => ({
          key: keyOf(row),
          title: short(row.title),
          at: row.at.getTime(),
        })),
    },
  };
}
