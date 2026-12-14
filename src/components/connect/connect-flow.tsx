"use client";

import {
  CheckCircle2Icon,
  CircleAlertIcon,
  LoaderCircleIcon,
  XCircleIcon,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type Approval = {
  id: string;
  userCode: string;
  clientName: string;
  redirectHost: string;
  expiresAt: string;
};

type State =
  | { step: "starting" }
  | { step: "waiting"; approval: Approval }
  | { step: "approved"; approval: Approval }
  | { step: "ended"; title: string; message: string };

const ENDED = {
  denied: {
    title: "Connection denied",
    message: "The owner denied this connection. You can close this page.",
  },
  expired: {
    title: "Code expired",
    message:
      "The code was not approved within 10 minutes. Connect again from your agent for a new one.",
  },
  used: {
    title: "Already used",
    message:
      "This connection request was already completed. Connect again from your agent if you need to.",
  },
} as const;

type WaitResponse =
  | { status: "pending" }
  | { status: keyof typeof ENDED }
  | { status: "approved"; redirect: string }
  | { error: string; message: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ConnectFlow() {
  const search = useSearchParams();
  const query = search.toString();
  const [state, setState] = useState<State>({ step: "starting" });
  const started = useRef<string | null>(null);

  useEffect(() => {
    // One approval per sign-in request, even if effects run twice.
    if (started.current === query) return;
    started.current = query;
    const stop = new AbortController();

    void (async () => {
      let approval: Approval;
      try {
        const response = await fetch("/connect/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query }),
          signal: stop.signal,
        });
        const body = (await response.json()) as
          Approval | { error: string; message: string };
        if ("error" in body) {
          setState({
            step: "ended",
            title: "Can't connect",
            message: body.message,
          });
          return;
        }
        approval = body;
      } catch {
        if (!stop.signal.aborted) {
          setState({
            step: "ended",
            title: "Can't connect",
            message: "Couldn't reach the tracker. Reload to try again.",
          });
        }
        return;
      }
      setState({ step: "waiting", approval });

      while (!stop.signal.aborted) {
        let result: WaitResponse;
        try {
          const response = await fetch(
            `/connect/wait?approval=${encodeURIComponent(approval.id)}`,
            { signal: stop.signal, cache: "no-store" },
          );
          result = (await response.json()) as WaitResponse;
        } catch {
          await sleep(2000);
          continue;
        }
        if ("error" in result) {
          setState({
            step: "ended",
            title: "Can't connect",
            message: result.message,
          });
          return;
        }
        if (result.status === "pending") continue;
        if (result.status === "approved") {
          setState({ step: "approved", approval });
          window.location.assign(result.redirect);
          return;
        }
        setState({ step: "ended", ...ENDED[result.status] });
        return;
      }
    })();

    return () => {
      stop.abort();
      started.current = null;
    };
  }, [query]);

  if (state.step === "starting") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>Connect an agent</h1>
          </CardTitle>
          <CardDescription className="flex items-center gap-2">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
            Preparing a code…
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (state.step === "ended") {
    return (
      <Card role="alert">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {state.title === ENDED.denied.title ? (
              <XCircleIcon className="size-5 text-destructive" aria-hidden />
            ) : (
              <CircleAlertIcon className="size-5 text-amber-500" aria-hidden />
            )}
            <h1>{state.title}</h1>
          </CardTitle>
          <CardDescription>{state.message}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const { approval } = state;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>Connect {approval.clientName}</h1>
        </CardTitle>
        <CardDescription>
          To let this agent use the tracker, open{" "}
          <Link
            className="underline underline-offset-2"
            href="/settings#agents"
          >
            Settings → Agents
          </Link>{" "}
          in the tracker and enter this code:
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p
          className="rounded-lg border bg-muted py-4 text-center font-mono text-4xl font-semibold tracking-widest"
          data-testid="connect-code"
          aria-label={`Code ${approval.userCode.split("").join(" ")}`}
        >
          {approval.userCode}
        </p>
        <p className="text-sm text-muted-foreground">
          After approval this page returns to{" "}
          <span className="font-medium text-foreground">
            {approval.redirectHost}
          </span>
          . The code expires in 10 minutes. If you didn&apos;t start this
          connection, don&apos;t approve it.
        </p>
        <p
          className="flex items-center gap-2 text-sm"
          role="status"
          aria-live="polite"
        >
          {state.step === "approved" ? (
            <>
              <CheckCircle2Icon
                className="size-4 text-emerald-500"
                aria-hidden
              />
              Approved. Returning to {approval.redirectHost}…
            </>
          ) : (
            <>
              <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
              Waiting for approval…
            </>
          )}
        </p>
      </CardContent>
    </Card>
  );
}
