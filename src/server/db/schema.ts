import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { v7 as uuidv7 } from "uuid";
import { ATTACHMENT_CONTENT_TYPES } from "@/lib/attachment-types";
import type { Actor } from "@/server/domain/actor";

/* ------------------------------------------------------------------ enums */

import {
  ACTOR_KINDS,
  AGENT_START_STATES,
  COMMENT_KINDS,
  HOLD_KINDS,
  ITEM_PRIORITIES,
  PROJECT_ORDERINGS,
  ITEM_STATUSES,
  ITEM_TYPES,
  RELATION_KINDS,
  WORK_STATES,
  type LabelColor,
} from "@/lib/enums";

export * from "@/lib/enums";
export * from "./auth-schema";

export const itemType = pgEnum("item_type", ITEM_TYPES);
export const itemPriority = pgEnum("item_priority", ITEM_PRIORITIES);
export const projectOrdering = pgEnum("project_ordering", PROJECT_ORDERINGS);
export const itemStatus = pgEnum("item_status", ITEM_STATUSES);
export const holdKind = pgEnum("hold_kind", HOLD_KINDS);
export const relationKind = pgEnum("relation_kind", RELATION_KINDS);
export const workState = pgEnum("work_state", WORK_STATES);
export const commentKind = pgEnum("comment_kind", COMMENT_KINDS);
export const actorKind = pgEnum("actor_kind", ACTOR_KINDS);
export const agentStartState = pgEnum("agent_start_state", AGENT_START_STATES);

/* ---------------------------------------------------------------- helpers */

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());

const createdAt = () =>
  timestamp({ withTimezone: true }).notNull().defaultNow();

const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/* ------------------------------------------------------- agent connections */

/**
 * One per approved OAuth grant: a machine or bot the owner connected with a
 * PIN. Agents working through it identify themselves by name per call.
 */
export const agentConnections = pgTable(
  "agent_connections",
  {
    id: id(),
    name: text().notNull(),
    oauthClientId: text().notNull(),
    clientName: text().notNull(),
    approvedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.oauthClientId)],
);

export const AGENT_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "denied",
  "issued",
] as const;
export type AgentApprovalStatus = (typeof AGENT_APPROVAL_STATUSES)[number];
export const agentApprovalStatus = pgEnum(
  "agent_approval_status",
  AGENT_APPROVAL_STATUSES,
);

/**
 * A connection request waiting on the owner: the /connect page shows
 * `userCode`, and the owner types it in Settings → Agents to approve or deny
 * it. Codes are unique for good. Once approved, the next poll from /connect
 * creates the connection and issues the authorization code (`issued`).
 */
