"use client";

import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowRightLeftIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CheckIcon,
} from "lucide-react";
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { moveItemAction, rankItemAction } from "@/app/(app)/actions";
import { ItemRow } from "@/components/board/item-row";
import { StageGroup } from "@/components/board/stage-group";
import { StatusIcon } from "@/components/item-meta";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { STATUS_META } from "@/lib/display";
import { ITEM_PRIORITIES, ITEM_STATUSES, type ItemStatus } from "@/lib/enums";
import { actionFinished, actionStarted } from "@/lib/local-actions";
import { cn } from "@/lib/utils";
import type { AllowedMove } from "@/server/domain/pipeline";
import type { ItemSummary } from "@/server/domain/queries";

export type BoardItem = ItemSummary & {
  /** Every other stage, and whether the owner can move the item there now. */
  moves: AllowedMove[];
};

export type BoardGroupData = {
  status: ItemStatus;
  meaning: string;
  hidden: number;
  items: BoardItem[];
};

type Move = { kind: "move"; key: string; to: ItemStatus };

/** Puts a ticket right above or below another one in the same stage. */
type Rank = {
  kind: "rank";
  key: string;
  side: "before" | "after";
  target: string;
};

type BoardState = {
  groups: BoardGroupData[];
  pending: string[];
  /** A ranked project's keys across all stages, top first; else null. */
  order: string[] | null;
};

