import {
  BugIcon,
  CircleCheckBigIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  EyeIcon,
  GitPullRequestArrowIcon,
  LoaderCircleIcon,
  MinusIcon,
  OctagonAlertIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  SparklesIcon,
  TrendingUpIcon,
  type LucideIcon,
} from "lucide-react";
import type { ItemPriority, ItemStatus, ItemType, LabelColor } from "./enums";

/**
 * Display metadata for enums. A plain module (not "use client") so server
 * components can read the values, not just client references.
 */
export const STATUS_META: Record<
  ItemStatus,
  { label: string; icon: LucideIcon; className: string }
> = {
  backlog: {
    label: "Backlog",
    icon: CircleDashedIcon,
    className: "text-muted-foreground",
  },
  triaged: {
    label: "Triaged",
    icon: CircleDotIcon,
    className: "text-violet-500",
  },
  todo: { label: "Todo", icon: CircleIcon, className: "text-foreground" },
  in_progress: {
    label: "In Progress",
    icon: LoaderCircleIcon,
    className: "text-amber-500",
  },
  in_pr: {
    label: "In PR",
    icon: GitPullRequestArrowIcon,
    className: "text-sky-500",
  },
  in_review: {
    label: "In Review",
    icon: EyeIcon,
    className: "text-indigo-500",
  },
  live: {
    label: "Live",
    icon: CircleCheckBigIcon,
    className: "text-emerald-500",
  },
};

/** A day without a time, like "2026-12-30", as "Wed, Dec 30, 2026". */
export function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export const PRIORITY_META: Record<
  ItemPriority,
  { label: string; icon: LucideIcon; className: string }
> = {
  urgent: {
    label: "Urgent",
    icon: OctagonAlertIcon,
    className: "text-red-500",
  },
  high: { label: "High", icon: SignalHighIcon, className: "text-orange-500" },
  medium: {
    label: "Medium",
    icon: SignalMediumIcon,
    className: "text-foreground",
  },
  low: {
    label: "Low",
    icon: SignalLowIcon,
    className: "text-muted-foreground",
  },
  none: {
    label: "No priority",
    icon: MinusIcon,
    className: "text-muted-foreground/60",
  },
};

export const TYPE_META: Record<
  ItemType,
  { label: string; icon: LucideIcon; className: string }
> = {
  bug: { label: "Bug", icon: BugIcon, className: "text-red-500" },
  feature: {
    label: "Feature",
    icon: SparklesIcon,
    className: "text-violet-500",
  },
  improvement: {
    label: "Improvement",
    icon: TrendingUpIcon,
    className: "text-sky-500",
  },
};

export const LABEL_COLOR_CLASSES: Record<LabelColor, string> = {
  gray: "bg-zinc-400",
  red: "bg-red-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  green: "bg-emerald-500",
  teal: "bg-teal-500",
  blue: "bg-sky-500",
  indigo: "bg-indigo-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
};
