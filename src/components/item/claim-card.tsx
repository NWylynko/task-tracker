"use client";

import { BotIcon } from "lucide-react";
import { releaseItemAction } from "@/app/(app)/actions";
import { RelativeTime } from "@/components/item-meta";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAction } from "@/lib/use-action";

export function ClaimCard({
  itemKey,
  status,
  claim,
  owner,
}: {
  itemKey: string;
  status: string;
  claim: {
    agent: string;
    at: Date;
    connectionName: string | null;
    lastActiveAt: Date;
    stale: boolean;
    sessionUrl: string | null;
  } | null;
  /** The owner's name when the ticket is theirs to do by hand. */
  owner: string | null;
}) {
  const { pending, run } = useAction();
  if (!claim && owner !== null) {
    return (
      <p className="text-sm text-muted-foreground">
        {owner}&apos;s to do by hand, so agents leave it alone.
      </p>
    );
  }
  if (!claim) {
    return status === "in_progress" ? (
      <p className="text-sm text-amber-700 dark:text-amber-400">
        In progress, but nobody has claimed it. An agent claims it when it picks
        the work up.
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">
        Unclaimed. An agent claims it when it starts work.
      </p>
    );
  }
  return (
    <div className="flex items-start gap-2 text-sm">
      <BotIcon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          claim.stale ? "text-muted-foreground" : "text-emerald-500",
        )}
      />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="font-medium" data-testid="claimed-by">
          {claim.sessionUrl === null ? (
            claim.agent
          ) : (
            <a
              href={claim.sessionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
              title="Open its Claude session"
            >
              {claim.agent}
            </a>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {claim.connectionName ? `via ${claim.connectionName} · ` : ""}claimed{" "}
          <RelativeTime date={claim.at} />
        </p>
        <p
          className={cn(
            "text-xs",
            claim.stale
              ? "text-amber-700 dark:text-amber-400"
              : "text-muted-foreground",
          )}
        >
          {claim.stale ? "Stale: no activity since " : "Last active "}
          <RelativeTime date={claim.lastActiveAt} />
        </p>
      </div>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm" disabled={pending}>
            Release
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader className="wrap-anywhere">
            <AlertDialogTitle>
              Release {claim.agent}&apos;s claim?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The ticket stays in its stage, and any agent can claim it next. If{" "}
              {claim.agent} is still running it will be refused on its next
              change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep claim</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void run(() => releaseItemAction({ key: itemKey }), {
                  success: `Released ${claim.agent}'s claim`,
                })
              }
            >
              Release
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
