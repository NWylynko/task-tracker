"use client";

import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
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
  children,
}: {
  status: ItemStatus;
  meaning: string;
  count: number;
  hidden: number;
  showAllHref: string;
  children: ReactNode;
}) {
  // Open while it has items, unless the user has toggled it.
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? count > 0;
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section aria-label={STATUS_META[status].label} data-status={status}>
        <div className="sticky top-12 z-10 flex items-center gap-2 border-b bg-muted/70 px-3 py-1.5 backdrop-blur sm:px-4">
          <CollapsibleTrigger className="flex items-center gap-2 text-sm font-medium">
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
              <span className="hidden cursor-help truncate text-xs text-muted-foreground sm:inline">
                · {meaning}
              </span>
            </TooltipTrigger>
            <TooltipContent>{meaning}</TooltipContent>
          </Tooltip>
          {hidden > 0 ? (
            <Link
              href={showAllHref}
              className="ml-auto text-xs text-muted-foreground underline-offset-2 hover:underline"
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
            <ul>{children}</ul>
          )}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