export const agentApprovals = pgTable("agent_approvals", {
  id: id(),
  /** Eight characters, stored without the dash (shown as KQ7M-3XHP). */
  userCode: text().notNull().unique(),
  oauthClientId: text().notNull(),
  clientName: text().notNull(),
  redirectHost: text().notNull(),
  /** The client's authorization request, as verified from better-auth. */
  authorizationQuery: text().notNull(),
  status: agentApprovalStatus().notNull().default("pending"),
  /** The name the owner gave the connection when approving. */
  connectionName: text(),
  connectionId: uuid().references(() => agentConnections.id, {
    onDelete: "set null",
  }),
  createdAt: createdAt(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  decidedAt: timestamp({ withTimezone: true }),
});

/* --------------------------------------------------------------- projects */

export const projects = pgTable(
  "projects",
  {
    id: id(),
    key: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    /** Repositories (owner/name) agents work in for this project. */
    repos: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The live site (https), linked from the project's card and header. */
    website: text(),
    nextNumber: integer().notNull().default(1),
    /** By priority, or by each item's `rank` (TT-34). */
    ordering: projectOrdering().notNull().default("priority"),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex().on(t.key),
    check("projects_key_format", sql`${t.key} ~ '^[A-Z][A-Z0-9]{1,9}$'`),
  ],
);

/* ------------------------------------------------------------------ items */

export const items = pgTable(
  "items",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    number: integer().notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    type: itemType().notNull(),
    priority: itemPriority().notNull().default("none"),
    status: itemStatus().notNull().default("backlog"),
    parentId: uuid().references((): AnyPgColumn => items.id, {
      onDelete: "set null",
    }),
    /** The owner's to do, by hand: agents skip it (TT-35). */
    owner: boolean().notNull().default(false),
    /** What it waits for that isn't a ticket, in a few words (TT-93, TT-91). */
    waitingFor: text(),
    /** The day it can be done from, in the owner's time zone (TT-93). */
    readyOn: date({ mode: "string" }),
    /**
     * Where it stands in its project, lowest first, when the project is
     * ordered by rank. One order for all stages, so a move keeps its place.
     * Exact decimals always leave room for one more in between, so ranking
     * an item changes only its own row. Kept when a project goes back to
     * priority; null for items that were never ranked.
     */
    rank: numeric(),

    holdKind: holdKind(),
    holdReason: text(),
    heldAt: timestamp({ withTimezone: true }),
    heldByKind: actorKind(),
    heldByName: text(),

    claimedBy: text(),
    claimedAt: timestamp({ withTimezone: true }),
    claimConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    /** The claiming agent's Claude session, if it gave one (TT-54). */
    claimSessionUrl: text(),
    /**
     * The claimed_at of the claim the session was given for. It is shown only
     * while the two match: the app version before these columns, running
     * beside this one during a rollout, replaces a claim without clearing them.
     */
    claimSessionClaimedAt: timestamp({ withTimezone: true }),

    statusChangedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Increments on every change; used for optimistic concurrency. */
    revision: integer().notNull().default(1),

    createdByKind: actorKind().notNull(),
    createdByName: text().notNull(),
    createdByConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),

    search: tsvector().generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce("title", '')), 'A') || setweight(to_tsvector('english', coalesce("description", '')), 'B')`,
    ),
  },
  (t) => [
    uniqueIndex().on(t.projectId, t.number),
    index().on(t.projectId, t.status),
    // Partial, so changing a rank doesn't take a key lock on the row.
    uniqueIndex("items_project_id_rank_idx")
      .on(t.projectId, t.rank)
      .where(sql`${t.rank} IS NOT NULL`),
    index().on(t.parentId),
    index().on(t.claimedBy),
    index("items_search_idx").using("gin", t.search),
    index("items_title_trgm_idx").using("gin", sql`${t.title} gin_trgm_ops`),
    check(
      "items_hold_consistent",
      sql`(${t.holdKind} IS NULL) = (${t.holdReason} IS NULL)`,
    ),
    check(
      "items_claim_consistent",
      sql`(${t.claimedBy} IS NULL) = (${t.claimedAt} IS NULL)`,
    ),
    check("items_not_own_parent", sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
  ],
);

/* ----------------------------------------------------------------- labels */

export const labels = pgTable(
  "labels",
  {
    id: id(),
    name: text().notNull(),
    color: text().$type<LabelColor>().notNull().default("gray"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("labels_name_lower_idx").on(sql`lower(${t.name})`)],
);

export const itemLabels = pgTable(
  "item_labels",
  {
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    labelId: uuid()
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.labelId] }),
    index().on(t.labelId),
  ],
);

/* -------------------------------------------------------------- relations */

/**
 * `blocks`: from blocks to. `duplicate`: from duplicates to. `related` is
 * symmetric and stored once, with from < to.
 */
export const itemRelations = pgTable(
  "item_relations",
  {
    id: id(),
    fromItemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    toItemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    kind: relationKind().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.fromItemId, t.toItemId, t.kind),
    index().on(t.toItemId),
    check("item_relations_not_self", sql`${t.fromItemId} <> ${t.toItemId}`),
  ],
);

/* --------------------------------------------------------- external links */

/**
 * Links from an item to things outside the tracker (a Linear ticket, a
 * GitHub issue, a doc). https only; one row per (item, url). Searchable at
 * weight C, with URL punctuation split into words so "TASK-260" matches.
 */
export const itemLinks = pgTable(
  "item_links",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    url: text().notNull(),
    title: text(),
    addedByKind: actorKind().notNull(),
    addedByName: text().notNull(),
    createdAt: createdAt(),
    search: tsvector().generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', regexp_replace(coalesce("url", ''), '[^[:alnum:]]+', ' ', 'g') || ' ' || coalesce("title", '')), 'C')`,
    ),
  },
  (t) => [
    uniqueIndex().on(t.itemId, t.url),
    index("item_links_search_idx").using("gin", t.search),
    check("item_links_https", sql`${t.url} like 'https://%'`),
  ],
);

