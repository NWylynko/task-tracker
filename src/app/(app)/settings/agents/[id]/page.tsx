import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { describeActivity } from "@/components/item/activity-line";
import { RelativeTime } from "@/components/item-meta";
import { Markdown } from "@/components/markdown";
import { Skeleton } from "@/components/ui/skeleton";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import {
  agentHistory,
  getConnection,
  type AgentHistoryEntry,
} from "@/server/domain/agent-history";

export const metadata: Metadata = { title: "Agent history" };

const uuid = z.uuid();

/** /settings/agents/<connection id>?agent=<name>: what that agent did. */
export default function AgentHistoryPage({
  params,
  searchParams,
}: PageProps<"/settings/agents/[id]">) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-6 sm:px-6">
      <Link
        href="/settings#agents"
        className="self-start text-sm text-muted-foreground hover:underline"
      >
        Settings
      </Link>
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <History params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function History({
  params,
  searchParams,
}: Pick<PageProps<"/settings/agents/[id]">, "params" | "searchParams">) {
  await getViewer();
  const { id } = await params;
  const { agent, before } = await searchParams;
  if (!uuid.safeParse(id).success || typeof agent !== "string") notFound();
  const connection = await getConnection(db(), id);
  if (!connection) notFound();
  const cursor = uuid.safeParse(before);
  const { entries, nextBefore } = await agentHistory(db(), {
    connectionId: id,
    agent,
    ...(cursor.success ? { before: cursor.data } : {}),
  });
  return (
    <>
      <div className="wrap-anywhere">
        <h1 className="text-lg font-semibold">{agent}</h1>
        <p className="text-sm text-muted-foreground">
          Everything it did via {connection.name}
          {connection.revoked ? " (revoked)" : ""}, newest first.
        </p>
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing here.</p>
      ) : (
        <ol className="divide-y rounded-lg border" aria-label="Agent history">
          {entries.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
        </ol>
      )}
      {nextBefore ? (
        <Link
          href={{
            pathname: `/settings/agents/${id}`,
            query: { agent, before: nextBefore },
          }}
          className="self-start text-sm text-muted-foreground hover:underline"
        >
          Older
        </Link>
      ) : null}
    </>
  );
}

function Entry({ entry }: { entry: AgentHistoryEntry }) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-sm">
      <div className="flex items-baseline gap-2">
        <Link
          href={`/${entry.item.key}`}
          className="flex min-w-0 flex-1 items-baseline gap-2 hover:underline"
        >
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {entry.item.key}
          </span>
          <span className="truncate font-medium">{entry.item.title}</span>
        </Link>
        <RelativeTime
          date={entry.at}
          className="shrink-0 text-xs text-muted-foreground"
        />
      </div>
      {entry.type === "activity" ? (
        <p className="wrap-anywhere text-muted-foreground">
          {describeActivity(entry.kind, entry.data)}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {entry.kind === "progress" ? "posted progress" : "commented"}
          </p>
          <Markdown source={entry.body} />
        </>
      )}
    </li>
  );
}
