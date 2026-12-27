import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  not,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { Executor } from "@/server/db/client";
import {
  activity,
  agentConnections,
  comments,
  itemLabels,
  itemLinks,
  itemRelations,
  items,
  labels,
  projects,
  questions,
  workRecordItems,
  workRecords,
  type ActorKind,
  type CommentKind,
  type HoldKind,
  type ItemPriority,
  type ProjectOrdering,
  type ItemStatus,
  type ItemType,
  type LabelColor,
  type RelationKind,
  type WorkState,
} from "@/server/db/schema";
import { env } from "@/server/env";
import type { Actor, Reader } from "./actor";
import { notFound } from "./errors";
import { itemFiltersSchema, type ItemFilters } from "./inputs";
import { formatKey, isItemKey, parseItemKey } from "./keys";
import { parseInput } from "./mutation";
import { ownersToday } from "./owner-day";
import {
  allowedMoves,
  STAGE_BY_STATUS,
  STAGES,
  type AllowedMove,
} from "./pipeline";
import { PRIORITY_ORDER } from "./ranking";
import { ticketsOf, workOf, workRef } from "./work";

/* ---------------------------------------------------------- blocker rule */

/** Stages from In Review on: the blocker's code is merged or shipping. */
const REVIEW_OR_LATER = STAGES.slice(
  STAGES.findIndex((stage) => stage.status === "in_review"),
).map((stage) => stage.status);

/**
 * TT-14: when a `blocks` relation stops blocking. The blocker is done when it
 * is Live, or in In Review or later with every work record merged (at least
 * one): dependent work can start from main without waiting for a deploy.
 * Canceled blockers never block. find_work, blockedBy (get_item and the item
 * page) and manualWhere all use this, so they always agree. Never null.
 */
function blockerDone(
  tx: Executor,
  blocker: { id: AnyPgColumn; status: AnyPgColumn; holdKind: AnyPgColumn },
): SQL {
  const record = alias(workRecords, "blocker_work");
  const records = (where: SQL | undefined) =>
    tx
      .select({ one: sql`1` })
      .from(record)
      .innerJoin(workRecordItems, eq(workRecordItems.workRecordId, record.id))
      .where(and(eq(workRecordItems.itemId, blocker.id), where));
  // coalesce: holdKind is nullable, and NOT (NULL) would silently unblock.
  return sql`coalesce(${or(
    eq(blocker.status, "live"),
    eq(blocker.holdKind, "canceled"),
    and(
      inArray(blocker.status, REVIEW_OR_LATER),
      exists(records(eq(record.state, "merged"))),
      notExists(records(ne(record.state, "merged"))),
    ),
  )}, false)`;
}

const blocker = alias(items, "blocker");

/** For relations joined with `blocker`: it holds up the ticket at the end. */
const stillBlocks = (tx: Executor) =>
  and(eq(itemRelations.kind, "blocks"), not(blockerDone(tx, blocker)));

/** No unfinished ticket blocks this one. */
const isUnblocked = (tx: Executor) =>
  notExists(
    tx
      .select({ one: sql`1` })
      .from(itemRelations)
      .innerJoin(blocker, eq(blocker.id, itemRelations.fromItemId))
      .where(and(eq(itemRelations.toItemId, items.id), stillBlocks(tx))),
  );

/* ------------------------------------------------------- ready or later */

/** Not live, not held, and in a project that isn't archived. */
export const isUnfinished = and(
  ne(items.status, "live"),
  isNull(items.holdKind),
  isNull(projects.archivedAt),
);

/** The owner's to do, now or later. */
const isManual = and(eq(items.owner, true), isUnfinished);

/**
 * TT-93: nothing holds it back: no blocker, no `waitingFor`, and its day has
 * started for the owner. Worked out on every read, so nobody has to flip it.
 * Never null.
 */
const nothingHoldsItBack = (tx: Executor) =>
  and(
    isNull(items.waitingFor),
    or(isNull(items.readyOn), lte(items.readyOn, ownersToday())),
    isUnblocked(tx),
  );

/**
 * The owner's tickets that the owner can do now (`true`), or that wait
 * (`false`). The Manual page, its badge, search_items and the overview all use
 * this. For queries on `items` joined with `projects`.
 */
export function manualWhere(tx: Executor, ready: boolean) {
  const free = sql`(${nothingHoldsItBack(tx)})`;
  return and(isManual, ready ? free : not(free));
}

/** True or false as in manualWhere; null for a ticket that is in neither. */
const readyColumn = (tx: Executor) =>
  sql<
    boolean | null
  >`case when ${isManual} then (${nothingHoldsItBack(tx)}) end`;

/** The day it still waits for; null once that day has started. */
const dayToCome = () =>
  sql<
    string | null
  >`case when ${items.readyOn} > ${ownersToday()} then ${items.readyOn} end`;

/** Most urgent first, then the longest waiting. */
export const manualOrder = () => [asc(PRIORITY_ORDER), asc(items.createdAt)];

/** Those with a day first, the soonest on top. */
export const laterOrder = () => [
  sql`${dayToCome()} asc nulls last`,
  ...manualOrder(),
];

export type Blocker = { key: string; title: string; owner: boolean };

/** What still blocks each of these tickets. */
export async function openBlockers(
  tx: Executor,
  ids: string[],
): Promise<Map<string, Blocker[]>> {
  const found = new Map<string, Blocker[]>();
  if (ids.length === 0) return found;
  const rows = await tx
    .select({
      itemId: itemRelations.toItemId,
      number: blocker.number,
      projectKey: projects.key,
      title: blocker.title,
      owner: blocker.owner,
    })
    .from(itemRelations)
    .innerJoin(blocker, eq(blocker.id, itemRelations.fromItemId))
    .innerJoin(projects, eq(projects.id, blocker.projectId))
    .where(and(inArray(itemRelations.toItemId, ids), stillBlocks(tx)))
    .orderBy(asc(itemRelations.createdAt));
  for (const { itemId, projectKey, number, title, owner } of rows)
    found.set(itemId, [
      ...(found.get(itemId) ?? []),
      { key: formatKey(projectKey, number), title, owner },
    ]);
  return found;
}

/** The keys of the unfinished tickets that each of these still blocks. */
export async function heldUpBy(
  tx: Executor,
  ids: string[],
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  if (ids.length === 0) return found;
  const rows = await tx
    .select({
      blockerId: itemRelations.fromItemId,
      number: items.number,
      projectKey: projects.key,
    })
    .from(itemRelations)
    .innerJoin(blocker, eq(blocker.id, itemRelations.fromItemId))
    .innerJoin(items, eq(items.id, itemRelations.toItemId))
    .innerJoin(projects, eq(projects.id, items.projectId))
    .where(
      and(
        inArray(itemRelations.fromItemId, ids),
        stillBlocks(tx),
        isUnfinished,
      ),
    )
    .orderBy(asc(itemRelations.createdAt));
  for (const { blockerId, projectKey, number } of rows)
    found.set(blockerId, [
      ...(found.get(blockerId) ?? []),
      formatKey(projectKey, number),
    ]);
  return found;
}

