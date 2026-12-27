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
import { formatDay } from "@/lib/display";
import { Skeleton } from "@/components/ui/skeleton";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { manualItems, type ManualItem } from "@/server/domain/queries";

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
  const ready = items.filter((item) => item.ready);
  const later = items.filter((item) => !item.ready);
  return (
    <>
      {ready.length > 0 ? (
        <ManualRows label="Manual tasks" items={ready} />
      ) : (
        <p className="border-t px-3 py-3 text-sm text-muted-foreground sm:px-4">
          Nothing for you to do right now.
        </p>
      )}
      {later.length > 0 ? (
        <section className="mt-6">
          <div className="px-3 pb-2 sm:px-4">
            <h2 className="font-semibold">Later</h2>
            <p className="text-sm text-muted-foreground">
              These move up by themselves once nothing holds them back.
            </p>
          </div>
          <ManualRows label="Later" items={later} />
        </section>
      ) : null}
    </>
  );
}

function ManualRows({ label, items }: { label: string; items: ManualItem[] }) {
  return (
    <ul className="border-y" aria-label={label}>
      {items.map((item) => (
        <ItemRow
          key={item.id}
          item={item}
          showStatus
          project={{ key: item.projectKey, name: item.projectName }}
          note={
            <>
              <Reasons item={item} />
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

/** Why a ticket is later (TT-93). */
function Reasons({ item }: { item: ManualItem }) {
  return (
    <>
      {item.dayToCome === null ? null : (
        <span className="text-xs whitespace-nowrap">
          From {formatDay(item.dayToCome)}
        </span>
      )}
      {item.waitingFor === null ? null : (
        <span
          className="min-w-0 text-xs wrap-anywhere sm:truncate"
          title={item.waitingFor}
        >
          Waits for {item.waitingFor}
        </span>
      )}
      <Sources label="After" sources={item.blockedBy} />
    </>
  );
}

/** Other tickets that a manual task has to do with. */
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
