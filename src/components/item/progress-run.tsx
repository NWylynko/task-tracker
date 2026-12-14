"use client";

import { ActivityIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/** A run of consecutive progress updates, collapsed to one line. */
export function ProgressRun({
  summary,
  children,
}: {
  summary: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md py-1 text-left text-xs text-muted-foreground hover:text-foreground">
        <ActivityIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="mt-1 mb-2 ml-1.5 flex flex-col gap-2 border-l pl-4">
          {children}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
