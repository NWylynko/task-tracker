"use client";

import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { ArrowRightLeftIcon, CheckIcon } from "lucide-react";
import {
  startTransition,
  useEffect,
  useOptimistic,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { moveItemAction } from "@/app/(app)/actions";
import { ItemRow } from "@/components/board/item-row";
import { StageGroup } from "@/components/board/stage-group";
import { StatusIcon } from "@/components/item-meta";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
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

type Move = { key: string; to: ItemStatus };

type BoardState = { groups: BoardGroupData[]; pending: string[] };

/** The board's own order: priority, then most recently updated. */
function compareItems(a: BoardItem, b: BoardItem) {
  return (
    ITEM_PRIORITIES.indexOf(a.priority) - ITEM_PRIORITIES.indexOf(b.priority) ||
    new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

/** Moves an item to another group, as the server is about to. */
function applyMove(state: BoardState, move: Move): BoardState {
  const item = state.groups
    .flatMap((group) => group.items)
    .find((candidate) => candidate.key === move.key);
  if (!item || item.status === move.to) return state;
  const moved: BoardItem = { ...item, status: move.to, updatedAt: new Date() };
  return {
    pending: [...state.pending, move.key],
    groups: state.groups.map((group) => {
      if (group.status === item.status) {
        return {
          ...group,
          items: group.items.filter((other) => other.key !== move.key),
        };
      }
      if (group.status === move.to) {
        return { ...group, items: [...group.items, moved].sort(compareItems) };
      }
      return group;
    }),
  };
}

/** Clicks right after a drop are the end of the drag, not a click. */
let lastDropAt = 0;

/**
 * The project view: tickets grouped by stage. Drag a row onto another stage
 * (mouse, or long-press on touch), or use its "Move to…" menu. Both go
 * through the same Server Action as the stage control on the item page, so
 * every pipeline rule applies; stages a ticket can't move to are dimmed
 * while dragging and a refused move shows the reason.
 */
export function StageBoard({
  groups,
  showAllHref,
}: {
  groups: BoardGroupData[];
  showAllHref: string;
}) {
  const [state, addMove] = useOptimistic<BoardState, Move>(
    { groups, pending: [] },
    applyMove,
  );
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

  function move(item: BoardItem, to: ItemStatus) {
    if (to === item.status) return;
    const allowed = item.moves.find((candidate) => candidate.status === to);
    if (allowed && !allowed.ok) {
      toast.error(allowed.reason ?? `${item.key} can't move there.`);
      return;
    }
    const label = STATUS_META[to].label;
    startTransition(async () => {
      addMove({ key: item.key, to });
      actionStarted();
      try {
        const result = await moveItemAction({ key: item.key, to });
        if (result.ok) toast.success(`Moved ${item.key} to ${label}`);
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

  function endDrag() {
    if (!dragging.current) return;
    dragging.current = false;
    lastDropAt = Date.now();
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
    const to = event.over?.id as ItemStatus | undefined;
    if (item && to && (ITEM_STATUSES as readonly string[]).includes(to))
      move(item, to);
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
      collisionDetection={pointerWithin}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={endDrag}
      accessibility={{
        announcements: {
          onDragStart: ({ active: current }) =>
            `Picked up ${String(current.id)}.`,
          onDragOver: ({ active: current, over }) =>
            over
              ? `${String(current.id)} is over ${STATUS_META[over.id as ItemStatus].label}.`
              : `${String(current.id)} is no longer over a stage.`,
          onDragEnd: ({ active: current, over }) =>
            over
              ? `${String(current.id)} was dropped on ${STATUS_META[over.id as ItemStatus].label}.`
              : `${String(current.id)} was dropped.`,
          onDragCancel: ({ active: current }) =>
            `Dragging ${String(current.id)} was cancelled.`,
        },
        screenReaderInstructions: {
          draggable:
            "To move this ticket to another stage, use its Move to menu.",
        },
      }}
    >
      <div>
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
            {group.items.map((item) => (
              <DraggableRow
                key={item.id}
                item={item}
                pending={state.pending.includes(item.key)}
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

function DraggableRow({
  item,
  pending,
  onMove,
}: {
  item: BoardItem;
  pending: boolean;
  onMove: (to: ItemStatus) => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: item.key,
    disabled: pending,
  });
  // Only the pointer listeners: the row's link and menu stay the keyboard
  // path, so the row itself isn't made a focusable button.
  return (
    <ItemRow
      ref={setNodeRef}
      item={item}
      data-key={item.key}
      data-pending={pending ? "" : undefined}
      className={cn(
        "touch-manipulation",
        isDragging && "opacity-40",
        pending && "opacity-70",
      )}
      onClickCapture={(event) => {
        if (Date.now() - lastDropAt < 250) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onContextMenu={(event) => {
        // A long-press that starts a drag shouldn't also open the link menu.
        if (isDragging) event.preventDefault();
      }}
      {...listeners}
      menu={<MoveMenu item={item} disabled={pending} onMove={onMove} />}
    />
  );
}

function MoveMenu({
  item,
  disabled,
  onMove,
}: {
  item: BoardItem;
  disabled: boolean;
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
