"use client";

import { LoaderCircleIcon, PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { startAgentAction } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/use-action";
import type { AgentStartView } from "@/server/agent-starts/view";

/** How often an open ticket has the server ask how its start is going. */
const CHECK_MS = 10_000;

/**
 * The starter can't tell anyone about news, so it has to be asked. What it says
 * is saved, and reaches every open page as a live update.
 */
function useStartChecks(itemKey: string, active: boolean) {
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (!document.hidden) {
        await fetch("/api/agent-starts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: itemKey }),
        }).catch((error: unknown) => {
          console.warn("Couldn't ask how the start is going", error);
        });
      }
      if (!stopped) timer = setTimeout(() => void check(), CHECK_MS);
    }
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [itemKey, active]);
}

/** The Start button of a ticket, or how its start is going (TT-86). */
export function AgentStart({
  itemKey,
  start: { canStart, state, error },
  mayCheck,
}: {
  itemKey: string;
  start: AgentStartView;
  /** Only the owner's page asks: the answer is saved, and a reader can't. */
  mayCheck: boolean;
}) {
  const { pending, run } = useAction();
  // What the starter said to this click. It can hold a sign-in code, so it is
  // kept nowhere but here, and a reload forgets it.
  const [notice, setNotice] = useState<string | null>(null);
  useStartChecks(itemKey, mayCheck && state !== null && state !== "failed");

  const onItsWay = pending || !["failed", "unanswered", null].includes(state);
  if (onItsWay) {
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm font-medium"
        data-testid="agent-start"
      >
        <LoaderCircleIcon
          className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin"
          aria-hidden
        />
        {state === "queued" && !pending ? "Waiting for a slot" : "Starting"}
      </p>
    );
  }
  if (!canStart) return null;

  const problem =
    state === "unanswered"
      ? "The starter didn't answer in time, so an agent may be starting or not. You can click Start again: it never makes a second one."
      : state === "failed"
        ? (notice ?? error)
        : null;
  return (
    <div className="flex flex-col items-start gap-2" data-testid="agent-start">
      {problem ? (
        <p
          role="alert"
          className="text-sm wrap-anywhere whitespace-pre-wrap text-destructive"
        >
          {problem}
        </p>
      ) : null}
      <Button
        onClick={() => {
          setNotice(null);
          void run(() => startAgentAction({ key: itemKey })).then((answer) => {
            setNotice(answer?.notice ?? null);
          });
        }}
      >
        <PlayIcon /> Start
      </Button>
    </div>
  );
}
