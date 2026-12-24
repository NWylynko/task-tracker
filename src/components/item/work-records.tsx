import {
  CornerDownRightIcon,
  GitBranchIcon,
  LayersIcon,
  TicketIcon,
} from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { RelativeTime, WorkChipView } from "@/components/item-meta";
import type { WorkRecordView } from "@/server/domain/queries";

/** Branches and PRs on this ticket, with what each is stacked on and under. */
export function WorkRecords({
  itemKey,
  records,
}: {
  itemKey: string;
  records: WorkRecordView[];
}) {
  if (records.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No branches or PRs yet. Agents record them as they work.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {records.map((record) => (
        <li
          key={record.id}
          className="rounded-lg border p-2.5 text-sm"
          data-testid="work-record"
        >
          <div className="flex flex-wrap items-center gap-2">
            <WorkChipView chip={record} />
            {record.prTitle ? (
              <span className="min-w-0 truncate">{record.prTitle}</span>
            ) : null}
            <span className="ml-auto text-xs text-muted-foreground">
              <RelativeTime date={record.updatedAt} />
            </span>
          </div>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
            <GitBranchIcon className="mr-1 inline size-3 align-[-2px]" />
            {record.repo} · {record.branch}
          </p>
          {record.alsoOn.length > 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">
              <TicketIcon className="mr-1 inline size-3 align-[-2px]" />
              Also on <TicketLinks keys={record.alsoOn} />
            </p>
          ) : null}
          {record.stackedOn ? (
            <p className="mt-1 text-xs text-muted-foreground">
              <LayersIcon className="mr-1 inline size-3 align-[-2px]" />
              Stacked on{" "}
              <span className="font-mono">{record.stackedOn.ref}</span> (
              {record.stackedOn.state})
              <InTickets itemKey={itemKey} keys={record.stackedOn.itemKeys} />
            </p>
          ) : null}
          {record.stackedBy.map((child) => (
            <p key={child.ref} className="mt-1 text-xs text-muted-foreground">
              <CornerDownRightIcon className="mr-1 inline size-3 align-[-2px]" />
              <span className="font-mono">{child.ref}</span> ({child.state})
              stacks on this
              <InTickets itemKey={itemKey} keys={child.itemKeys} />
            </p>
          ))}
          {record.latestProgress ? (
            <p className="mt-1.5 line-clamp-2 border-l-2 pl-2 text-xs text-muted-foreground">
              {record.latestProgress.body}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Where a stacked branch is, unless this ticket has it too. */
function InTickets({ itemKey, keys }: { itemKey: string; keys: string[] }) {
  if (keys.includes(itemKey)) return null;
  return (
    <>
      {" "}
      in <TicketLinks keys={keys} />
    </>
  );
}

function TicketLinks({ keys }: { keys: string[] }) {
  return keys.map((key, index) => (
    <Fragment key={key}>
      {index > 0 ? ", " : null}
      <Link href={`/${key}`} className="font-mono hover:underline">
        {key}
      </Link>
    </Fragment>
  ));
}
