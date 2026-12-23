import { InboxIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ItemRow } from "@/components/board/item-row";
import { ItemList } from "@/components/item-list";
import { OpenQuestion } from "@/components/item/questions";
import { Markdown } from "@/components/markdown";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { inbox, type InboxItem } from "@/server/domain/queries";

export const metadata: Metadata = { title: "Inbox" };

/** TT-9: everything waiting for the owner's answer or review. */
export default function InboxPage() {
  return (
    <div className="flex flex-col">
      <div className="px-3 pt-4 pb-3 sm:px-4">
        <h1 className="text-lg font-semibold">Inbox</h1>
        <p className="text-sm text-muted-foreground">
          Questions waiting for your answer and tickets waiting for your review,
          across all projects. Newest first.
        </p>
      </div>
      <Suspense
        fallback={
          <div className="flex flex-col gap-3 px-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        }
      >
        <InboxProjects />
      </Suspense>
    </div>
  );
}

async function InboxProjects() {
  await getViewer();
  const groups = await inbox(db());
  if (groups.length === 0) {
    return (
      <div className="px-3 sm:px-4">
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing is waiting on you</EmptyTitle>
            <EmptyDescription>
              When an agent asks you a question or moves a ticket to In Review,
              it shows up here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  return groups.map((group) => (
    <section key={group.key} aria-label={group.name}>
      <h2 className="sticky top-12 z-10 flex min-w-0 items-center gap-2 border-b bg-muted/70 px-3 py-1.5 text-sm font-medium backdrop-blur sm:px-4">
        <Link
          href={`/projects/${group.key}`}
          className="truncate underline-offset-2 hover:underline"
        >
          {group.name}
        </Link>
        <span className="text-muted-foreground tabular-nums">
          {group.items.length}
        </span>
      </h2>
      <ItemList>
        {group.items.map((item) => (
          <InboxEntry key={item.id} item={item} />
        ))}
      </ItemList>
    </section>
  ));
}

/** The ticket's row, then its open questions with their answer boxes. */
function InboxEntry({ item }: { item: InboxItem }) {
  return (
    <>
      <ItemRow
        item={item}
        showStatus
        note={
          item.merged ? (
            <Badge
              variant="outline"
              className="h-5 px-1.5 font-normal"
              title="Its PRs are merged: what's left is the deploy"
            >
              merged
            </Badge>
          ) : null
        }
      />
      {item.questions.length > 0 ? (
        <li className="border-b px-3 py-3 sm:px-4">
          <ol
            aria-label={`Open questions on ${item.key}`}
            className="flex max-w-3xl flex-col gap-3"
          >
            {item.questions.map((question) => (
              <OpenQuestion
                key={question.number}
                itemKey={item.key}
                {...question}
                body={<Markdown source={question.body} />}
              />
            ))}
          </ol>
        </li>
      ) : null}
    </>
  );
}
