import { PauseCircleIcon, XCircleIcon } from "lucide-react";
import Link from "next/link";
import { ItemList } from "@/components/item-list";
import { RelativeTime, StatusIcon, TypeIcon } from "@/components/item-meta";
import { LiftHoldButton } from "@/components/item/hold-controls";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import type { HoldKind } from "@/lib/enums";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { heldItems } from "@/server/domain/queries";

export async function HeldList({
  kind,
  project,
}: {
  kind: HoldKind;
  project: string | undefined;
}) {
  await getViewer();
  const items = await heldItems(db(), kind, project ? { project } : {});
  if (items.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            {kind === "parked" ? <PauseCircleIcon /> : <XCircleIcon />}
          </EmptyMedia>
          <EmptyTitle>Nothing {kind}</EmptyTitle>
          <EmptyDescription>
            {kind === "parked"
              ? "Parked tickets are set aside with a reason. They keep their stage and come back when you unpark them."
              : "Canceled tickets won't be done. They keep their stage and history."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ItemList className="rounded-lg border">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2.5 last:border-b-0 sm:px-4"
        >
          <StatusIcon status={item.status} />
          <TypeIcon type={item.type} className="hidden sm:block" />
          <Link
            href={`/${item.key}`}
            className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
          >
            <span className="font-mono text-xs text-muted-foreground">
              {item.key}
            </span>
            <span className="truncate text-sm font-medium">{item.title}</span>
          </Link>
          <div className="flex w-full items-center gap-3 sm:w-auto">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground sm:max-w-72">
              {item.hold?.reason}
              {item.hold?.at ? (
                <>
                  {" "}
                  · <RelativeTime date={item.hold.at} />
                </>
              ) : null}
            </span>
            <LiftHoldButton itemKey={item.key} kind={kind} />
          </div>
        </li>
      ))}
    </ItemList>
  );
}
