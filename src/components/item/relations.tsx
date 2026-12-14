"use client";

import { PlusIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { linkItemsAction, unlinkItemsAction } from "@/app/(app)/actions";
import { StatusIcon } from "@/components/item-meta";
import { ItemPicker } from "@/components/item-picker";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { HoldKind, ItemStatus, RelationKind } from "@/lib/enums";
import { cn } from "@/lib/utils";
import { useAction } from "@/lib/use-action";

type Relation = {
  kind: RelationKind;
  direction: "outgoing" | "incoming";
  item: {
    key: string;
    title: string;
    status: ItemStatus;
    holdKind: HoldKind | null;
  };
  /** The other item counts as done for `blocks` (merged or Live). */
  done: boolean;
};

/** TT-14: a merged blocker that isn't deployed yet no longer blocks. */
function mergedNotLive(relation: Relation): boolean {
  return (
    relation.kind === "blocks" &&
    relation.direction === "incoming" &&
    relation.done &&
    relation.item.status !== "live" &&
    relation.item.holdKind !== "canceled"
  );
}

const PHRASES: Record<RelationKind, Record<Relation["direction"], string>> = {
  blocks: { outgoing: "Blocks", incoming: "Blocked by" },
  related: { outgoing: "Related to", incoming: "Related to" },
  duplicate: { outgoing: "Duplicate of", incoming: "Duplicated by" },
};

type Choice = "blocks" | "blocked_by" | "related" | "duplicate";

const CHOICE_LABELS: Record<Choice, string> = {
  related: "Related to",
  blocks: "Blocks",
  blocked_by: "Blocked by",
  duplicate: "Duplicate of",
};

export function Relations({
  itemKey,
  relations,
}: {
  itemKey: string;
  relations: Relation[];
}) {
  const [choice, setChoice] = useState<Choice>("related");
  const { pending, run } = useAction();

  function link(other: string) {
    const input =
      choice === "blocked_by"
        ? { from: other, to: itemKey, kind: "blocks" }
        : { from: itemKey, to: other, kind: choice };
    void run(() => linkItemsAction(input));
  }

  function unlink(relation: Relation) {
    const input =
      relation.direction === "outgoing"
        ? { from: itemKey, to: relation.item.key, kind: relation.kind }
        : { from: relation.item.key, to: itemKey, kind: relation.kind };
    void run(() => unlinkItemsAction(input));
  }

  return (
    <div className="flex flex-col gap-1">
      {relations.length === 0 ? (
        <p className="text-sm text-muted-foreground">No related tickets.</p>
      ) : null}
      <ul className="flex flex-col">
        {relations.map((relation) => (
          <li
            key={`${relation.kind}-${relation.direction}-${relation.item.key}`}
            className="group flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/50"
          >
            <span className="w-24 shrink-0 text-xs text-muted-foreground">
              {PHRASES[relation.kind][relation.direction]}
            </span>
            <StatusIcon status={relation.item.status} />
            <Link
              href={`/${relation.item.key}`}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1.5 hover:underline",
                relation.item.holdKind && "text-muted-foreground",
              )}
            >
              <span className="font-mono text-xs text-muted-foreground">
                {relation.item.key}
              </span>
              <span
                className={cn(
                  "truncate",
                  relation.item.holdKind === "canceled" && "line-through",
                )}
              >
                {relation.item.title}
              </span>
            </Link>
            {mergedNotLive(relation) ? (
              <span
                className="shrink-0 text-xs text-muted-foreground"
                title="Merged to main: no longer blocks this ticket"
              >
                merged, not yet live
              </span>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
              aria-label={`Remove link to ${relation.item.key}`}
              disabled={pending}
              onClick={() => {
                unlink(relation);
              }}
            >
              <XIcon className="size-3" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Select
          value={choice}
          onValueChange={(value) => {
            setChoice(value as Choice);
          }}
        >
          <SelectTrigger
            size="sm"
            className="h-7 w-32 text-xs"
            aria-label="Relation"
          >
            <SelectValue>{CHOICE_LABELS[choice]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(CHOICE_LABELS) as Choice[]).map((value) => (
              <SelectItem key={value} value={value}>
                {CHOICE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ItemPicker
          exclude={[itemKey, ...relations.map((relation) => relation.item.key)]}
          onPick={link}
          trigger={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 text-xs text-muted-foreground"
              disabled={pending}
            >
              <PlusIcon className="size-3.5" /> Link ticket
            </Button>
          }
        />
      </div>
    </div>
  );
}