/* -------------------------------------------------------------- questions */

export const questions = pgTable(
  "questions",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    /** Q1, Q2, ... within the item. */
    number: integer().notNull(),
    body: text().notNull(),
    /** Ready-made answers the owner can pick with one click, in order. */
    options: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The asker's pick among `options`, counted from 1. */
    recommended: integer(),
    askedByKind: actorKind().notNull(),
    askedByName: text().notNull(),
    askedByConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    answer: text(),
    answeredByKind: actorKind(),
    answeredByName: text(),
    answeredAt: timestamp({ withTimezone: true }),
    withdrawnReason: text(),
    withdrawnByName: text(),
    withdrawnAt: timestamp({ withTimezone: true }),
    search: tsvector().generatedAlwaysAs(
      sql`to_tsvector('english', coalesce("body", '') || ' ' || coalesce("answer", ''))`,
    ),
  },
  (t) => [
    uniqueIndex().on(t.itemId, t.number),
    index("questions_open_idx")
      .on(t.itemId)
      .where(sql`${t.answer} IS NULL AND ${t.withdrawnAt} IS NULL`),
    index("questions_search_idx").using("gin", t.search),
    check(
      "questions_answered_or_withdrawn",
      sql`NOT (${t.answer} IS NOT NULL AND ${t.withdrawnAt} IS NOT NULL)`,
    ),
    check(
      "questions_recommended_is_an_option",
      sql`${t.recommended} IS NULL OR ${t.recommended} BETWEEN 1 AND cardinality(${t.options})`,
    ),
  ],
);

/* ----------------------------------------------------------- work records */

/**
 * One row per branch. PR fields are filled once a PR exists. `stackedOnId`
 * points at the record this branch/PR is based on (possibly on another
 * ticket); null means it targets the repository's default branch.
 */
export const workRecords = pgTable(
  "work_records",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    repo: text().notNull(),
    branch: text().notNull(),
    prNumber: integer(),
    prUrl: text(),
    prTitle: text(),
    state: workState().notNull().default("open"),
    stackedOnId: uuid().references((): AnyPgColumn => workRecords.id, {
      onDelete: "set null",
    }),
    createdByName: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // GitHub's repo names ignore case (inRepo in work.ts); Git's branch
    // names don't.
    uniqueIndex("work_records_repo_branch_idx").on(
      sql`lower(${t.repo})`,
      t.branch,
    ),
    uniqueIndex("work_records_repo_pr_idx")
      .on(sql`lower(${t.repo})`, t.prNumber)
      .where(sql`${t.prNumber} IS NOT NULL`),
    index().on(t.itemId),
    index().on(t.stackedOnId),
    check(
      "work_records_not_self_stacked",
      sql`${t.stackedOnId} IS DISTINCT FROM ${t.id}`,
    ),
  ],
);

/**
 * TT-75: the further tickets of a branch that finishes several, next to the
 * first one in `work_records.item_id`. To read a branch's tickets or a
 * ticket's branches, use `workRecordItems`, which has them all.
 */
export const workRecordMoreItems = pgTable(
  "work_record_more_items",
  {
    workRecordId: uuid()
      .notNull()
      .references(() => workRecords.id, { onDelete: "cascade" }),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workRecordId, t.itemId] }),
    index().on(t.itemId),
  ],
);

/** Every (branch, ticket) pair; `addedAt` puts a branch's first ticket first. */
export const workRecordItems = pgView("work_record_items", {
  workRecordId: uuid("work_record_id").notNull(),
  itemId: uuid("item_id").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
}).as(
  sql`select "id" as "work_record_id", "item_id", "created_at" as "added_at" from "work_records" union all select "work_record_id", "item_id", "created_at" as "added_at" from "work_record_more_items"`,
);

/* --------------------------------------------------------------- comments */

export const comments = pgTable(
  "comments",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    kind: commentKind().notNull(),
    body: text().notNull(),
    /** Progress updates point at the branch or PR they are about. */
    workRecordId: uuid().references(() => workRecords.id, {
      onDelete: "set null",
    }),
    authorKind: actorKind().notNull(),
    authorName: text().notNull(),
    authorConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    editedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    search: tsvector().generatedAlwaysAs(
      sql`to_tsvector('english', coalesce("body", ''))`,
    ),
  },
  (t) => [
    index().on(t.itemId, t.createdAt),
    index("comments_search_idx").using("gin", t.search),
  ],
);