/* ------------------------------------------------------------------ types */

export type ClaimInfo = {
  agent: string;
  at: Date;
  connectionName: string | null;
  lastActiveAt: Date;
  stale: boolean;
  /** The agent's Claude session, when it gave its address. */
  sessionUrl: string | null;
};

export type HoldInfo = {
  kind: HoldKind;
  reason: string;
  at: Date | null;
  by: string | null;
};

export type WorkChip = {
  ref: string;
  repo: string;
  branch: string;
  prNumber: number | null;
  prUrl: string | null;
  state: WorkState;
};

export type ItemSummary = {
  id: string;
  key: string;
  projectKey: string;
  number: number;
  title: string;
  type: ItemType;
  priority: ItemPriority;
  /** How its project orders tickets; a ranked one doesn't show priorities. */
  ordering: ProjectOrdering;
  /** Its place in its stage, from 1, in a ranked project (null while held). */
  rank: number | null;
  status: ItemStatus;
  hold: HoldInfo | null;
  claim: ClaimInfo | null;
  /** The owner's name when the ticket is theirs to do by hand, else null. */
  owner: string | null;
  /** What it waits for that isn't a ticket. */
  waitingFor: string | null;
  /** The day the owner can do it from, like "2026-12-30". */
  readyOn: string | null;
  /** Whether the owner can do it now; null when it isn't the owner's to do. */
  ready: boolean | null;
  labels: { name: string; color: LabelColor }[];
  openQuestions: number;
  parentKey: string | null;
  subItems: { total: number; live: number };
  work: WorkChip[];
  createdAt: Date;
  updatedAt: Date;
  statusChangedAt: Date;
};

export type QuestionView = {
  number: number;
  body: string;
  /** Ready-made answers to pick from; empty for a plain question. */
  options: string[];
  /** The asker's pick among `options`, counted from 1. */
  recommended: number | null;
  askedBy: string;
  askedByKind: ActorKind;
  askedAt: Date;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: Date | null;
  withdrawnReason: string | null;
  withdrawnBy: string | null;
  withdrawnAt: Date | null;
  state: "open" | "answered" | "withdrawn";
};

export type CommentView = {
  id: string;
  kind: CommentKind;
  body: string;
  author: string;
  authorKind: ActorKind;
  workRef: string | null;
  createdAt: Date;
  editedAt: Date | null;
};

export type RelationView = {
  kind: RelationKind;
  /** outgoing: this item blocks/duplicates the other. */
  direction: "outgoing" | "incoming";
  item: {
    key: string;
    title: string;
    status: ItemStatus;
    holdKind: HoldKind | null;
  };
  /**
   * The other item counts as done for `blocks` (see blockerDone): Live,
   * canceled, or merged and in In Review or later. On an incoming `blocks`
   * relation, false means it still blocks this item.
   */
  done: boolean;
};

export type LinkView = {
  url: string;
  title: string | null;
  addedBy: string;
  addedByKind: ActorKind;
  addedAt: Date;
};

/** A branch below or above another one, with all its tickets. */
export type StackLink = { ref: string; itemKeys: string[]; state: WorkState };

export type WorkRecordView = WorkChip & {
  id: string;
  prTitle: string | null;
  /** The other tickets this branch finishes. */
  alsoOn: string[];
  stackedOn: StackLink | null;
  stackedBy: StackLink[];
  latestProgress: CommentView | null;
  updatedAt: Date;
};

export type ItemDetail = ItemSummary & {
  url: string;
  description: string;
  revision: number;
  createdBy: string;
  parent: { key: string; title: string; status: ItemStatus } | null;
  children: ItemSummary[];
  relations: RelationView[];
  links: LinkView[];
  blockedBy: { key: string; title: string; status: ItemStatus }[];
  questions: QuestionView[];
  workRecords: WorkRecordView[];
  latestProgress: CommentView | null;
  progressCount: number;
  allowedMoves: AllowedMove[];
};

/* ---------------------------------------------------------------- helpers */

