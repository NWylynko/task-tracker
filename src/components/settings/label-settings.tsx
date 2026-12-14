"use client";

import { PlusIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import {
  createLabelAction,
  deleteLabelAction,
  updateLabelAction,
} from "@/app/(app)/actions";
import { LABEL_COLOR_CLASSES } from "@/lib/display";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { LABEL_COLORS, type LabelColor } from "@/lib/enums";
import { cn } from "@/lib/utils";
import { useAction } from "@/lib/use-action";

type Label = { name: string; color: LabelColor; items: number };

function ColorPicker({
  value,
  onChange,
}: {
  value: LabelColor;
  onChange: (color: LabelColor) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-8 shrink-0"
          aria-label={`Color: ${value}`}
        >
          <span
            className={cn("size-3 rounded-full", LABEL_COLOR_CLASSES[value])}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="grid w-auto grid-cols-5 gap-1.5 p-2"
        align="start"
      >
        {LABEL_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={color}
            className={cn(
              "flex size-7 items-center justify-center rounded-md hover:bg-muted",
              color === value && "ring-2 ring-ring",
            )}
            onClick={() => {
              onChange(color);
            }}
          >
            <span
              className={cn(
                "size-3.5 rounded-full",
                LABEL_COLOR_CLASSES[color],
              )}
            />
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function LabelRow({ label }: { label: Label }) {
  const [name, setName] = useState(label.name);
  const { pending, run } = useAction();
  return (
    <li className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0">
      <ColorPicker
        value={label.color}
        onChange={(color) =>
          void run(() => updateLabelAction({ name: label.name, color }))
        }
      />
      <Input
        value={name}
        aria-label={`Rename ${label.name}`}
        className="h-8"
        onChange={(event) => {
          setName(event.target.value);
        }}
        onBlur={() => {
          if (name.trim() && name !== label.name) {
            void run(
              () => updateLabelAction({ name: label.name, newName: name }),
              { success: "Label renamed" },
            );
          } else {
            setName(label.name);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {label.items} item{label.items === 1 ? "" : "s"}
      </span>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label={`Delete ${label.name}`}
            disabled={pending}
          >
            <TrashIcon className="size-4" />
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{label.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It&apos;s removed from {label.items} item
              {label.items === 1 ? "" : "s"}. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                void run(() => deleteLabelAction(label.name), {
                  success: "Label deleted",
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

export function LabelSettings({ labels }: { labels: Label[] }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<LabelColor>("gray");
  const { pending, run } = useAction();
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => createLabelAction({ name, color }), {
            success: (label) => `Created ${label.name}`,
          }).then((result) => {
            if (result) setName("");
          });
        }}
      >
        <ColorPicker value={color} onChange={setColor} />
        <Input
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          placeholder="New label"
          aria-label="New label name"
          className="h-8"
        />
        <Button
          type="submit"
          size="sm"
          className="gap-1"
          disabled={pending || name.trim() === ""}
        >
          <PlusIcon className="size-4" /> Add
        </Button>
      </form>
      {labels.length > 0 ? (
        <ul className="rounded-lg border">
          {labels.map((label) => (
            <LabelRow key={`${label.name}-${label.color}`} label={label} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          No labels yet. Labels are shared across all projects.
        </p>
      )}
    </div>
  );
}