/* ------------------------------------------------------------ attachments */

/**
 * An image or video stored in S3-compatible storage under `storageKey`,
 * attached to an item (its description) or to one of its comments. Bytes
 * never touch the database; the type is checked against the file's contents
 * before the row is written, and the CHECK keeps the list closed.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    /** Null while pending: uploaded in the create dialog, item not created. */
    itemId: uuid().references(() => items.id, { onDelete: "cascade" }),
    commentId: uuid().references(() => comments.id, { onDelete: "cascade" }),
    uploaderKind: actorKind().notNull(),
    uploaderName: text().notNull(),
    uploaderConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    filename: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.storageKey),
    index().on(t.itemId, t.createdAt),
    index().on(t.commentId),
    check("attachments_size_positive", sql`${t.size} > 0`),
    check(
      "attachments_content_type",
      sql.raw(
        `"content_type" IN (${ATTACHMENT_CONTENT_TYPES.map((type) => `'${type}'`).join(", ")})`,
      ),
    ),
  ],
);

/**
 * An upload in progress, from the web app or an agent
 * (src/server/storage/upload-sessions.ts). In the database because any copy
 * of the app may get its next chunk (TT-42). Its first `parts` chunks wait in
 * storage. The row goes when the upload ends, or after a minute without news.
 */
export const uploadSessions = pgTable(
  "upload_sessions",
  {
    id: uuid().primaryKey(),
    /** Who started it, and so who the attachment is from. */
    actor: jsonb().$type<Actor>().notNull(),
    /** Null for a file added in the create dialog, before its item exists. */
    itemKey: text(),
    commentId: uuid(),
    filename: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    received: integer().notNull().default(0),
    parts: integer().notNull().default(0),
    /** A chunk is being handled. */
    busy: boolean().notNull().default(false),
    touchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.touchedAt)],
);

/**
 * An agent's chunked upload from the create_upload MCP tool (TT-13). Only
 * the token's SHA-256 is stored. It is bound to the connection that asked
 * for it, the item (and comment), the declared size and type, and the
 * upload session (`upload_sessions`) its chunks feed. It expires, and dies (`used_at`) when the session completes,
 * fails or times out.
 */
export const attachmentUploads = pgTable(
  "attachment_uploads",
  {
    id: id(),
    tokenHash: text().notNull(),
    /** Its row in `upload_sessions`, which goes when the upload ends. */
    sessionId: text().notNull(),
    connectionId: uuid()
      .notNull()
      .references(() => agentConnections.id, { onDelete: "cascade" }),
    agentName: text().notNull(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    commentId: uuid().references(() => comments.id, { onDelete: "cascade" }),
    filename: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.tokenHash),
    index().on(t.expiresAt),
    check("attachment_uploads_size_positive", sql`${t.size} > 0`),
  ],
);

/* ----------------------------------------------------------- agent starts */

/**
 * A click on Start, saved before the starter hears of it (TT-86). It stays the
 * ticket's one unfinished start, also after a failure, until an agent claims
 * the ticket: so a retry, from either pod, sends the same ID.
 */
export const agentStarts = pgTable(
  "agent_starts",
  {
    /** The start ID the starter gets. */
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    state: agentStartState().notNull(),
    /** The agent's name, once the starter gave it; then it's in the history. */
    agent: text(),
    /** Why it failed. Never the text of a 503, which can hold a sign-in code. */
    error: text(),
    /** How often the starter took it and it failed after that. */
    failures: integer().notNull().default(0),
    sentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("agent_starts_unfinished_idx")
      .on(t.itemId)
      .where(sql`${t.finishedAt} IS NULL`),
  ],
);

/* --------------------------------------------------------------- activity */

export const activity = pgTable(
  "activity",
  {
    id: id(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    actorKind: actorKind().notNull(),
    actorName: text().notNull(),
    actorConnectionId: uuid().references(() => agentConnections.id, {
      onDelete: "set null",
    }),
    kind: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.itemId, t.createdAt)],
);
