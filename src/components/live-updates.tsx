"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { liveRefreshDelay } from "@/lib/local-actions";
import { affectsPage } from "@/lib/live-relevance";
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
 */
export function LiveUpdates() {
  const router = useRouter();
  const [state, setState] = useState<State>("connecting");

  useEffect(() => {
    const source = new EventSource("/api/events");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let missed = false;
    let dropped = false;
    // The page the pending refresh is for.
    let target = "";

    function schedule(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(run, delay);
    }

    function run() {
      timer = undefined;
      // Navigated since: the new page loaded fresh data already.
      if (window.location.pathname !== target) return;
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
      target = window.location.pathname;
      // Coalesce bursts (an agent's triage is several changes in a row).
      if (timer === undefined) schedule(SETTLE_MS);
    }

    source.addEventListener("ready", () => {
      setState("live");
      // Anything could have changed while the stream was down.
      if (dropped) refresh();
      dropped = false;
    });
    source.addEventListener("change", (message: MessageEvent<string>) => {
      let event: TrackerEvent;
      try {
        event = JSON.parse(message.data) as TrackerEvent;
      } catch {
        return;
      }
      if (affectsPage(event, window.location.pathname)) refresh();
    });
    source.addEventListener("error", () => {
      dropped = true;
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

    return () => {
      source.close();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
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
