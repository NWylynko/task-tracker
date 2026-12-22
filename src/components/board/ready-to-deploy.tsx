import { RocketIcon } from "lucide-react";
import { Suspense } from "react";
import { ItemRow } from "@/components/board/item-row";
import { MarkLiveDialog } from "@/components/board/mark-live-dialog";
import { ItemList } from "@/components/item-list";
import { Badge } from "@/components/ui/badge";
import { deployedPulls, isDeployed } from "@/server/deployed-prs";
import type { ItemSummary } from "@/server/domain/queries";

/**
 * TT-7: tickets in In Review whose PRs are merged, waiting for a deploy.
 * They stay in the In Review group too: this is a derived list, not a stage.
 */
export function ReadyToDeploy({
  items,
  total,
}: {
  items: ItemSummary[];
  total: number;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Ready to deploy" className="border-b">
      <div className="flex min-w-0 items-center gap-2 border-b bg-muted/70 px-3 py-1.5 text-sm font-medium sm:px-4">
        <RocketIcon className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="shrink-0">Ready to deploy</h2>
        <span className="text-muted-foreground tabular-nums">{total}</span>
        <span className="hidden min-w-0 truncate text-xs font-normal text-muted-foreground sm:inline">
          · Merged, not live yet
        </span>
        <div className="ml-auto shrink-0">
          <MarkLiveDialog
            key={items.map((item) => item.key).join()}
            items={items.map(({ key, title }) => ({ key, title }))}
          />
        </div>
      </div>
      <ItemList>
        {items.map((item) => (
          <ItemRow
            key={item.id}
            item={{
              ...item,
              work: item.work.filter((record) => record.state === "merged"),
            }}
            badge={
              <Suspense fallback={null}>
                <DeployedBadge work={item.work} />
              </Suspense>
            }
          />
        ))}
      </ItemList>
    </section>
  );
}

async function DeployedBadge({ work }: { work: ItemSummary["work"] }) {
  if (!isDeployed(work, await deployedPulls())) return null;
  return (
    <Badge
      variant="outline"
      className="h-5 px-1.5 font-normal text-emerald-700 dark:text-emerald-400"
      title="Its merge commit is in the version running now"
    >
      deployed, move to live
    </Badge>
  );
}
