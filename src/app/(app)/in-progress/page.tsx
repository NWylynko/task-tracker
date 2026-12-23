import { ActivityIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { ItemRow } from "@/components/board/item-row";
import { ItemList } from "@/components/item-list";
import { StatusIcon } from "@/components/item-meta";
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
import { inProgressItems } from "@/server/domain/queries";

export const metadata: Metadata = { title: "In progress" };

export default function InProgressPage() {
  return (
    <div className="flex flex-col">
      <div className="px-3 pt-4 pb-3 sm:px-4">
        <h1 className="text-lg font-semibold">In progress</h1>
        <p className="text-sm text-muted-foreground">
          Everything being worked on, in a PR or waiting for review, across all
          projects.
        </p>
      </div>
      <Suspense
        fallback={
          <div className="flex flex-col gap-3 px-4">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        }
      >
        <InProgressGroups />
      </Suspense>
    </div>
  );
}

async function InProgressGroups() {
  await getViewer();
  const { groups } = await inProgressItems(db());
  if (groups.every((group) => group.items.length === 0)) {
    return (
      <div className="px-3 sm:px-4">
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ActivityIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing in progress</EmptyTitle>
            <EmptyDescription>
              Tickets show up here while they are in progress, in a PR or in
              review, in any project.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  return groups.map((group) => (
    <section
      key={group.status}
      aria-label={group.label}
      data-status={group.status}
    >
      <h2 className="sticky top-12 z-10 flex items-center gap-2 border-b bg-muted/70 px-3 py-1.5 text-sm font-medium backdrop-blur sm:px-4">
        <StatusIcon status={group.status} />
        {group.label}
        <span className="text-muted-foreground tabular-nums">
          {group.items.length}
        </span>
      </h2>
      {group.items.length === 0 ? (
        <p className="border-b px-4 py-3 text-xs text-muted-foreground">
          Nothing here.
        </p>
      ) : (
        <ItemList>
          {group.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              project={{ key: item.projectKey, name: item.projectName }}
            />
          ))}
        </ItemList>
      )}
    </section>
  ));
}
