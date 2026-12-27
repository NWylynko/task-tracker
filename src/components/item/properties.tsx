"use client";

import { CheckIcon, LinkIcon, PlusIcon, TagIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { moveItemAction, updateItemAction } from "@/app/(app)/actions";
import {
  LabelPill,
  PriorityIcon,
  StatusIcon,
  TypeIcon,
} from "@/components/item-meta";
import {
  LABEL_COLOR_CLASSES,
  PRIORITY_META,
  STATUS_META,
  TYPE_META,
} from "@/lib/display";
import { AgentWaits, OwnerWaits } from "@/components/item/waits";
import { ItemPicker } from "@/components/item-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ITEM_PRIORITIES,
  ITEM_STATUSES,
  ITEM_TYPES,
  type ItemPriority,
  type ProjectOrdering,
  type ItemStatus,
  type ItemType,
  type LabelColor,
} from "@/lib/enums";
import { cn } from "@/lib/utils";
import { useAction } from "@/lib/use-action";

type Move = {
  status: ItemStatus;
  label: string;
  ok: boolean;
  reason?: string | undefined;
};

export function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2 text-sm">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function StageSelect({
  itemKey,
  status,
  moves,
}: {
  itemKey: string;
  status: ItemStatus;
  moves: Move[];
}) {
  const { pending, run } = useAction();
  const byStatus = new Map(moves.map((move) => [move.status, move]));
  return (
    <Select
      value={status}
      disabled={pending}
      onValueChange={(to) =>
        void run(() => moveItemAction({ key: itemKey, to }), {
          success: `Moved to ${STATUS_META[to as ItemStatus].label}`,
        })
      }
    >
      <SelectTrigger size="sm" className="w-full" aria-label="Stage">
        <SelectValue>
          <StatusIcon status={status} /> {STATUS_META[status].label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ITEM_STATUSES.map((value) => {
          const move = byStatus.get(value);
          const blocked = move !== undefined && !move.ok;
          return (
            <SelectItem
              key={value}
              value={value}
              disabled={blocked}
              className="items-start"
            >
              <StatusIcon status={value} className="mt-0.5" />
              <span className="flex flex-col">
                {STATUS_META[value].label}
                {blocked && move.reason ? (
                  <span className="max-w-56 text-xs whitespace-normal text-muted-foreground">
                    {move.reason}
                  </span>
                ) : null}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

export function Properties({
  itemKey,
  status,
  moves,
  type,
  priority,
  ordering,
  rank,
  labels,
  allLabels,
  parent,
  owner,
  waitingFor,
  readyOn,
  ownerName,
}: {
  itemKey: string;
  status: ItemStatus;
  moves: Move[];
  type: ItemType;
  priority: ItemPriority;
  ordering: ProjectOrdering;
  /** Its place in its stage, in a ranked project. */
  rank: number | null;
  labels: { name: string; color: LabelColor }[];
  allLabels: { name: string; color: LabelColor }[];
  parent: { key: string; title: string; status: ItemStatus } | null;
  /** Whether it is the owner's to do by hand. */
  owner: boolean;
  waitingFor: string | null;
  readyOn: string | null;
  ownerName: string;
}) {
  const { pending, run } = useAction();
  return (
    <div className="flex flex-col gap-3">
      <Row label="Stage">
        <StageSelect itemKey={itemKey} status={status} moves={moves} />
      </Row>
      <Row label="Type">
        <Select
          value={type}
          disabled={pending}
          onValueChange={(value) =>
            void run(() => updateItemAction({ key: itemKey, type: value }))
          }
        >
          <SelectTrigger size="sm" className="w-full" aria-label="Type">
            <SelectValue>
              <TypeIcon type={type} /> {TYPE_META[type].label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {ITEM_TYPES.map((value) => (
              <SelectItem key={value} value={value}>
                <TypeIcon type={value} /> {TYPE_META[value].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      {ordering === "rank" ? (
        <Row label="Rank">
          <span className="flex min-h-7 items-center">
            {rank === null
              ? "None while it's on hold"
              : `Number ${String(rank)} in ${STATUS_META[status].label}`}
          </span>
        </Row>
      ) : (
        <Row label="Priority">
          <Select
            value={priority}
            disabled={pending}
            onValueChange={(value) =>
              void run(() =>
                updateItemAction({ key: itemKey, priority: value }),
              )
            }
          >
            <SelectTrigger size="sm" className="w-full" aria-label="Priority">
              <SelectValue>
                <PriorityIcon priority={priority} />{" "}
                {PRIORITY_META[priority].label}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ITEM_PRIORITIES.map((value) => (
                <SelectItem key={value} value={value}>
                  <PriorityIcon priority={value} /> {PRIORITY_META[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      )}
      <Row label="Manual">
        <label className="flex min-h-7 items-center gap-2">
          <Checkbox
            checked={owner}
            disabled={pending}
            onCheckedChange={(checked) =>
              void run(
                () =>
                  updateItemAction({ key: itemKey, owner: checked === true }),
                {
                  success:
                    checked === true
                      ? `${itemKey} is ${ownerName}'s to do`
                      : `${itemKey} is back with the agents`,
                },
              )
            }
          />
          <span className="truncate">{ownerName}&apos;s to do</span>
        </label>
      </Row>
      {owner ? (
        // A change from elsewhere starts the form anew.
        <OwnerWaits
          key={JSON.stringify([readyOn, waitingFor])}
          itemKey={itemKey}
          readyOn={readyOn}
          waitingFor={waitingFor}
        />
      ) : waitingFor === null ? null : (
        <AgentWaits itemKey={itemKey} waitingFor={waitingFor} />
      )}
      <Row label="Labels">
        <LabelPicker itemKey={itemKey} labels={labels} allLabels={allLabels} />
      </Row>
      <Row label="Parent">
        <div className="flex items-center gap-1">
          {parent ? (
            <>
              <Link
                href={`/${parent.key}`}
                className="flex min-w-0 items-center gap-1.5 hover:underline"
              >
                <StatusIcon status={parent.status} />
                <span className="font-mono text-xs text-muted-foreground">
                  {parent.key}
                </span>
                <span className="truncate">{parent.title}</span>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                aria-label="Remove parent"
                onClick={() =>
                  void run(() =>
                    updateItemAction({ key: itemKey, parent: null }),
                  )
                }
              >
                <XIcon className="size-3" />
              </Button>
            </>
          ) : (
            <ItemPicker
              exclude={[itemKey]}
              onPick={(key) =>
                void run(() => updateItemAction({ key: itemKey, parent: key }))
              }
              trigger={
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-muted-foreground"
                >
                  <LinkIcon className="size-3.5" /> Set parent
                </Button>
              }
            />
          )}
        </div>
      </Row>
    </div>
  );
}

function LabelPicker({
  itemKey,
  labels,
  allLabels,
}: {
  itemKey: string;
  labels: { name: string; color: LabelColor }[];
  allLabels: { name: string; color: LabelColor }[];
}) {
  const [query, setQuery] = useState("");
  const { run } = useAction();
  const current = new Set(labels.map((label) => label.name.toLowerCase()));
  const exact = allLabels.some(
    (label) => label.name.toLowerCase() === query.trim().toLowerCase(),
  );

  function toggle(name: string) {
    const has = current.has(name.toLowerCase());
    void run(() =>
      updateItemAction(
        has
          ? { key: itemKey, removeLabels: [name] }
          : { key: itemKey, addLabels: [name] },
      ),
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {labels.map((label) => (
        <LabelPill key={label.name} name={label.name} color={label.color} />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label="Edit labels"
          >
            {labels.length === 0 ? (
              <TagIcon className="size-3.5" />
            ) : (
              <PlusIcon className="size-3.5" />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-60 p-0" align="start">
          <Command>
            <CommandInput
              placeholder="Find or create a label…"
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              <CommandEmpty>No labels yet.</CommandEmpty>
              <CommandGroup>
                {allLabels.map((label) => (
                  <CommandItem
                    key={label.name}
                    value={label.name}
                    onSelect={() => {
                      toggle(label.name);
                    }}
                  >
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        LABEL_COLOR_CLASSES[label.color],
                      )}
                      aria-hidden
                    />
                    <span className="flex-1">{label.name}</span>
                    {current.has(label.name.toLowerCase()) ? (
                      <CheckIcon className="size-4" />
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
              {query.trim() !== "" && !exact ? (
                <CommandGroup forceMount>
                  <CommandItem
                    forceMount
                    value={`create-${query}`}
                    onSelect={() => {
                      toggle(query.trim());
                      setQuery("");
                    }}
                  >
                    <PlusIcon /> Create “{query.trim()}”
                  </CommandItem>
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