/** The board's own order: priority, then most recently updated. */
function compareItems(a: BoardItem, b: BoardItem) {
  return (
    ITEM_PRIORITIES.indexOf(a.priority) - ITEM_PRIORITIES.indexOf(b.priority) ||
    new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

/** Re-ranks an item within its group, as the server is about to. */
function applyRank(state: BoardState, rank: Rank): BoardState {
  if (!state.order) return state;
  const order = state.order.filter((key) => key !== rank.key);
  const at = order.indexOf(rank.target);
  if (at === -1) return state;
  order.splice(rank.side === "before" ? at : at + 1, 0, rank.key);
  const place = new Map(order.map((key, index) => [key, index]));
  return {
    ...state,
    order,
    groups: state.groups.map((group) => {
      if (!group.items.some((item) => item.key === rank.key)) return group;
      // The same numbers, handed out in the new order.
      const ranks = group.items
        .map((item) => item.rank ?? 0)
        .sort((a, b) => a - b);
      return {
        ...group,
        items: [...group.items]
          .sort((a, b) => (place.get(a.key) ?? 0) - (place.get(b.key) ?? 0))
          .map((item, index) => ({ ...item, rank: ranks[index] ?? null })),
      };
    }),
  };
}

/** Moves an item to another group, as the server is about to. */
function applyMove(state: BoardState, move: Move): BoardState {
  const item = state.groups
    .flatMap((group) => group.items)
    .find((candidate) => candidate.key === move.key);
  if (!item || item.status === move.to) return state;
  const moved: BoardItem = {
    ...item,
    status: move.to,
    updatedAt: new Date(),
    // Its number there comes back from the server.
    rank: null,
  };
  const { order } = state;
  const compare = order
    ? (a: BoardItem, b: BoardItem) =>
        order.indexOf(a.key) - order.indexOf(b.key)
    : compareItems;
  return {
    order,
    pending: [...state.pending, move.key],
    groups: state.groups.map((group) => {
      if (group.status === item.status) {
        return {
          ...group,
          items: group.items.filter((other) => other.key !== move.key),
        };
      }
      if (group.status === move.to) {
        return { ...group, items: [...group.items, moved].sort(compare) };
      }
      return group;
    }),
  };
}

const ROW = "row:";

/** The ticket a row's drop target stands for; null for a stage. */
function rowKey(id: unknown): string | null {
  const text = String(id);
  return text.startsWith(ROW) ? text.slice(ROW.length) : null;
}

/** What is under the pointer: a row to rank against, else the stage. */
const collisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const stage: unknown = args.active.data.current?.status;
  const row = hits.find((hit) => {
    const container = args.droppableContainers.find(({ id }) => id === hit.id);
    return (
      rowKey(hit.id) !== null &&
      rowKey(hit.id) !== args.active.id &&
      container?.data.current?.status === stage
    );
  });
  return row ? [row] : hits.filter((hit) => rowKey(hit.id) === null);
};

function dropName(id: unknown): string {
  return rowKey(id) ?? STATUS_META[id as ItemStatus].label;
}

/** Clicks right after a drop are the end of the drag, not a click. */
let lastDropAt = 0;

function noteDrop() {
  lastDropAt = Date.now();
}

/**
 * The project view: tickets grouped by stage. Drag a row onto another stage
 * (mouse, or long-press on touch), or use its "Move to…" menu. Both go
 * through the same Server Action as the stage control on the item page, so
 * every pipeline rule applies; stages a ticket can't move to are dimmed
 * while dragging and a refused move shows the reason.
 *
 * In a ranked project (`order`), dropping a row on another one in its stage
 * puts it in that one's place, and the row's menu moves it up and down.
 */
export function StageBoard({
  groups,
  order,
  showAllHref,
}: {
  groups: BoardGroupData[];
  order: string[] | null;
  showAllHref: string;
}) {
  const [state, addChange] = useOptimistic<BoardState, Move | Rank>(
    { groups, order, pending: [] },
    (current, change) =>
      change.kind === "move"
        ? applyMove(current, change)
        : applyRank(current, change),
  );
  const board = useRef<HTMLDivElement>(null);
  /** The ticket last ranked from its menu, which keeps the focus. */
  const refocus = useRef<string | null>(null);
  const [active, setActive] = useState<BoardItem | null>(null);
  const dragging = useRef(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Long-press, so a swipe still scrolls the page.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    }),
  );

  // Leaving the page mid-drag mustn't leave live refreshes paused.
  useEffect(() => {
    const drag = dragging;
    return () => {
      if (drag.current) {
        drag.current = false;
        actionFinished();
      }
    };
  }, []);

  // Moving a row in the page drops the focus on its menu button.
  useLayoutEffect(() => {
    if (!refocus.current || document.activeElement !== document.body) return;
    board.current
      ?.querySelector<HTMLElement>(
        `[data-key="${refocus.current}"] [data-row-menu]`,
      )
      ?.focus();
  }, [state.groups]);

  function save(
    change: Move | Rank,
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    success: string,
  ) {
    startTransition(async () => {
      addChange(change);
      actionStarted();
      try {
        const result = await action();
        if (result.ok) toast.success(success);
        else toast.error(result.error);
      } catch {
        toast.error(
          "Couldn't reach the server. Check your connection and try again.",
        );
      } finally {
        actionFinished();
      }
    });
  }

  function rank(key: string, side: Rank["side"], target: string) {
    save(
      { kind: "rank", key, side, target },
      () => rankItemAction({ key, [side]: target }),
      `Ranked ${key} ${side === "before" ? "above" : "below"} ${target}`,
    );
  }

  function move(item: BoardItem, to: ItemStatus) {
    if (to === item.status) return;
    const allowed = item.moves.find((candidate) => candidate.status === to);
    if (allowed && !allowed.ok) {
      toast.error(allowed.reason ?? `${item.key} can't move there.`);
      return;
    }
    refocus.current = null;
    save(
      { kind: "move", key: item.key, to },
      () => moveItemAction({ key: item.key, to }),
      `Moved ${item.key} to ${STATUS_META[to].label}`,
    );
  }

  function endDrag() {
    if (!dragging.current) return;
    dragging.current = false;
    noteDrop();
    setActive(null);
    // Live refreshes waited for the drag; let them through again.
    actionFinished();
  }

  function onDragStart(event: DragStartEvent) {
    const item = state.groups
      .flatMap((group) => group.items)
      .find((candidate) => candidate.key === event.active.id);
    if (!item) return;
    dragging.current = true;
    // Hold live refreshes off while dragging, so the list doesn't shift
    // under the pointer.
    actionStarted();
    setActive(item);
  }

  function onDragEnd(event: DragEndEvent) {
    const item = active;
    endDrag();
    const target = rowKey(event.over?.id ?? "");
    if (item && target) {
      refocus.current = null;
      rank(item.key, sideOf(item, target), target);
      return;
    }
    const to = event.over?.id as ItemStatus | undefined;
    if (item && to && (ITEM_STATUSES as readonly string[]).includes(to))
      move(item, to);
  }

  /** A dragged ticket takes the place of the one it's dropped on. */
  function sideOf(item: BoardItem, target: string): Rank["side"] {
    const keys = state.order ?? [];
    return keys.indexOf(item.key) < keys.indexOf(target) ? "after" : "before";
  }

  function dropState(status: ItemStatus) {
    if (!active) return null;
    if (status === active.status) return "source";
    const allowed = active.moves.find((m) => m.status === status);
    return allowed?.ok === false ? "refused" : "allowed";
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={endDrag}
      accessibility={{
        announcements: {
          onDragStart: ({ active: current }) =>
            `Picked up ${String(current.id)}.`,
          onDragOver: ({ active: current, over }) =>
            over
              ? `${String(current.id)} is over ${dropName(over.id)}.`
              : `${String(current.id)} is no longer over a stage.`,
          onDragEnd: ({ active: current, over }) =>
            over
              ? `${String(current.id)} was dropped on ${dropName(over.id)}.`
              : `${String(current.id)} was dropped.`,
          onDragCancel: ({ active: current }) =>
            `Dragging ${String(current.id)} was cancelled.`,
        },
        screenReaderInstructions: {
          draggable:
            "To move this ticket to another stage or place, use its Move to menu.",
        },
      }}
    >
      <div ref={board}>
        {state.groups.map((group) => (
          <StageGroup
            key={group.status}
            status={group.status}
            meaning={group.meaning}
            count={group.items.length}
            hidden={group.hidden}
            showAllHref={showAllHref}
            drop={dropState(group.status)}
          >
            {group.items.map((item, index) => (
              <DraggableRow
                key={item.id}
                item={item}
                pending={state.pending.includes(item.key)}
                insert={active && state.order ? sideOf(active, item.key) : null}
                places={
                  state.order
                    ? {
                        first: group.items[0]?.key,
                        previous: group.items[index - 1]?.key,
                        next: group.items[index + 1]?.key,
                        last: group.items.at(-1)?.key,
                      }
                    : null
                }
                onRank={(side, target) => {
                  refocus.current = item.key;
                  rank(item.key, side, target);
                }}
                onMove={(to) => {
                  move(item, to);
                }}
              />
            ))}
          </StageGroup>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {active ? (
          <ul className="cursor-grabbing rounded-md bg-background shadow-lg ring-1 ring-foreground/10">
            <ItemRow item={active} className="border-b-0" />
          </ul>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/** The tickets a row can be ranked against from its menu. */
type Places = Record<
  "first" | "previous" | "next" | "last",
  string | undefined
>;

function DraggableRow({
  item,
  pending,
  insert,
  places,
  onRank,
  onMove,
}: {
  item: BoardItem;
  pending: boolean;
  /** Where the dragged ticket would go if dropped here. */
  insert: Rank["side"] | null;
  /** Null unless the project is ranked. */
  places: Places | null;
  onRank: (side: Rank["side"], target: string) => void;
  onMove: (to: ItemStatus) => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: item.key,
    data: { status: item.status },
    disabled: pending,
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `${ROW}${item.key}`,
    data: { status: item.status },
    disabled: places === null,
  });
  // Only the pointer listeners: the row's link and menu stay the keyboard
  // path, so the row itself isn't made a focusable button.
  return (
    <ItemRow
      ref={(node) => {
        setNodeRef(node);
        setDropRef(node);
      }}
      item={item}
      data-key={item.key}
      data-pending={pending ? "" : undefined}
      data-insert={isOver && insert ? insert : undefined}
      className={cn(
        "touch-manipulation",
        isDragging && "opacity-40",
        pending && "opacity-70",
        isOver &&
          insert === "before" &&
          "shadow-[inset_0_2px_0_var(--primary)]",
        isOver &&
          insert === "after" &&
          "shadow-[inset_0_-2px_0_var(--primary)]",
      )}
      onClickCapture={(event) => {
        // Clicks in the row's menu reach here too, through its portal.
        const inRow = event.currentTarget.contains(event.target as Node);
        if (inRow && Date.now() - lastDropAt < 250) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onContextMenu={(event) => {
        // A long-press that starts a drag shouldn't also open the link menu.
        if (isDragging) event.preventDefault();
      }}
      {...listeners}
      menu={
        <MoveMenu
          item={item}
          disabled={pending}
          places={places}
          onRank={onRank}
          onMove={onMove}
        />
      }
    />
  );
}

const RANK_MOVES = [
  { label: "Up", icon: ArrowUpIcon, place: "previous", side: "before" },
  { label: "Down", icon: ArrowDownIcon, place: "next", side: "after" },
  {
    label: "To the top",
    icon: ArrowUpToLineIcon,
    place: "first",
    side: "before",
  },
  {
    label: "To the bottom",
    icon: ArrowDownToLineIcon,
    place: "last",
    side: "after",
  },
] as const;

function MoveMenu({
  item,
  disabled,
  places,
  onRank,
  onMove,
}: {
  item: BoardItem;
  disabled: boolean;
  places: Places | null;
  onRank: (side: Rank["side"], target: string) => void;
  onMove: (to: ItemStatus) => void;
}) {
  const byStatus = new Map(item.moves.map((move) => [move.status, move]));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={`Move ${item.key} to…`}
          data-row-menu
          className="size-7 text-muted-foreground"
          // Keep a press on the button from starting a drag.
          onMouseDown={(event) => {
            event.stopPropagation();
          }}
          onTouchStart={(event) => {
            event.stopPropagation();
          }}
        >
          <ArrowRightLeftIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Move {item.key} to…</DropdownMenuLabel>
        {ITEM_STATUSES.map((status) => {
          const current = status === item.status;
          const move = byStatus.get(status);
          const refused = move !== undefined && !move.ok;
          return (
            <DropdownMenuItem
              key={status}
              disabled={current}
              // Refused stages stay focusable so the reason can be read.
              aria-disabled={current || refused || undefined}
              className={cn("items-start", refused && "opacity-60")}
              onSelect={() => {
                onMove(status);
              }}
            >
              <StatusIcon status={status} className="mt-0.5" />
              <span className="flex flex-1 flex-col">
                {STATUS_META[status].label}
                {refused && move.reason ? (
                  <span className="text-xs whitespace-normal text-muted-foreground">
                    {move.reason}
                  </span>
                ) : null}
              </span>
              {current ? <CheckIcon className="mt-0.5" /> : null}
            </DropdownMenuItem>
          );
        })}
        {places ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              Place in {STATUS_META[item.status].label}
            </DropdownMenuLabel>
            {RANK_MOVES.map(({ label, icon: Icon, place, side }) => {
              const target = places[place];
              const there = target === undefined || target === item.key;
              return (
                <DropdownMenuItem
                  key={label}
                  disabled={there}
                  onSelect={() => {
                    if (!there) onRank(side, target);
                  }}
                >
                  <Icon /> {label}
                </DropdownMenuItem>
              );
            })}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