export function itemUrl(key: string): string {
  return `${env().PUBLIC_URL}/${key}`;
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** The place in the ranking; the same for all in a project that has none. */
const RANK_ORDER = sql`case when ${projects.ordering} = 'rank' then ${items.rank} end asc nulls last`;

const itemColumns = (tx: Executor) => ({
  id: items.id,
  number: items.number,
  projectKey: projects.key,
  title: items.title,
  type: items.type,
  priority: items.priority,
  ordering: projects.ordering,
  status: items.status,
  holdKind: items.holdKind,
  holdReason: items.holdReason,
  heldAt: items.heldAt,
  heldByName: items.heldByName,
  claimedBy: items.claimedBy,
  claimedAt: items.claimedAt,
  claimConnectionId: items.claimConnectionId,
  claimSessionUrl: items.claimSessionUrl,
  claimSessionClaimedAt: items.claimSessionClaimedAt,
  parentId: items.parentId,
  owner: items.owner,
  waitingFor: items.waitingFor,
  readyOn: items.readyOn,
  ready: readyColumn(tx),
  createdAt: items.createdAt,
  updatedAt: items.updatedAt,
  statusChangedAt: items.statusChangedAt,
});

type BaseRow = {
  id: string;
  number: number;
  projectKey: string;
  title: string;
  type: ItemType;
  priority: ItemPriority;
  ordering: ProjectOrdering;
  status: ItemStatus;
  holdKind: HoldKind | null;
  holdReason: string | null;
  heldAt: Date | null;
  heldByName: string | null;
  claimedBy: string | null;
  claimedAt: Date | null;
  claimConnectionId: string | null;
  claimSessionUrl: string | null;
  claimSessionClaimedAt: Date | null;
  parentId: string | null;
  owner: boolean;
  waitingFor: string | null;
  readyOn: string | null;
  ready: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  statusChangedAt: Date;
};

/** Each ranked project's items by place in their stage, from 1. */
async function ranksInStage(
  tx: Executor,
  rows: BaseRow[],
): Promise<Map<string, number>> {
  const ids = rows
    .filter((row) => row.ordering === "rank")
    .map((row) => row.id);
  if (ids.length === 0) return new Map();
  const placed = tx
    .select({
      id: items.id,
      place:
        sql<number>`row_number() over (partition by ${items.projectId}, ${items.status} order by ${items.rank})`
          .mapWith(Number)
          .as("place"),
    })
    .from(items)
    .where(
      and(
        isNull(items.holdKind),
        inArray(
          items.projectId,
          tx
            .select({ projectId: items.projectId })
            .from(items)
            .where(inArray(items.id, ids)),
        ),
      ),
    )
    .as("placed");
  const places = await tx.select().from(placed).where(inArray(placed.id, ids));
  return new Map(places.map(({ id, place }) => [id, place]));
}

/** The claim of each of these tickets that has one. */
export async function claimsOf(
  tx: Executor,
  rows: Pick<
    BaseRow,
    | "id"
    | "claimedBy"
    | "claimedAt"
    | "claimConnectionId"
    | "claimSessionUrl"
    | "claimSessionClaimedAt"
  >[],
): Promise<Map<string, ClaimInfo>> {
  const ids = rows.map((row) => row.id);
  const connectionIds = [
    ...new Set(
      rows.flatMap((row) =>
        row.claimConnectionId ? [row.claimConnectionId] : [],
      ),
    ),
  ];
  const [activityRows, commentRows, connectionRows] = await Promise.all([
    tx
      .select({
        itemId: activity.itemId,
        name: activity.actorName,
        last: max(activity.createdAt),
      })
      .from(activity)
      .where(
        and(inArray(activity.itemId, ids), eq(activity.actorKind, "agent")),
      )
      .groupBy(activity.itemId, activity.actorName),
    tx
      .select({
        itemId: comments.itemId,
        name: comments.authorName,
        last: max(comments.createdAt),
      })
      .from(comments)
      .where(
        and(inArray(comments.itemId, ids), eq(comments.authorKind, "agent")),
      )
      .groupBy(comments.itemId, comments.authorName),
    connectionIds.length === 0
      ? Promise.resolve([])
      : tx
          .select({ id: agentConnections.id, name: agentConnections.name })
          .from(agentConnections)
          .where(inArray(agentConnections.id, connectionIds)),
  ]);
  const lastActive = new Map<string, Date>();
  for (const row of [...activityRows, ...commentRows]) {
    if (!row.last) continue;
    const key = `${row.itemId}\u0000${row.name}`;
    const previous = lastActive.get(key);
    if (!previous || previous < row.last) lastActive.set(key, row.last);
  }
  const connectionNames = new Map(
    connectionRows.map((row) => [row.id, row.name]),
  );
  const staleMs = env().CLAIM_STALE_HOURS * 3_600_000;
  const now = Date.now();

  const claims = new Map<string, ClaimInfo>();
  for (const row of rows) {
    if (!row.claimedBy || !row.claimedAt) continue;
    const activeAt = lastActive.get(`${row.id}\u0000${row.claimedBy}`);
    const lastActiveAt =
      activeAt && activeAt > row.claimedAt ? activeAt : row.claimedAt;
    claims.set(row.id, {
      agent: row.claimedBy,
      at: row.claimedAt,
      connectionName: row.claimConnectionId
        ? (connectionNames.get(row.claimConnectionId) ?? null)
        : null,
      lastActiveAt,
      stale: now - lastActiveAt.getTime() > staleMs,
      sessionUrl:
        row.claimSessionClaimedAt?.getTime() === row.claimedAt.getTime()
          ? row.claimSessionUrl
          : null,
    });
  }
  return claims;
}

/** Loads labels, questions, work, sub-items and claims for rows. */
async function summarize(
  tx: Executor,
  rows: BaseRow[],
): Promise<ItemSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const [
    places,
    labelRows,
    questionRows,
    workRows,
    childRows,
    parentRows,
    claims,
  ] = await Promise.all([
    ranksInStage(tx, rows),
    tx
      .select({
        itemId: itemLabels.itemId,
        name: labels.name,
        color: labels.color,
      })
      .from(itemLabels)
      .innerJoin(labels, eq(itemLabels.labelId, labels.id))
      .where(inArray(itemLabels.itemId, ids))
      .orderBy(labels.name),
    tx
      .select({ itemId: questions.itemId, value: count() })
      .from(questions)
      .where(
        and(
          inArray(questions.itemId, ids),
          isNull(questions.answer),
          isNull(questions.withdrawnAt),
        ),
      )
      .groupBy(questions.itemId),
    workOf(tx, ids),
    tx
      .select({
        parentId: items.parentId,
        total: count(),
        live: sql<number>`count(*) filter (where ${items.status} = 'live')`.mapWith(
          Number,
        ),
      })
      .from(items)
      .where(and(inArray(items.parentId, ids), isNull(items.holdKind)))
      .groupBy(items.parentId),
    (() => {
      const parentIds = [
        ...new Set(rows.flatMap((row) => (row.parentId ? [row.parentId] : []))),
      ];
      return parentIds.length === 0
        ? Promise.resolve([])
        : tx
            .select({
              id: items.id,
              number: items.number,
              projectKey: projects.key,
            })
            .from(items)
            .innerJoin(projects, eq(items.projectId, projects.id))
            .where(inArray(items.id, parentIds));
    })(),
    claimsOf(tx, rows),
  ]);

  const group = <T extends { itemId: string }>(list: T[]) => {
    const map = new Map<string, T[]>();
    for (const entry of list)
      map.set(entry.itemId, [...(map.get(entry.itemId) ?? []), entry]);
    return map;
  };
  const labelsByItem = group(labelRows);
  const openByItem = new Map(
    questionRows.map((row) => [row.itemId, row.value]),
  );
  const workByItem = group(workRows);
  const childrenByParent = new Map(
    childRows.flatMap((row) =>
      row.parentId ? [[row.parentId, row] as const] : [],
    ),
  );
  const parentKeys = new Map(
    parentRows.map((row) => [row.id, formatKey(row.projectKey, row.number)]),
  );

  return rows.map((row) => {
    const children = childrenByParent.get(row.id);
    return {
      id: row.id,
      key: formatKey(row.projectKey, row.number),
      projectKey: row.projectKey,
      number: row.number,
      title: row.title,
      type: row.type,
      priority: row.priority,
      ordering: row.ordering,
      rank: places.get(row.id) ?? null,
      status: row.status,
      hold:
        row.holdKind && row.holdReason !== null
          ? {
              kind: row.holdKind,
              reason: row.holdReason,
              at: row.heldAt,
              by: row.heldByName,
            }
          : null,
      claim: claims.get(row.id) ?? null,
      owner: row.owner ? env().OWNER_NAME : null,
      waitingFor: row.waitingFor,
      readyOn: row.readyOn,
      ready: row.ready,
      labels: (labelsByItem.get(row.id) ?? []).map(({ name, color }) => ({
        name,
        color,
      })),
      openQuestions: openByItem.get(row.id) ?? 0,
      parentKey: row.parentId ? (parentKeys.get(row.parentId) ?? null) : null,
      subItems: { total: children?.total ?? 0, live: children?.live ?? 0 },
      work: (workByItem.get(row.id) ?? []).map((record) => ({
        ref: workRef(record),
        repo: record.repo,
        branch: record.branch,
        prNumber: record.prNumber,
        prUrl: record.prUrl,
        state: record.state,
      })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      statusChangedAt: row.statusChangedAt,
    };
  });
}

export const isOpenQuestion = and(
  isNull(questions.answer),
  isNull(questions.withdrawnAt),
);

/** The ticket has a question nobody has answered or withdrawn. */
const hasOpenQuestion = sql<boolean>`exists (select 1 from ${questions}
  where ${questions.itemId} = ${items.id} and ${isOpenQuestion})`;

export const hasWorkIn = (state: WorkState) =>
  sql`exists (select 1 from ${workRecords}
    join ${workRecordItems} on ${workRecordItems.workRecordId} = ${workRecords.id}
    where ${workRecordItems.itemId} = ${items.id} and ${workRecords.state} = ${state})`;

/** At least one branch is merged and none is open. */
export const isMerged = sql<boolean>`(${hasWorkIn("merged")} and not ${hasWorkIn("open")})`;

/** TT-7: merged and waiting for a deploy. */
const isReadyToDeploy = sql<boolean>`(${items.status} = 'in_review' and ${isMerged})`;

/** Builds WHERE conditions for item filters. */
function filterConditions(tx: Executor, filters: ItemFilters): SQL[] {
  const conditions: (SQL | undefined)[] = [];
  if (filters.project) conditions.push(eq(projects.key, filters.project));
  if (filters.status?.length)
    conditions.push(inArray(items.status, filters.status));
  if (filters.type?.length) conditions.push(inArray(items.type, filters.type));
  if (filters.priority?.length)
    conditions.push(inArray(items.priority, filters.priority));
  if (filters.claimedBy)
    conditions.push(eq(items.claimedBy, filters.claimedBy));
  if (filters.claimed === true) conditions.push(isNotNull(items.claimedBy));
  if (filters.claimed === false) conditions.push(isNull(items.claimedBy));
  if (filters.owner !== undefined)
    conditions.push(eq(items.owner, filters.owner));
  if (filters.ready !== undefined)
    conditions.push(manualWhere(tx, filters.ready));
  const held = filters.held ?? "exclude";
  if (held === "exclude") conditions.push(isNull(items.holdKind));
  if (held === "only") conditions.push(isNotNull(items.holdKind));
  if (filters.labels?.length) {
    const wanted = filters.labels.map((name) => name.toLowerCase());
    conditions.push(
      sql`exists (select 1 from ${itemLabels} join ${labels} on ${labels.id} = ${itemLabels.labelId}
        where ${itemLabels.itemId} = ${items.id} and lower(${labels.name}) in ${wanted})`,
    );
  }
  if (filters.hasOpenQuestions === true) conditions.push(hasOpenQuestion);
  if (filters.hasOpenQuestions === false)
    conditions.push(sql`not ${hasOpenQuestion}`);
  if (filters.readyToDeploy !== undefined)
    conditions.push(
      filters.readyToDeploy ? isReadyToDeploy : sql`not ${isReadyToDeploy}`,
    );
  if (filters.updatedSince)
    conditions.push(gt(items.updatedAt, new Date(filters.updatedSince)));
  if (filters.parent) {
    const { projectKey, number } = parseItemKey(filters.parent);
    const parent = alias(items, "parent_item");
    const parentProject = alias(projects, "parent_project");
    conditions.push(
      sql`${items.parentId} = (select ${parent.id} from ${parent}
        join ${parentProject} on ${parentProject.id} = ${parent.projectId}
        where ${parentProject.key} = ${projectKey} and ${parent.number} = ${number})`,
    );
  }
  return conditions.filter((condition) => condition !== undefined);
}

/**
 * Two or more dashes with no word or quote between them ("-----", "- - -",
 * "|---|:-:|"): a line in pasted text, not an exclusion.
 */
const DASH_LINE = /-(?:[^\p{L}\p{N}"-]*-)+/gu;

function textMatch(query: string) {
  // Postgres reads each dash as a nested "not", and fails at about 40 of them.
  const words = query.replace(DASH_LINE, " ");
  const tsquery = sql`websearch_to_tsquery('english', ${words})`;
  const like = `%${escapeLike(query)}%`;
  const conditions: SQL[] = [
    sql`${items.search} @@ ${tsquery}`,
    sql`${items.title} ilike ${like}`,
    sql`exists (select 1 from ${comments} where ${comments.itemId} = ${items.id}
      and ${comments.deletedAt} is null and ${comments.search} @@ ${tsquery})`,
    sql`exists (select 1 from ${questions} where ${questions.itemId} = ${items.id}
      and ${questions.search} @@ ${tsquery})`,
    // External links: by words in the URL or title, or any part of the URL
    // ("TASK-260", or the whole Linear URL).
    sql`exists (select 1 from ${itemLinks} where ${itemLinks.itemId} = ${items.id}
      and (${itemLinks.search} @@ websearch_to_tsquery('simple', ${words})
        or ${itemLinks.url} ilike ${like} or ${itemLinks.title} ilike ${like}))`,
  ];
  let exactKey: SQL = sql`false`;
  if (isItemKey(query)) {
    const { projectKey, number } = parseItemKey(query);
    exactKey = sql`(${projects.key} = ${projectKey} and ${items.number} = ${number})`;
    conditions.push(exactKey);
  } else if (/^\d{1,9}$/.test(query)) {
    exactKey = sql`${items.number} = ${Number(query)}`;
    conditions.push(exactKey);
  }
  const rank = sql<number>`(case when ${exactKey} then 100 else 0 end)
    + (case when ${items.title} ilike ${like} then 1 else 0 end)
    + ts_rank(${items.search}, ${tsquery})`;
  return { condition: or(...conditions) ?? sql`true`, rank };
}

/* ----------------------------------------------------------------- search */

export type SearchOptions = { limit?: number; offset?: number };

export async function searchItems(
  tx: Executor,
  rawFilters: unknown,
  options: SearchOptions = {},
): Promise<{ items: ItemSummary[]; total: number; nextOffset: number | null }> {
  const filters = parseInput(itemFiltersSchema, rawFilters);
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions = filterConditions(tx, filters);
  let rank: SQL<number> | undefined;
  if (filters.query) {
    const match = textMatch(filters.query);
    conditions.push(match.condition);
    rank = match.rank;
  }
  const where = and(...conditions);
  const [totalRow] = await tx
    .select({ value: count() })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(where);
  const order =
    filters.updatedSince && !rank
      ? [desc(items.updatedAt), desc(items.id)]
      : [
          ...(rank ? [desc(rank)] : []),
          ...(filters.project ? [RANK_ORDER] : []),
          asc(PRIORITY_ORDER),
          desc(items.updatedAt),
        ];
  const rows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(where)
    .orderBy(...order)
    .limit(limit)
    .offset(offset);
  const total = totalRow?.value ?? 0;
  return {
    items: await summarize(tx, rows),
    total,
    nextOffset: offset + rows.length < total ? offset + rows.length : null,
  };
}

/* ------------------------------------------------------------------ board */

export type BoardGroup = {
  status: ItemStatus;
  label: string;
  meaning: string;
  items: ItemSummary[];
  /** Live items older than the window, not included in `items`. */
  hidden: number;
};

export type ProjectView = {
  key: string;
  name: string;
  description: string;
  repos: string[];
  ordering: ProjectOrdering;
  website: string | null;
  archived: boolean;
};

/** How long the project view keeps showing Live items by default. */
export const LIVE_WITHIN_DAYS = 14;

function liveCutoff(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

/** A project's items grouped by stage, held items excluded. */
export async function projectBoard(
  tx: Executor,
  projectKey: string,
  rawFilters: unknown = {},
  options: { liveWithinDays?: number | null } = {},
): Promise<{
  project: ProjectView;
  groups: BoardGroup[];
  held: Record<HoldKind, number>;
  /** A ranked project's keys across all stages, top first; else null. */
  order: string[] | null;
}> {
  const project = await getProject(tx, projectKey);
  const filters = parseInput(itemFiltersSchema, rawFilters);
  const conditions = filterConditions(tx, {
    ...filters,
    project: project.key,
    held: "exclude",
  });
  let rank: SQL<number> | undefined;
  if (filters.query) {
    const match = textMatch(filters.query);
    conditions.push(match.condition);
    rank = match.rank;
  }
  const liveWithinDays =
    options.liveWithinDays === undefined
      ? LIVE_WITHIN_DAYS
      : options.liveWithinDays;
  const cutoff = liveWithinDays === null ? null : liveCutoff(liveWithinDays);
  const visible = cutoff
    ? or(ne(items.status, "live"), gte(items.statusChangedAt, cutoff))
    : undefined;
  const rows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(...conditions, ...(visible ? [visible] : [])))
    .orderBy(
      // A strict order stays put, whatever the search.
      ...(project.ordering === "rank"
        ? [asc(items.rank)]
        : rank
          ? [desc(rank)]
          : []),
      asc(PRIORITY_ORDER),
      desc(items.updatedAt),
    );
  let hidden = 0;
  if (cutoff) {
    const [row] = await tx
      .select({ value: count() })
      .from(items)
      .innerJoin(projects, eq(items.projectId, projects.id))
      .where(
        and(
          ...conditions,
          eq(items.status, "live"),
          lt(items.statusChangedAt, cutoff),
        ),
      );
    hidden = row?.value ?? 0;
  }
  const summaries = await summarize(tx, rows);
  const heldRows = await tx
    .select({ kind: items.holdKind, value: count() })
    .from(items)
    .where(and(eq(items.projectId, project.id), isNotNull(items.holdKind)))
    .groupBy(items.holdKind);
  const held: Record<HoldKind, number> = { parked: 0, canceled: 0 };
  for (const row of heldRows) if (row.kind) held[row.kind] = row.value;
  return {
    project: {
      key: project.key,
      name: project.name,
      description: project.description,
      repos: project.repos,
      ordering: project.ordering,
      website: project.website,
      archived: project.archivedAt !== null,
    },
    groups: STAGES.map((stage) => ({
      status: stage.status,
      label: stage.label,
      meaning: stage.meaning,
      items: summaries.filter((item) => item.status === stage.status),
      hidden: stage.status === "live" ? hidden : 0,
    })),
    held,
    order:
      project.ordering === "rank" ? summaries.map((item) => item.key) : null,
  };
}

/**
 * The tickets before and after one in its project's default order: the
 * project view without filters, read top to bottom. The ticket itself always
 * has a place, even when the view leaves it out (held, or Live for longer
 * than the window).
 */
export async function itemNeighbours(
  tx: Executor,
  rawKey: string,
): Promise<{ previous: string | null; next: string | null }> {
  const { projectKey, number } = parseItemKey(rawKey);
  const rows = await tx
    .select({ number: items.number })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        eq(projects.key, projectKey),
        or(
          eq(items.number, number),
          and(
            isNull(items.holdKind),
            or(
              ne(items.status, "live"),
              gte(items.statusChangedAt, liveCutoff(LIVE_WITHIN_DAYS)),
            ),
          ),
        ),
      ),
    )
    // The status enum is declared in pipeline order.
    .orderBy(
      asc(items.status),
      RANK_ORDER,
      asc(PRIORITY_ORDER),
      desc(items.updatedAt),
    );
  const index = rows.findIndex((row) => row.number === number);
  const keyAt = (at: number) => {
    const row = rows[at];
    return row ? formatKey(projectKey, row.number) : null;
  };
  return index === -1
    ? { previous: null, next: null }
    : { previous: keyAt(index - 1), next: keyAt(index + 1) };
}

/* --------------------------------------------------------------- projects */

export async function getProject(tx: Executor, projectKey: string) {
  const key = projectKey.trim().toUpperCase();
  const [project] = await tx
    .select()
    .from(projects)
    .where(eq(projects.key, key));
  if (!project)
    throw notFound(`Project ${key}`, "List projects with list_projects.");
  return project;
}

export type ProjectSummary = ProjectView & {
  counts: Record<ItemStatus, number>;
  held: number;
  openQuestions: number;
};

export async function listProjects(
  tx: Executor,
  options: { includeArchived?: boolean } = {},
): Promise<ProjectSummary[]> {
  const rows = await tx
    .select()
    .from(projects)
    .where(options.includeArchived ? undefined : isNull(projects.archivedAt))
    .orderBy(projects.key);
  if (rows.length === 0) return [];
  const counts = await tx
    .select({
      projectId: items.projectId,
      status: items.status,
      value: count(),
    })
    .from(items)
    .where(isNull(items.holdKind))
    .groupBy(items.projectId, items.status);
  const held = await tx
    .select({ projectId: items.projectId, value: count() })
    .from(items)
    .where(isNotNull(items.holdKind))
    .groupBy(items.projectId);
  const open = await tx
    .select({ projectId: items.projectId, value: count() })
    .from(questions)
    .innerJoin(items, eq(questions.itemId, items.id))
    .where(
      and(
        isNull(questions.answer),
        isNull(questions.withdrawnAt),
        isNull(items.holdKind),
      ),
    )
    .groupBy(items.projectId);
  return rows.map((project) => {
    const byStatus = Object.fromEntries(
      STAGES.map((stage) => [stage.status, 0]),
    ) as Record<ItemStatus, number>;
    for (const row of counts)
      if (row.projectId === project.id) byStatus[row.status] = row.value;
    return {
      key: project.key,
      name: project.name,
      description: project.description,
      repos: project.repos,
      ordering: project.ordering,
      website: project.website,
      archived: project.archivedAt !== null,
      counts: byStatus,
      held: held.find((row) => row.projectId === project.id)?.value ?? 0,
      openQuestions:
        open.find((row) => row.projectId === project.id)?.value ?? 0,
    };
  });
}

/* ----------------------------------------------------------------- detail */

function toCommentView(
  row: typeof comments.$inferSelect,
  refs: Map<string, string>,
): CommentView {
  return {
    id: row.id,
    kind: row.kind,
    body: row.body,
    author: row.authorName,
    authorKind: row.authorKind,
    workRef: row.workRecordId ? (refs.get(row.workRecordId) ?? null) : null,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
  };
}

export async function getItemDetail(
  tx: Executor,
  rawKey: string,
  viewer: Actor | Reader,
): Promise<ItemDetail> {
  const { projectKey, number, key } = parseItemKey(rawKey);
  const [row] = await tx
    .select({
      ...itemColumns(tx),
      description: items.description,
      revision: items.revision,
      createdByName: items.createdByName,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(projects.key, projectKey), eq(items.number, number)));
  if (!row)
    throw notFound(
      `Item ${key}`,
      "Check the key, or find items with search_items.",
    );
  const [summary] = await summarize(tx, [row]);
  if (!summary) throw notFound(`Item ${key}`);

  const childRows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(eq(items.parentId, row.id))
    .orderBy(asc(items.number));

  const other = alias(items, "other_item");
  const otherProject = alias(projects, "other_project");
  const relationRows = await tx
    .select({
      kind: itemRelations.kind,
      fromItemId: itemRelations.fromItemId,
      otherNumber: other.number,
      otherProjectKey: otherProject.key,
      otherTitle: other.title,
      otherStatus: other.status,
      otherHold: other.holdKind,
      otherDone: sql<boolean>`${blockerDone(tx, other)}`,
    })
    .from(itemRelations)
    .innerJoin(
      other,
      sql`${other.id} = case when ${itemRelations.fromItemId} = ${row.id} then ${itemRelations.toItemId} else ${itemRelations.fromItemId} end`,
    )
    .innerJoin(otherProject, eq(other.projectId, otherProject.id))
    .where(
      or(
        eq(itemRelations.fromItemId, row.id),
        eq(itemRelations.toItemId, row.id),
      ),
    )
    .orderBy(itemRelations.createdAt);
  const relations: RelationView[] = relationRows.map((relation) => ({
    kind: relation.kind,
    direction: relation.fromItemId === row.id ? "outgoing" : "incoming",
    item: {
      key: formatKey(relation.otherProjectKey, relation.otherNumber),
      title: relation.otherTitle,
      status: relation.otherStatus,
      holdKind: relation.otherHold,
    },
    done: relation.otherDone,
  }));

  const links: LinkView[] = await tx
    .select({
      url: itemLinks.url,
      title: itemLinks.title,
      addedBy: itemLinks.addedByName,
      addedByKind: itemLinks.addedByKind,
      addedAt: itemLinks.createdAt,
    })
    .from(itemLinks)
    .where(eq(itemLinks.itemId, row.id))
    .orderBy(asc(itemLinks.createdAt), asc(itemLinks.url));

  let parent: ItemDetail["parent"] = null;
  if (row.parentId) {
    const [parentRow] = await tx
      .select({
        number: items.number,
        title: items.title,
        status: items.status,
        projectKey: projects.key,
      })
      .from(items)
      .innerJoin(projects, eq(items.projectId, projects.id))
      .where(eq(items.id, row.parentId));
    if (parentRow) {
      parent = {
        key: formatKey(parentRow.projectKey, parentRow.number),
        title: parentRow.title,
        status: parentRow.status,
      };
    }
  }

  const questionRows = await tx
    .select()
    .from(questions)
    .where(eq(questions.itemId, row.id))
    .orderBy(asc(questions.number));

  const records = await workOf(tx, [row.id]);
  const recordIds = records.map((record) => record.id);
  const baseIds = records.flatMap((record) =>
    record.stackedOnId ? [record.stackedOnId] : [],
  );
  const linked =
    recordIds.length + baseIds.length === 0
      ? []
      : await tx
          .select()
          .from(workRecords)
          .where(
            or(
              ...(baseIds.length ? [inArray(workRecords.id, baseIds)] : []),
              ...(recordIds.length
                ? [inArray(workRecords.stackedOnId, recordIds)]
                : []),
            ),
          );
  const ticketsByRecord = await ticketsOf(
    tx,
    [...records, ...linked].map((record) => record.id),
  );
  const keysOf = (recordId: string) =>
    (ticketsByRecord.get(recordId) ?? []).map((ticket) => ticket.key);
  const toStackLink = (record: (typeof linked)[number]): StackLink => ({
    ref: workRef(record),
    itemKeys: keysOf(record.id),
    state: record.state,
  });
  const refs = new Map(records.map((record) => [record.id, workRef(record)]));

  const progressRows = await tx
    .select()
    .from(comments)
    .where(
      and(
        eq(comments.itemId, row.id),
        eq(comments.kind, "progress"),
        isNull(comments.deletedAt),
      ),
    )
    .orderBy(desc(comments.createdAt));
  const progress = progressRows.map((comment) => toCommentView(comment, refs));

  const workViews: WorkRecordView[] = records.map((record) => {
    const base = record.stackedOnId
      ? linked.find((entry) => entry.id === record.stackedOnId)
      : undefined;
    return {
      id: record.id,
      ref: workRef(record),
      repo: record.repo,
      branch: record.branch,
      prNumber: record.prNumber,
      prUrl: record.prUrl,
      prTitle: record.prTitle,
      state: record.state,
      alsoOn: keysOf(record.id).filter((key) => key !== summary.key),
      stackedOn: base ? toStackLink(base) : null,
      stackedBy: linked
        .filter((entry) => entry.stackedOnId === record.id)
        .map(toStackLink),
      latestProgress:
        progress.find((comment) => comment.workRef === workRef(record)) ?? null,
      updatedAt: record.updatedAt,
    };
  });

  const blockedBy = relationRows
    .filter(
      (relation) =>
        relation.kind === "blocks" &&
        relation.fromItemId !== row.id &&
        !relation.otherDone,
    )
    .map((relation) => ({
      key: formatKey(relation.otherProjectKey, relation.otherNumber),
      title: relation.otherTitle,
      status: relation.otherStatus,
    }));

  return {
    ...summary,
    url: itemUrl(summary.key),
    description: row.description,
    revision: row.revision,
    createdBy: row.createdByName,
    parent,
    children: await summarize(tx, childRows),
    relations,
    links,
    blockedBy,
    questions: questionRows.map((question) => ({
      number: question.number,
      body: question.body,
      options: question.options,
      recommended: question.recommended,
      askedBy: question.askedByName,
      askedByKind: question.askedByKind,
      askedAt: question.createdAt,
      answer: question.answer,
      answeredBy: question.answeredByName,
      answeredAt: question.answeredAt,
      withdrawnReason: question.withdrawnReason,
      withdrawnBy: question.withdrawnByName,
      withdrawnAt: question.withdrawnAt,
      state:
        question.answer !== null
          ? "answered"
          : question.withdrawnAt
            ? "withdrawn"
            : "open",
    })),
    workRecords: workViews,
    latestProgress: progress[0] ?? null,
    progressCount: progress.length,
    allowedMoves: allowedMoves(
      {
        key: summary.key,
        status: summary.status,
        holdKind: summary.hold?.kind ?? null,
        claimedBy: summary.claim?.agent ?? null,
        owner: summary.owner !== null,
        openQuestions: summary.openQuestions,
      },
      viewer,
    ),
  };
}

/* --------------------------------------------------------------- timeline */

export type TimelineEntry =
  | { type: "comment"; at: Date; comment: CommentView }
  | {
      type: "activity";
      at: Date;
      id: string;
      kind: string;
      actor: string;
      actorKind: ActorKind;
      /** The connection an agent acted through, when it isn't its name. */
      via: string | null;
      data: Record<string, unknown>;
    };

/**
 * Comments, progress updates and activity, newest first. `before` pages back.
 */
export async function getTimeline(
  tx: Executor,
  rawKey: string,
  options: {
    before?: Date;
    limit?: number;
    include?: ("comments" | "progress" | "activity")[];
  } = {},
): Promise<{ entries: TimelineEntry[]; nextBefore: Date | null }> {
  const { projectKey, number, key } = parseItemKey(rawKey);
  const [item] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(projects.key, projectKey), eq(items.number, number)));
  if (!item) throw notFound(`Item ${key}`);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const include = new Set(
    options.include ?? ["comments", "progress", "activity"],
  );
  const kinds: CommentKind[] = [
    ...(include.has("comments") ? (["discussion"] as const) : []),
    ...(include.has("progress") ? (["progress"] as const) : []),
  ];
  const before = options.before;
  const records = await workOf(tx, [item.id]);
  const refs = new Map(records.map((record) => [record.id, workRef(record)]));
  const commentRows =
    kinds.length === 0
      ? []
      : await tx
          .select()
          .from(comments)
          .where(
            and(
              eq(comments.itemId, item.id),
              inArray(comments.kind, kinds),
              isNull(comments.deletedAt),
              ...(before ? [lt(comments.createdAt, before)] : []),
            ),
          )
          .orderBy(desc(comments.createdAt))
          .limit(limit + 1);
  const activityRows = include.has("activity")
    ? await tx
        .select({
          id: activity.id,
          createdAt: activity.createdAt,
          kind: activity.kind,
          actorName: activity.actorName,
          actorKind: activity.actorKind,
          connectionName: agentConnections.name,
          data: activity.data,
        })
        .from(activity)
        .leftJoin(
          agentConnections,
          eq(agentConnections.id, activity.actorConnectionId),
        )
        .where(
          and(
            eq(activity.itemId, item.id),
            ...(before ? [lt(activity.createdAt, before)] : []),
          ),
        )
        .orderBy(desc(activity.createdAt))
        .limit(limit + 1)
    : [];
  const entries: TimelineEntry[] = [
    ...commentRows.map((comment) => ({
      type: "comment" as const,
      at: comment.createdAt,
      comment: toCommentView(comment, refs),
    })),
    ...activityRows.map((entry) => ({
      type: "activity" as const,
      at: entry.createdAt,
      id: entry.id,
      kind: entry.kind,
      actor: entry.actorName,
      actorKind: entry.actorKind,
      via:
        entry.connectionName && entry.connectionName !== entry.actorName
          ? entry.connectionName
          : null,
      data: entry.data,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const page = entries.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: page,
    nextBefore: entries.length > limit && last ? last.at : null,
  };
}

/* ------------------------------------------------------------ agent views */

/**
 * An agent can pick the ticket up now: Todo, unclaimed, not the owner's, not
 * held, no open questions, and not blocked by an unfinished item (see blockerDone).
 * For queries on `items` joined with `projects`. find_work and the Start
 * button (src/server/agent-starts) both use it, so they always agree.
 */
export function canBePickedUp(tx: Executor) {
  const child = alias(items, "child");
  return and(
    eq(items.status, "todo"),
    isNull(items.claimedBy),
    eq(items.owner, false),
    isNull(items.holdKind),
    isNull(projects.archivedAt),
    notExists(
      tx
        .select({ one: sql`1` })
        .from(questions)
        .where(
          and(
            eq(questions.itemId, items.id),
            isNull(questions.answer),
            isNull(questions.withdrawnAt),
          ),
        ),
    ),
    isUnblocked(tx),
    // An umbrella's work is in its sub-items (see umbrella.ts).
    notExists(
      tx
        .select({ one: sql`1` })
        .from(child)
        .where(
          and(
            eq(child.parentId, items.id),
            or(isNull(child.holdKind), ne(child.holdKind, "canceled")),
          ),
        ),
    ),
  );
}

/**
 * Tickets an agent can pick up now (see canBePickedUp).
 * Highest priority first, then the longest waiting. In a ranked project, in
 * the order of its ranking; across projects its tickets of one priority stay
 * together in that order, placed by the one that has waited longest.
 */
export async function findWork(
  tx: Executor,
  options: { project?: string; limit?: number } = {},
): Promise<ItemSummary[]> {
  const rows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        canBePickedUp(tx),
        ...(options.project
          ? [eq(projects.key, options.project.toUpperCase())]
          : []),
      ),
    )
    .orderBy(
      ...(options.project
        ? [RANK_ORDER, asc(PRIORITY_ORDER)]
        : [
            asc(PRIORITY_ORDER),
            sql`min(${items.statusChangedAt}) over (partition by ${items.priority},
              case when ${projects.ordering} = 'rank' then ${items.projectId} else ${items.id} end)`,
            asc(items.projectId),
            RANK_ORDER,
          ]),
      asc(items.statusChangedAt),
    )
    .limit(Math.min(Math.max(options.limit ?? 10, 1), 50));
  return summarize(tx, rows);
}

