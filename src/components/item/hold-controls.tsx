"use client";

import {
  MoreHorizontalIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { holdItemAction, liftHoldAction } from "@/app/(app)/actions";
import { ItemPicker } from "@/components/item-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { HoldKind } from "@/lib/enums";
import { useAction } from "@/lib/use-action";

const COPY: Record<
  HoldKind,
  { title: string; description: string; verb: string }
> = {
  parked: {
    title: "Park",
    description:
      "Set it aside for now. It keeps its stage, drops out of the board and can't move until you lift the hold.",
    verb: "Park",
  },
  canceled: {
    title: "Cancel",
    description:
      "Won't be done. It keeps its stage, drops out of the board and can't move unless the cancel is lifted.",
    verb: "Cancel item",
  },
};

/** The "…" menu on an item: park or cancel it. */
export function HoldMenu({ itemKey }: { itemKey: string }) {
  const [kind, setKind] = useState<HoldKind | null>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="size-8"
            aria-label="More actions"
          >
            <MoreHorizontalIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              setKind("parked");
            }}
          >
            <PauseCircleIcon /> Park…
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setKind("canceled");
            }}
          >
            <XCircleIcon /> Cancel…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {kind ? (
        <HoldDialog
          itemKey={itemKey}
          kind={kind}
          onClose={() => {
            setKind(null);
          }}
        />
      ) : null}
    </>
  );
}

function HoldDialog({
  itemKey,
  kind,
  onClose,
}: {
  itemKey: string;
  kind: HoldKind;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [duplicateOf, setDuplicateOf] = useState<string | null>(null);
  const { pending, run } = useAction();
  const copy = COPY[kind];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () =>
                holdItemAction({
                  key: itemKey,
                  kind,
                  reason:
                    reason.trim() ||
                    (duplicateOf ? `Duplicate of ${duplicateOf}` : ""),
                  ...(duplicateOf ? { duplicateOf } : {}),
                }),
              {
                success:
                  kind === "parked"
                    ? `Parked ${itemKey}`
                    : `Canceled ${itemKey}`,
              },
            ).then((result) => {
              if (result) onClose();
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {copy.title} {itemKey}
            </DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="hold-reason">Reason</FieldLabel>
              <Input
                id="hold-reason"
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                }}
                placeholder={
                  kind === "parked"
                    ? "Waiting on the API redesign"
                    : "No longer needed"
                }
                autoFocus
              />
            </Field>
            {kind === "canceled" ? (
              <Field>
                <FieldLabel>Duplicate of</FieldLabel>
                <div className="flex items-center gap-2">
                  <ItemPicker
                    exclude={[itemKey]}
                    onPick={setDuplicateOf}
                    trigger={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="font-mono"
                      >
                        {duplicateOf ?? "Pick a ticket…"}
                      </Button>
                    }
                  />
                  {duplicateOf ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setDuplicateOf(null);
                      }}
                    >
                      Clear
                    </Button>
                  ) : null}
                </div>
                <FieldDescription>
                  Optional. Links the two tickets as duplicates.
                </FieldDescription>
              </Field>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button
              type="submit"
              variant={kind === "canceled" ? "destructive" : "default"}
              disabled={pending || (reason.trim() === "" && !duplicateOf)}
            >
              {copy.verb}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LiftHoldButton({
  itemKey,
  kind,
}: {
  itemKey: string;
  kind: HoldKind;
}) {
  const { pending, run } = useAction();
  return (
    <Button
      size="sm"
      variant="outline"
      className="gap-1.5"
      disabled={pending}
      onClick={() =>
        void run(() => liftHoldAction({ key: itemKey }), {
          success: kind === "parked" ? "Unparked" : "Cancel lifted",
        })
      }
    >
      <PlayCircleIcon className="size-4" />
      {kind === "parked" ? "Unpark" : "Lift cancel"}
    </Button>
  );
}
