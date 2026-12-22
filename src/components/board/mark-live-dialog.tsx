"use client";

import { useState } from "react";
import { toast } from "sonner";
import { markLiveAction } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAction } from "@/lib/use-action";

const count = (n: number) => `${String(n)} ticket${n === 1 ? "" : "s"}`;

/** Moves the tickets that were just deployed to Live, all or a selection. */
export function MarkLiveDialog({
  items,
}: {
  items: { key: string; title: string }[];
}) {
  const { pending, run } = useAction();
  const [open, setOpen] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const chosen = items.filter((item) => !skipped.includes(item.key));

  async function markLive() {
    const result = await run(() =>
      markLiveAction({ keys: chosen.map((item) => item.key) }),
    );
    if (!result) return;
    setOpen(false);
    if (result.moved.length > 0) {
      toast.success(`Moved ${count(result.moved.length)} to Live`);
    }
    for (const { reason } of result.failed) toast.error(reason);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSkipped([]);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-7">
          Mark live…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark as live</DialogTitle>
          <DialogDescription>
            Tick the tickets that are deployed. Each moves to Live and its claim
            is released.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {items.map((item) => (
            <li key={item.key}>
              <label className="flex items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-muted/50">
                <Checkbox
                  checked={!skipped.includes(item.key)}
                  onCheckedChange={(checked) => {
                    setSkipped((keys) =>
                      checked === true
                        ? keys.filter((key) => key !== item.key)
                        : [...keys, item.key],
                    );
                  }}
                />
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {item.key}
                </span>
                <span className="min-w-0 truncate">{item.title}</span>
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button
            disabled={pending || chosen.length === 0}
            onClick={() => void markLive()}
          >
            Mark {count(chosen.length)} live
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