/** Everything claimed by an agent, most recently changed first. */
export async function myWork(
  tx: Executor,
  agent: string,
): Promise<ItemSummary[]> {
  const rows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(eq(items.claimedBy, agent))
    .orderBy(desc(items.updatedAt));
  return summarize(tx, rows);
}

/** Parked or canceled items, newest hold first. */
export async function heldItems(
  tx: Executor,
  kind: HoldKind,
  options: { project?: string } = {},
): Promise<ItemSummary[]> {
  const rows = await tx
    .select(itemColumns(tx))
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        eq(items.holdKind, kind),
        ...(options.project
          ? [eq(projects.key, options.project.toUpperCase())]
          : []),
      ),
    )
    .orderBy(desc(items.heldAt));
  return summarize(tx, rows);
}

/** The stages the In progress page shows: work someone is doing or reviewing. */
export const IN_PROGRESS_STAGES = [
  "in_progress",
  "in_pr",
  "in_review",
] as const;

const inProgressWhere = and(
  inArray(items.status, [...IN_PROGRESS_STAGES]),
  isNull(projects.archivedAt),
);

export type InProgressItem = ItemSummary & { projectName: string };

/**
 * TT-24: every ticket in an active stage across all non-archived projects,
 * grouped by stage, most recently updated first. Held items are included
 * (the row shows the hold) so nothing being worked silently disappears.
 */
