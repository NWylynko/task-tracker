"use client";

import { useDroppable } from "@dnd-kit/core";
import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ItemList } from "@/components/item-list";
import { StatusIcon } from "@/components/item-meta";
import { STATUS_META } from "@/lib/display";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ItemStatus } from "@/lib/enums";
import { cn } from "@/lib/utils";

export function StageGroup({
  status,
  meaning,
  count,
  hidden,
  showAllHref,
  drop,
  children,
}: {
  status: ItemStatus;
  meaning: string;
  count: number;
  hidden: number;
  showAllHref: string;
  /**
   * While a ticket is being dragged: whether it may be dropped here (the
   * ticket's own stage is "source"). Null when nothing is being dragged.
   */
  drop: "source" | "allowed" | "refused" | null;
  children: ReactNode;
}) {
  // Open while it has items, unless the user has toggled it.
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? count > 0;
  // The whole section is the drop target, so a collapsed group still takes a
  // drop on its header.
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section
        ref={setNodeRef}
        aria-label={STATUS_META[status].label}
        data-status={status}
        data-drop={drop ?? undefined}
        data-over={isOver && drop !== null ? "" : undefined}
        className={cn(
          "transition-opacity",
          drop === "refused" && "cursor-not-allowed opacity-50",
          drop === "allowed" &&
            isOver &&
            "bg-primary/5 ring-2 ring-primary/60 ring-inset",
        )}
      >
        <div className="sticky top-12 z-10 flex min-w-0 items-center gap-2 border-b bg-muted/70 px-3 py-1.5 backdrop-blur sm:px-4">
          <CollapsibleTrigger className="flex shrink-0 items-center gap-2 text-sm font-medium">
            <ChevronRightIcon
              className={cn(
                "size-4 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
            <StatusIcon status={status} />
            {STATUS_META[status].label}
            <span className="text-muted-foreground tabular-nums">{count}</span>
          </CollapsibleTrigger>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="hidden min-w-0 cursor-help truncate text-xs text-muted-foreground sm:inline">
                · {meaning}
              </span>
            </TooltipTrigger>
            <TooltipContent>{meaning}</TooltipContent>
          </Tooltip>
          {hidden > 0 ? (
            <Link
              href={showAllHref}
              className="ml-auto shrink-0 text-xs text-muted-foreground underline-offset-2 hover:underline"
            >
              +{hidden} older
            </Link>
          ) : null}
        </div>
        <CollapsibleContent>
          {count === 0 ? (
            <p className="border-b px-4 py-3 text-xs text-muted-foreground">
              Nothing here.
            </p>
          ) : (
            <ItemList>{children}</ItemList>
          )}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
