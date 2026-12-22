"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  parseTrails,
  readTrails,
  rememberProjectOrder,
  trailNeighbours,
  type Neighbours,
} from "@/lib/item-trail";

const subscribe = () => () => undefined;

/**
 * Buttons for the previous and next ticket (TT-26), as the left and right
 * arrow keys do: in the list this one was opened from, else in the project's
 * order (`fallback`). Steps replace the history entry, so Back returns to the
 * list however many tickets were stepped through.
 */
export function ItemStepper({
  itemKey,
  fallback,
}: {
  itemKey: string;
  fallback: Neighbours;
}) {
  const stored = useSyncExternalStore(subscribe, readTrails, () => "");
  const { previous, next } =
    trailNeighbours(parseTrails(stored), itemKey) ?? fallback;

  // For the arrow keys (ItemArrowKeys), when no list holds this ticket.
  useEffect(() => {
    rememberProjectOrder(itemKey, fallback);
  }, [itemKey, fallback]);

  return (
    <nav aria-label="Previous and next ticket" className="flex">
      <Step label="Previous ticket" arrow="←" to={previous}>
        <ChevronLeftIcon className="size-4" />
      </Step>
      <Step label="Next ticket" arrow="→" to={next}>
        <ChevronRightIcon className="size-4" />
      </Step>
    </nav>
  );
}

function Step({
  label,
  arrow,
  to,
  children,
}: {
  label: string;
  arrow: string;
  to: string | null;
  children: React.ReactNode;
}) {
  const props = {
    variant: "ghost",
    size: "icon-sm",
    className: "text-muted-foreground",
  } as const;
  if (to === null) {
    return (
      <Button {...props} disabled aria-label={label}>
        {children}
      </Button>
    );
  }
  return (
    <Button {...props} asChild>
      <Link
        href={`/${to}`}
        replace
        aria-label={`${label}: ${to}`}
        title={`${to} (${arrow})`}
      >
        {children}
      </Link>
    </Button>
  );
}