export async function inProgressItems(tx: Executor): Promise<{
  groups: { status: ItemStatus; label: string; items: InProgressItem[] }[];
}> {
  const rows = await tx
    .select({ ...itemColumns(tx), projectName: projects.name })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(inProgressWhere)
    .orderBy(desc(items.updatedAt));
  const names = new Map(rows.map((row) => [row.id, row.projectName]));
  const summaries = (await summarize(tx, rows)).map((item) => {
    const projectName = names.get(item.id);
    if (projectName === undefined)
      throw new Error(`inProgressItems: no project name for ${item.key}`);
    return { ...item, projectName };
  });
  return {
    groups: IN_PROGRESS_STAGES.map((status) => ({
      status,
      label: STAGE_BY_STATUS[status].label,
      items: summaries.filter((item) => item.status === status),
    })),
  };
}

/** How many tickets the In progress page lists, for the sidebar badge. */
export async function inProgressCount(tx: Executor): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(inProgressWhere);
  return row?.value ?? 0;
}

export type ManualItem = ItemSummary & {
  projectName: string;
  /** Unfinished tickets that wait for this one. */
  blocks: { key: string; title: string }[];
  /** Other tickets it is linked to: usually the work that needed it. */
  related: { key: string; title: string }[];
  /** Unfinished tickets this one waits for. */
  blockedBy: Blocker[];
  /** Its `readyOn`, until that day starts. */
  dayToCome: string | null;
};

