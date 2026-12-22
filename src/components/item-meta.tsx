"use client";

import { formatDistanceToNowStrict } from "date-fns";
import {
  CircleHelpIcon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  HandIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  ItemPriority,
  ItemStatus,
  ItemType,
  LabelColor,
  WorkState,
} from "@/lib/enums";
import {
  LABEL_COLOR_CLASSES,
  PRIORITY_META,
  STATUS_META,
  TYPE_META,
} from "@/lib/display";
import { cn } from "@/lib/utils";

const WORK_META: Record<
  WorkState,
  { icon: LucideIcon; className: string; label: string }
> = {
  open: {
    icon: GitPullRequestIcon,
    className: "text-emerald-700 dark:text-emerald-400",
    label: "open",
  },
  merged: {
    icon: GitMergeIcon,
    className: "text-purple-600 dark:text-purple-400",
    label: "merged",
  },
  closed: {
    icon: GitPullRequestClosedIcon,
    className: "text-red-700 dark:text-red-400",
    label: "closed",
  },
};

export function StatusIcon({
  status,
  className,
}: {
  status: ItemStatus;
  className?: string;
}) {
  const meta = STATUS_META[status];
  return (
    <meta.icon
      aria-label={meta.label}
      className={cn("size-4 shrink-0", meta.className, className)}
    />
  );
}

export function PriorityIcon({
  priority,
  className,
}: {
  priority: ItemPriority;
  className?: string;
}) {
  const meta = PRIORITY_META[priority];
  return (
    <meta.icon
      aria-label={meta.label}
      className={cn("size-4 shrink-0", meta.className, className)}
    />
  );
}

export function TypeIcon({
  type,
  className,
}: {
  type: ItemType;
  className?: string;
}) {
  const meta = TYPE_META[type];
  return (
    <meta.icon
      aria-label={meta.label}
      className={cn("size-4 shrink-0", meta.className, className)}
    />
  );
}

export function LabelPill({
  name,
  color,
}: {
  name: string;
  color: LabelColor;
}) {
  return (
    <Badge
      variant="outline"
      className="h-5 gap-1.5 rounded-full px-2 font-normal"
    >
      <span
        className={cn("size-2 rounded-full", LABEL_COLOR_CLASSES[color])}
        aria-hidden
      />
      {name}
    </Badge>
  );
}

export function WorkChipView({
  chip,
  compact = false,
}: {
  chip: {
    ref: string;
    branch: string;
    prNumber: number | null;
    prUrl: string | null;
    state: WorkState;
  };
  compact?: boolean;
}) {
  const meta = chip.prNumber === null ? null : WORK_META[chip.state];
  const Icon = meta?.icon ?? GitBranchIcon;
  const label = chip.prNumber === null ? chip.branch : `#${chip.prNumber}`;
  const content = (
    <span
      className={cn(
        "inline-flex max-w-40 items-center gap-1 truncate rounded-md border px-1.5 py-0.5 font-mono text-xs",
        meta?.className ?? "text-muted-foreground",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{compact ? label : chip.ref}</span>
    </span>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {chip.prUrl ? (
          <a
            href={chip.prUrl}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(event) => {
              event.stopPropagation();
            }}
          >
            {content}
          </a>
        ) : (
          content
        )}
      </TooltipTrigger>
      <TooltipContent>
        {chip.ref} ·{" "}
        {chip.prNumber === null ? `branch ${chip.state}` : `PR ${chip.state}`}
      </TooltipContent>
    </Tooltip>
  );
}

export function QuestionBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="h-5 gap-1 border-amber-500/50 bg-amber-500/10 px-1.5 text-amber-700 dark:text-amber-300"
        >
          <CircleHelpIcon className="size-3" aria-hidden />
          {count}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        {count} open question{count === 1 ? "" : "s"} for you
      </TooltipContent>
    </Tooltip>
  );
}

/** Marks a ticket the owner does by hand (TT-35). */
export function OwnerBadge({ owner }: { owner: string | null }) {
  if (owner === null) return null;
  return (
    <Badge
      variant="outline"
      className="h-5 max-w-32 gap-1 border-sky-600/40 bg-sky-500/10 px-1.5 text-sky-800 dark:text-sky-300"
      title={`${owner}'s to do by hand; agents leave it alone`}
    >
      <HandIcon className="size-3" aria-hidden />
      <span className="truncate">{owner}</span>
    </Badge>
  );
}

/** The current time, refreshed every minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

function formatCompact(value: Date, now: number): string {
  const seconds = Math.max(0, Math.round((now - value.getTime()) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`;
  if (seconds < 86_400) return `${String(Math.floor(seconds / 3600))}h`;
  if (seconds < 7 * 86_400) return `${String(Math.floor(seconds / 86_400))}d`;
  const sameYear = value.getFullYear() === new Date(now).getFullYear();
  return value.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** "5 minutes ago" (or "5m" when compact), kept fresh; the full timestamp in a tooltip. */
export function RelativeTime({
  date,
  className,
  compact = false,
}: {
  date: Date | string;
  className?: string;
  compact?: boolean;
}) {
  const value = typeof date === "string" ? new Date(date) : date;
  const now = useNow();
  if (compact) {
    return (
      <time
        dateTime={value.toISOString()}
        title={value.toLocaleString()}
        className={className}
        suppressHydrationWarning
      >
        {formatCompact(value, now)}
      </time>
    );
  }
  return (
    <time
      dateTime={value.toISOString()}
      title={value.toLocaleString()}
      className={className}
      suppressHydrationWarning
    >
      {formatDistanceToNowStrict(value, { addSuffix: true })}
    </time>
  );
}

export function ClaimBadge({
  claim,
  status,
}: {
  claim: { agent: string; stale: boolean; lastActiveAt: Date | string } | null;
  status?: string;
}) {
  const now = useNow();
  if (!claim) {
    // In progress with nobody on it (moved with claim: false): say so, so it
    // doesn't look actively worked.
    return status === "in_progress" ? (
      <Badge
        variant="outline"
        className="h-5 px-1.5 font-normal text-muted-foreground"
      >
        unclaimed
      </Badge>
    ) : null;
  }
  const recent =
    !claim.stale && now - new Date(claim.lastActiveAt).getTime() < 10 * 60_000;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="secondary"
          className={cn(
            "h-5 max-w-56 gap-1.5 px-1.5 font-normal",
            claim.stale && "text-muted-foreground line-through decoration-1",
          )}
        >
          <span className="relative flex size-2 shrink-0" aria-hidden>
            {recent ? (
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            ) : null}
            <span
              className={cn(
                "relative inline-flex size-2 rounded-full",
                claim.stale ? "bg-zinc-400" : "bg-emerald-500",
              )}
            />
          </span>
          <span className="truncate">{claim.agent}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="wrap-anywhere">
        Claimed by {claim.agent}
        {claim.stale ? " · stale, no recent activity" : ""} · active{" "}
        <RelativeTime date={claim.lastActiveAt} />
      </TooltipContent>
    </Tooltip>
  );
}
