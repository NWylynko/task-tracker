"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  parseTrails,
  readTrails,
  trailNeighbours,
  type Neighbours,
} from "@/lib/item-trail";

/** Where left and right already mean something: moving a caret, seeking. */
const USES_ARROWS =
  "input, textarea, select, video, audio, pre, [contenteditable]";
const OPEN_LAYER =
  "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

const subscribe = () => () => undefined;

/**
 * Previous and next ticket, by button or the left and right arrow keys
 * (TT-26): in the list this one was opened from, else in the project's order
 * (`fallback`). Steps replace the history entry, so Back returns to the list
 * however many tickets were stepped through.
 */
export function ItemStepper({
  itemKey,
  fallback,
}: {
  itemKey: string;
  fallback: Neighbours;
}) {
  const router = useRouter();
  const stored = useSyncExternalStore(subscribe, readTrails, () => "");
  const { previous, next } =
    trailNeighbours(parseTrails(stored), itemKey) ?? fallback;

  // Where the last key press went, so quick presses keep walking the list
  // while the page is still loading.
  const position = useRef(itemKey);
  useEffect(() => {
    position.current = itemKey;
  }, [itemKey]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        (event.target instanceof Element &&
          event.target.closest(USES_ARROWS) !== null) ||
        document.querySelector(OPEN_LAYER) !== null
      ) {
        return;
      }
      const from = position.current;
      const neighbours =
        trailNeighbours(parseTrails(readTrails()), from) ??
        (from === itemKey ? fallback : null);
      const to =
        event.key === "ArrowLeft" ? neighbours?.previous : neighbours?.next;
      if (!to) return;
      event.preventDefault();
      position.current = to;
      router.replace(`/${to}`);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [router, itemKey, fallback]);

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
