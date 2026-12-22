import { and, desc, eq, inArray, isNull, lt, max, min } from "drizzle-orm";
import type { Executor } from "@/server/db/client";
import {
  activity,
  agentConnections,
  comments,
  items,
  projects,
  type CommentKind,
} from "@/server/db/schema";
import { formatKey } from "./keys";

/**
 * TT-10: who acts through a connection. Many agents can share one, each
 * passing its own name on every write; the names are self-declared, so this
 * is a record of what they said, not a credential. Every write leaves an
 * activity row, except comments and progress updates, which are their own.
 */

/** Names not seen for this long are folded away under "older". */
const OLDER_AFTER_MS = 30 * 86_400_000;

export type SeenAgent = {
  name: string;
  firstSeen: Date;
  lastSeen: Date;
  older: boolean;
};

/** The agent names that wrote through each connection, last seen first. */
export async function agentsByConnection(
  tx: Executor,
  connectionIds: string[],
): Promise<Map<string, SeenAgent[]>> {
  if (connectionIds.length === 0) return new Map();
  const [activityRows, commentRows] = await Promise.all([
    tx
      .select({
        connectionId: activity.actorConnectionId,
        name: activity.actorName,
        first: min(activity.createdAt),
        last: max(activity.createdAt),
      })
      .from(activity)
      .where(
        and(
          eq(activity.actorKind, "agent"),
          inArray(activity.actorConnectionId, connectionIds),
        ),
      )
      .groupBy(activity.actorConnectionId, activity.actorName),
    tx
      .select({
        connectionId: comments.authorConnectionId,
        name: comments.authorName,
        first: min(comments.createdAt),
        last: max(comments.createdAt),
      })
      .from(comments)
      .where(
        and(
          eq(comments.authorKind, "agent"),
          inArray(comments.authorConnectionId, connectionIds),
          isNull(comments.deletedAt),
        ),
      )
      .groupBy(comments.authorConnectionId, comments.authorName),
  ]);

  const cutoff = Date.now() - OLDER_AFTER_MS;
  const seen = new Map<string, Map<string, SeenAgent>>();
  for (const { connectionId, name, first, last } of [
    ...activityRows,
    ...commentRows,
  ]) {
    if (!connectionId || !first || !last) continue;
    const agents = seen.get(connectionId) ?? new Map<string, SeenAgent>();
    seen.set(connectionId, agents);
    const known = agents.get(name);
    const firstSeen =
      known && known.firstSeen < first ? known.firstSeen : first;
    const lastSeen = known && known.lastSeen > last ? known.lastSeen : last;
    agents.set(name, {
      name,
      firstSeen,
      lastSeen,
      older: lastSeen.getTime() < cutoff,
    });
  }
  return new Map(
    [...seen].map(([id, agents]) => [
      id,
      [...agents.values()].sort(
        (a, b) => b.lastSeen.getTime() - a.lastSeen.getTime(),
      ),
    ]),
  );
}

export async function getConnection(
  tx: Executor,
  id: string,
): Promise<{ id: string; name: string; revoked: boolean } | null> {
  const [row] = await tx
    .select({
      id: agentConnections.id,
      name: agentConnections.name,
      revokedAt: agentConnections.revokedAt,
    })
    .from(agentConnections)
    .where(eq(agentConnections.id, id));
  return row
    ? { id: row.id, name: row.name, revoked: row.revokedAt !== null }
    : null;
}

export type AgentHistoryEntry = {
  id: string;
  at: Date;
  item: { key: string; title: string };
} & (
  | { type: "activity"; kind: string; data: Record<string, unknown> }
  | { type: "comment"; kind: CommentKind; body: string }
);

function itemRef(item: { projectKey: string; number: number; title: string }) {
  return { key: formatKey(item.projectKey, item.number), title: item.title };
}

/**
 * Everything one agent did through one connection, across tickets, newest
 * first. Ids are UUIDv7, so they sort by time; unlike timestamps they also
 * tell apart rows written in one transaction, so paging never skips one.
 */
export async function agentHistory(
  tx: Executor,
  options: {
    connectionId: string;
    agent: string;
    /** `nextBefore` from the previous page. */
    before?: string;
    limit?: number;
  },
): Promise<{ entries: AgentHistoryEntry[]; nextBefore: string | null }> {
  const { connectionId, agent, before } = options;
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const item = {
    number: items.number,
    title: items.title,
    projectKey: projects.key,
  };
  const [activityRows, commentRows] = await Promise.all([
    tx
      .select({
        id: activity.id,
        at: activity.createdAt,
        kind: activity.kind,
        data: activity.data,
        item,
      })
      .from(activity)
      .innerJoin(items, eq(items.id, activity.itemId))
      .innerJoin(projects, eq(projects.id, items.projectId))
      .where(
        and(
          eq(activity.actorKind, "agent"),
          eq(activity.actorConnectionId, connectionId),
          eq(activity.actorName, agent),
          before ? lt(activity.id, before) : undefined,
        ),
      )
      .orderBy(desc(activity.id))
      .limit(limit + 1),
    tx
      .select({
        id: comments.id,
        at: comments.createdAt,
        kind: comments.kind,
        body: comments.body,
        item,
      })
      .from(comments)
      .innerJoin(items, eq(items.id, comments.itemId))
      .innerJoin(projects, eq(projects.id, items.projectId))
      .where(
        and(
          eq(comments.authorKind, "agent"),
          eq(comments.authorConnectionId, connectionId),
          eq(comments.authorName, agent),
          isNull(comments.deletedAt),
          before ? lt(comments.id, before) : undefined,
        ),
      )
      .orderBy(desc(comments.id))
      .limit(limit + 1),
  ]);
  const entries: AgentHistoryEntry[] = [
    ...activityRows.map((row) => ({
      type: "activity" as const,
      id: row.id,
      at: row.at,
      kind: row.kind,
      data: row.data,
      item: itemRef(row.item),
    })),
    ...commentRows.map((row) => ({
      type: "comment" as const,
      id: row.id,
      at: row.at,
      kind: row.kind,
      body: row.body,
      item: itemRef(row.item),
    })),
  ].sort((a, b) => (a.id < b.id ? 1 : -1));
  const page = entries.slice(0, limit);
  return {
    entries: page,
    nextBefore: entries.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}
