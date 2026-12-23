import { HandIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ItemRow } from "@/components/board/item-row";
import { DoneButton } from "@/components/manual/done-button";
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
import { manualItems } from "@/server/domain/queries";

export const metadata: Metadata = { title: "Manual" };

/** TT-35: everything waiting for the owner to do by hand. */
export default function ManualPage() {
  return (
    <div className="flex flex-col">
      <div className="px-3 pt-4 pb-3 sm:px-4">
        <h1 className="text-lg font-semibold">Manual</h1>
        <p className="text-sm text-muted-foreground">
          Steps only you can do, across all projects. The ones holding up other
          work come first.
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
        <ManualList />
      </Suspense>
    </div>
  );
}

async function ManualList() {
  await getViewer();
  const items = await manualItems(db());
  if (items.length === 0) {
    return (
      <div className="px-3 sm:px-4">
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HandIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing for you to do</EmptyTitle>
            <EmptyDescription>
              When an agent needs something only you can do, like a secret or an
              account setting, it files a ticket that shows up here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  return (
    <ul className="border-t" aria-label="Manual tasks">
      {items.map((item) => (
        <ItemRow
          key={item.id}
          item={item}
          showStatus
          project={{ key: item.projectKey, name: item.projectName }}
          note={
            <>
              <Sources label="Blocks" sources={item.blocks} strong />
              <Sources label="For" sources={item.related} />
            </>
          }
          menu={<DoneButton itemKey={item.key} />}
        />
      ))}
    </ul>
  );
}

/** The tickets a manual task was filed for. */
function Sources({
  label,
  sources,
  strong = false,
}: {
  label: string;
  sources: { key: string; title: string }[];
  strong?: boolean;
}) {
  if (sources.length === 0) return null;
  return (
    <span
      className={
        strong
          ? "text-xs text-amber-700 dark:text-amber-300"
          : "text-xs text-muted-foreground"
      }
    >
      {label}{" "}
      {sources.map(({ key, title }, index) => (
        <span key={key}>
          {index > 0 ? ", " : ""}
          <Link
            href={`/${key}`}
            title={title}
            className="font-mono underline underline-offset-2"
          >
            {key}
          </Link>
        </span>
      ))}
    </span>
  );
}
