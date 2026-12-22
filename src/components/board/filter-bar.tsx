"use client";

import { CircleHelpIcon, FilterIcon, SearchIcon, XIcon } from "lucide-react";
import { debounce, useQueryStates } from "nuqs";
import { useTransition } from "react";
import { LabelPill, PriorityIcon, TypeIcon } from "@/components/item-meta";
import { PRIORITY_META, TYPE_META } from "@/lib/display";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Toggle } from "@/components/ui/toggle";
import { boardFilterParsers } from "@/lib/board-filters";
import { ITEM_PRIORITIES, ITEM_TYPES, type LabelColor } from "@/lib/enums";

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value)
    ? list.filter((entry) => entry !== value)
    : [...list, value];
}

export function FilterBar({
  labels,
  ownerName,
  ranked,
}: {
  labels: { name: string; color: LabelColor }[];
  ownerName: string;
  /** The project has a strict order instead of priorities. */
  ranked: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [filters, setFilters] = useQueryStates(boardFilterParsers, {
    shallow: false,
    startTransition,
  });
  const active =
    filters.type.length +
    (ranked ? 0 : filters.priority.length) +
    filters.label.length +
    (filters.claim ? 1 : 0) +
    (filters.for ? 1 : 0) +
    (filters.questions ? 1 : 0);

  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b px-3 py-2 sm:px-4"
      data-pending={pending || undefined}
    >
      <InputGroup className="h-8 w-full sm:w-64">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          placeholder="Search this project…"
          aria-label="Search this project"
          defaultValue={filters.q}
          onChange={(event) => {
            void setFilters(
              { q: event.target.value || null },
              {
                limitUrlUpdates:
                  event.target.value === "" ? undefined : debounce(250),
              },
            );
          }}
        />
      </InputGroup>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 gap-1.5">
            <FilterIcon className="size-4" />
            Filter
            {active > 0 ? (
              <span className="rounded bg-primary px-1 text-xs text-primary-foreground">
                {active}
              </span>
            ) : null}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuLabel>Type</DropdownMenuLabel>
          {ITEM_TYPES.map((type) => (
            <DropdownMenuCheckboxItem
              key={type}
              checked={filters.type.includes(type)}
              onSelect={(event) => {
                event.preventDefault();
              }}
              onCheckedChange={() =>
                void setFilters({ type: toggle(filters.type, type) })
              }
            >
              <TypeIcon type={type} /> {TYPE_META[type].label}
            </DropdownMenuCheckboxItem>
          ))}
          {ranked ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Priority</DropdownMenuLabel>
              {ITEM_PRIORITIES.map((priority) => (
                <DropdownMenuCheckboxItem
                  key={priority}
                  checked={filters.priority.includes(priority)}
                  onSelect={(event) => {
                    event.preventDefault();
                  }}
                  onCheckedChange={() =>
                    void setFilters({
                      priority: toggle(filters.priority, priority),
                    })
                  }
                >
                  <PriorityIcon priority={priority} />{" "}
                  {PRIORITY_META[priority].label}
                </DropdownMenuCheckboxItem>
              ))}
            </>
          )}
          {labels.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Labels</DropdownMenuLabel>
              {labels.map((label) => (
                <DropdownMenuCheckboxItem
                  key={label.name}
                  checked={filters.label.includes(label.name)}
                  onSelect={(event) => {
                    event.preventDefault();
                  }}
                  onCheckedChange={() =>
                    void setFilters({
                      label: toggle(filters.label, label.name),
                    })
                  }
                >
                  <LabelPill name={label.name} color={label.color} />
                </DropdownMenuCheckboxItem>
              ))}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Whose</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={filters.for ?? "any"}
            onValueChange={(value) =>
              void setFilters({
                for: value === "any" ? null : (value as "owner" | "agents"),
              })
            }
          >
            <DropdownMenuRadioItem value="any">
              Anyone&apos;s
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="owner">
              {ownerName}&apos;s
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="agents">
              Agents&apos;
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Claim</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={filters.claim ?? "any"}
            onValueChange={(value) =>
              void setFilters({
                claim:
                  value === "any" ? null : (value as "claimed" | "unclaimed"),
              })
            }
          >
            <DropdownMenuRadioItem value="any">Any</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="claimed">
              Claimed by an agent
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="unclaimed">
              Unclaimed
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Toggle
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        pressed={filters.questions}
        onPressedChange={(pressed) =>
          void setFilters({ questions: pressed || null })
        }
        aria-label="Only items with open questions"
      >
        <CircleHelpIcon className="size-4" />
        Open questions
      </Toggle>
      {active > 0 || filters.q ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 text-muted-foreground"
          onClick={() =>
            void setFilters({
              q: null,
              type: null,
              priority: null,
              label: null,
              claim: null,
              for: null,
              questions: null,
            })
          }
        >
          <XIcon className="size-4" /> Clear
        </Button>
      ) : null}
    </div>
  );
}
