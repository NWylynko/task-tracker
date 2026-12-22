import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import {
  ClaimBadge,
  LabelPill,
  OwnerBadge,
  PriorityIcon,
  QuestionBadge,
  RelativeTime,
  StatusIcon,
  TypeIcon,
  WorkChipView,
} from "@/components/item-meta";
import { Badge } from "@/components/ui/badge";
import { STATUS_META } from "@/lib/display";
import { cn } from "@/lib/utils";
import type { ItemSummary } from "@/server/domain/queries";

/** PR chips shown in a row before the rest collapse into "+N". */
const MAX_CHIPS = 3;

export function ItemRow({
  item,
  showStatus = false,
  project,
  note,
  badge,
  menu,
  className,
  ...props
}: {
  item: ItemSummary;
  showStatus?: boolean;
  /** Cross-project lists (the In progress page) show which project it's in. */
  project?: { key: string; name: string };
  /** Something more to show with the row's badges. */
  note?: ReactNode;
  /** An extra badge, before the item's own. */
  badge?: ReactNode;
  /** Row actions, shown at the end of the row above the link overlay. */
  menu?: ReactNode;
} & Omit<ComponentProps<"li">, "children">) {
  const prs = item.work.filter((chip) => chip.prNumber !== null);
  const chips =
    prs.length > 0 ? prs : item.work.filter((chip) => chip.state === "open");
  const shown = chips.slice(0, MAX_CHIPS);
  const rest = chips.slice(MAX_CHIPS);
  return (
    <li
      className={cn(
        "group relative flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-muted/50 sm:px-4",
        className,
      )}
      {...props}
    >
      {item.ordering === "priority" ? (
        <PriorityIcon priority={item.priority} />
      ) : (
        // Its place in the stage; meaningless among other projects' tickets.
        <span
          className="min-w-4 shrink-0 text-center text-xs text-muted-foreground tabular-nums"
          title={
            project || item.rank === null
              ? undefined
              : `Number ${String(item.rank)} in ${STATUS_META[item.status].label}`
          }
        >
          {project || item.rank === null ? null : (
            <>
              <span className="sr-only">Rank </span>
              {item.rank}
            </>
          )}
        </span>
      )}
      <span className="hidden w-[4.5rem] shrink-0 font-mono text-xs text-muted-foreground sm:inline">
        {item.key}
      </span>
      {showStatus ? <StatusIcon status={item.status} /> : null}
      <TypeIcon type={item.type} className="hidden sm:block" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
        <Link
          href={`/${item.key}`}
          draggable={false}
          title={item.title}
          className="min-w-0 truncate font-medium after:absolute after:inset-0"
        >
          <span className="mr-1.5 font-mono text-xs font-normal text-muted-foreground sm:hidden">
            {item.key}
          </span>
          {item.title}
        </Link>
        <div className="relative z-10 flex min-w-0 flex-wrap items-center gap-1.5 sm:ml-auto sm:max-w-[60%] sm:shrink-0 sm:flex-nowrap">
          {item.subItems.total > 0 ? (
            <span
              className="text-xs text-muted-foreground tabular-nums"
              title="Sub-items live / total"
            >
              {item.subItems.live}/{item.subItems.total}
            </span>
          ) : null}
          {badge}
          {project ? (
            <Badge
              variant="outline"
              className="h-5 max-w-40 px-1.5 font-normal"
              title={`${project.name} (${project.key})`}
            >
              <span className="truncate">{project.name}</span>
            </Badge>
          ) : null}
          {note}
          {item.hold ? (
            <Badge
              variant="outline"
              className="h-5 px-1.5 font-normal text-muted-foreground"
              title={item.hold.reason}
            >
              {item.hold.kind}
            </Badge>
          ) : null}
          <OwnerBadge owner={item.owner} />
          <QuestionBadge count={item.openQuestions} />
          {item.labels.map((label) => (
            <span key={label.name} className="hidden md:inline-flex">
              <LabelPill name={label.name} color={label.color} />
            </span>
          ))}
          {shown.map((chip) => (
            <span key={chip.ref} data-work-chip className="flex min-w-0">
              <WorkChipView chip={chip} compact />
            </span>
          ))}
          {rest.length > 0 ? (
            <span
              className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
              title={rest
                .map((chip) =>
                  chip.prNumber === null ? chip.branch : `#${chip.prNumber}`,
                )
                .join(", ")}
            >
              +{rest.length}
            </span>
          ) : null}
          {item.owner === null ? (
            <ClaimBadge claim={item.claim} status={item.status} />
          ) : null}
          <RelativeTime
            date={item.updatedAt}
            compact
            className="hidden w-12 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums lg:inline"
          />
        </div>
      </div>
      {menu ? <div className="relative z-10 shrink-0">{menu}</div> : null}
    </li>
  );
}
