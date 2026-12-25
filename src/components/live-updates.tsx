"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { liveRefreshDelay } from "@/lib/local-actions";
import { affectsPage } from "@/lib/live-relevance";
import { NAVIGATION_STARTED } from "@/lib/navigation-started";
import { cn } from "@/lib/utils";
import type { TrackerEvent } from "@/server/domain/events";

type State = "connecting" | "live" | "offline";

/** At most one refresh per this many milliseconds. */
const THROTTLE_MS = 1000;
/** Wait this long after an event for the rest of a burst. */
const SETTLE_MS = 300;

/**
 * Subscribes to /api/events and refreshes the current page when a change
 * affects it, so pages follow along as agents work. Refreshes keep client
 * state (open editors, typed text), wait for this tab's own actions to settle,
 * and hidden tabs catch up when shown again.
 *
 * `marker` is how far the database was before the page was read
 * (src/server/realtime/change-marker.ts). The stream says how far it is when
 * it opens: if that differs, the page may have missed a change.
 */
export function LiveUpdates({ marker }: { marker: string }) {
  const router = useRouter();
  const shown = useRef(marker);
  useEffect(() => {
    shown.current = marker;
  }, [marker]);
  const [state, setState] = useState<State>("connecting");

  useEffect(() => {
    const source = new EventSource("/api/events");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let missed = false;
    // The page a link is opening, or opened last. It can be read before a
    // change and still arrive after it, while the address is the old page's.
    let opening = "";

    function schedule(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(run, delay);
    }

    function run() {
      timer = undefined;
      if (document.hidden) {
        missed = true;
        return;
      }
      const wait = Math.max(
        liveRefreshDelay(),
        last + THROTTLE_MS - Date.now(),
      );
      if (wait > 0) {
        schedule(wait);
        return;
      }
      last = Date.now();
      router.refresh();
    }

    function refresh() {
      // Coalesce bursts (an agent's triage is several changes in a row).
      if (timer === undefined) schedule(SETTLE_MS);
    }

    source.addEventListener("ready", (message: MessageEvent<string>) => {
      setState("live");
      const ready = JSON.parse(message.data) as { marker?: string };
      // A server of an older version sends no marker, so it counts as changed.
      if (ready.marker !== shown.current) refresh();
    });
    source.addEventListener("change", (message: MessageEvent<string>) => {
      let event: TrackerEvent;
      try {
        event = JSON.parse(message.data) as TrackerEvent;
      } catch {
        return;
      }
      if (
        affectsPage(event, window.location.pathname) ||
        affectsPage(event, opening)
      )
        refresh();
    });
    source.addEventListener("error", () => {
      // CLOSED means the browser gave up (e.g. the Access session expired).
      setState(
        source.readyState === EventSource.CLOSED ? "offline" : "connecting",
      );
    });

    function onVisibility() {
      if (!document.hidden && missed) {
        missed = false;
        refresh();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);

    function onNavigation(event: Event) {
      const url = (event as CustomEvent<string>).detail;
      opening = new URL(url, window.location.href).pathname;
    }
    window.addEventListener(NAVIGATION_STARTED, onNavigation);

    return () => {
      source.close();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(NAVIGATION_STARTED, onNavigation);
    };
  }, [router]);

  const label =
    state === "live"
      ? "Live: updates appear as they happen"
      : state === "connecting"
        ? "Connecting for live updates…"
        : "Live updates stopped. Reload the page to reconnect.";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="live-status"
          data-state={state}
          aria-label={label}
          className="flex size-8 items-center justify-center rounded-md hover:bg-muted"
          onClick={() => {
            if (state === "offline") window.location.reload();
          }}
        >
          <span
            className={cn(
              "size-2 rounded-full",
              state === "live" && "bg-emerald-500",
              state === "connecting" && "animate-pulse bg-amber-500",
              state === "offline" && "bg-red-500",
            )}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