/**
 * TT-35: everything waiting for the owner to do by hand, across all
 * non-archived projects and whatever the stage. The ready ones come first:
 * those that hold up other work, then by priority, then the longest waiting.
 * Then the later ones (TT-93), in laterOrder.
 */
export async function manualItems(tx: Executor): Promise<ManualItem[]> {
  const rows = await tx
    .select({
      ...itemColumns(tx),
      projectName: projects.name,
      dayToCome: dayToCome(),
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(isManual)
    .orderBy(...laterOrder());
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const links = await tx
    .select({
      fromId: itemRelations.fromItemId,
      toId: itemRelations.toItemId,
      kind: itemRelations.kind,
      otherId: items.id,
      number: items.number,
      projectKey: projects.key,
      title: items.title,
      finished: sql<boolean>`${items.status} = 'live' or ${items.holdKind} is not distinct from 'canceled'`,
    })
    .from(itemRelations)
    .innerJoin(
      items,
      or(
        eq(items.id, itemRelations.fromItemId),
        eq(items.id, itemRelations.toItemId),
      ),
    )
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(
      and(
        ne(itemRelations.kind, "duplicate"),
        or(
          inArray(itemRelations.fromItemId, ids),
          inArray(itemRelations.toItemId, ids),
        ),
      ),
    )
    .orderBy(asc(itemRelations.createdAt));
  const linked = (id: string) => {
    const blocks: ManualItem["blocks"] = [];
    const related: ManualItem["related"] = [];
    for (const link of links) {
      if (link.otherId === id || (link.fromId !== id && link.toId !== id))
        continue;
      const waits = link.kind === "blocks" && link.fromId === id;
      // What blocks this ticket isn't what caused it.
      if (link.kind === "blocks" && !waits) continue;
      const entry = {
        key: formatKey(link.projectKey, link.number),
        title: link.title,
      };
      if (waits && !link.finished) blocks.push(entry);
      else related.push(entry);
    }
    return { blocks, related };
  };
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const blockers = await openBlockers(tx, ids);
  const all = (await summarize(tx, rows)).map((item) => {
    const row = rowById.get(item.id);
    if (!row) throw new Error(`manualItems: no row for ${item.key}`);
    return {
      ...item,
      projectName: row.projectName,
      dayToCome: row.dayToCome,
      blockedBy: blockers.get(item.id) ?? [],
      ...linked(item.id),
    };
  });
  // No ready ticket has a day to come, so these are in manualOrder.
  const ready = all.filter((item) => item.ready);
  return [
    ...ready.filter((item) => item.blocks.length > 0),
    ...ready.filter((item) => item.blocks.length === 0),
    ...all.filter((item) => !item.ready),
  ];
}

/** How many tickets the owner can do now, for the sidebar badge. */
export async function manualCount(tx: Executor): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(manualWhere(tx, true));
  return row?.value ?? 0;
}

const inboxWhere = (project?: string) =>
  and(
    // The owner's own tickets are on the Manual page, not up for review.
    or(
      hasOpenQuestion,
      and(eq(items.status, "in_review"), eq(items.owner, false)),
    ),
    isNull(items.holdKind),
    isNull(projects.archivedAt),
    ...(project ? [eq(projects.key, project.toUpperCase())] : []),
  );

export type InboxItem = ItemSummary & {
  /** The open questions, in the order they were asked. */
  questions: Pick<
    QuestionView,
    "number" | "body" | "options" | "recommended" | "askedBy" | "askedAt"
  >[];
  /** In In Review, and an agent's: waiting for the owner to review it. */
  review: boolean;
  /** Merged and waiting for a deploy (TT-7's rule). */
  merged: boolean;
  /** When it last started waiting: its newest question, or the move to review. */
  waitingSince: Date;
};

export type InboxProject = { key: string; name: string; items: InboxItem[] };

/**
 * TT-9: everything waiting for the owner's answer or review, across all
 * non-archived projects. Newest first, grouped by project; the project with
 * the newest entry comes first. Held tickets are left out.
 */
export async function inbox(
  tx: Executor,
  options: { project?: string } = {},
): Promise<InboxProject[]> {
  const rows = await tx
    .select({
      ...itemColumns(tx),
      projectName: projects.name,
      merged: isReadyToDeploy,
    })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(inboxWhere(options.project));
  if (rows.length === 0) return [];
  const [summaries, open] = await Promise.all([
    summarize(tx, rows),
    tx
      .select({
        itemId: questions.itemId,
        number: questions.number,
        body: questions.body,
        options: questions.options,
        recommended: questions.recommended,
        askedBy: questions.askedByName,
        askedAt: questions.createdAt,
      })
      .from(questions)
      .where(
        and(
          inArray(
            questions.itemId,
            rows.map((row) => row.id),
          ),
          isOpenQuestion,
        ),
      )
      .orderBy(asc(questions.number)),
  ]);
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const entries = summaries.map((item) => {
    const row = rowById.get(item.id);
    if (!row) throw new Error(`inbox: no row for ${item.key}`);
    const asked = open
      .filter((question) => question.itemId === item.id)
      .map(({ itemId: _, ...question }) => question);
    const review = item.status === "in_review" && !row.owner;
    const waitingSince = new Date(
      Math.max(
        review ? row.statusChangedAt.getTime() : 0,
        ...asked.map((question) => question.askedAt.getTime()),
      ),
    );
    return {
      projectName: row.projectName,
      item: {
        ...item,
        questions: asked,
        review,
        merged: review && row.merged,
        waitingSince,
      },
    };
  });
  entries.sort(
    (a, b) => b.item.waitingSince.getTime() - a.item.waitingSince.getTime(),
  );
  const groups = new Map<string, InboxProject>();
  for (const { projectName, item } of entries) {
    const group = groups.get(item.projectKey);
    if (group) group.items.push(item);
    else
      groups.set(item.projectKey, {
        key: item.projectKey,
        name: projectName,
        items: [item],
      });
  }
  return [...groups.values()];
}

/** How many tickets the Inbox lists, for the sidebar badge. */
export async function inboxCount(tx: Executor): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(inboxWhere());
  return row?.value ?? 0;
}

export async function listLabels(tx: Executor) {
  const rows = await tx
    .select({
      id: labels.id,
      name: labels.name,
      color: labels.color,
      items:
        sql<number>`(select count(*) from ${itemLabels} where ${itemLabels.labelId} = ${labels.id})`.mapWith(
          Number,
        ),
    })
    .from(labels)
    .orderBy(labels.name);
  return rows;
}
