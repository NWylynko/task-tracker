"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { neighboursOf } from "@/lib/item-trail";

const ITEM_PATH = /^\/([A-Z][A-Z0-9]{1,9}-\d{1,9})$/;
/** Where left and right already mean something: moving a caret, seeking. */
const USES_ARROWS =
  "input, textarea, select, video, audio, pre, [contenteditable]";
const OPEN_LAYER =
  "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

/**
 * Left and right arrow keys on a ticket open the previous and next one
 * (TT-26). Lives in the app's layout rather than on the ticket's page, so
 * quick presses still count while the next page shows its skeleton.
 */
export function ItemArrowKeys() {
  const router = useRouter();
  const pathname = usePathname();
  /** A walk under way: the tickets passed, and the one being opened. */
  const walk = useRef<{ passed: string[]; to: string } | null>(null);

  useEffect(() => {
    const here = ITEM_PATH.exec(pathname)?.[1];
    const passing =
      here !== undefined &&
      here !== walk.current?.to &&
      walk.current?.passed.includes(here);
    // Arrived, or went somewhere else.
    if (!passing) walk.current = null;
  }, [pathname]);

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
      const here = ITEM_PATH.exec(location.pathname)?.[1];
      const from = walk.current?.to ?? here;
      if (!from) return;
      const neighbours = neighboursOf(from);
      const to =
        event.key === "ArrowLeft" ? neighbours?.previous : neighbours?.next;
      if (!to) return;
      event.preventDefault();
      // Turning back before leaving is no walk at all.
      walk.current =
        to === here
          ? null
          : { passed: [...(walk.current?.passed ?? []), from], to };
      router.replace(`/${to}`);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [router]);

  return null;
}
