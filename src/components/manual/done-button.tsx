"use client";

import { CheckIcon } from "lucide-react";
import { moveItemAction } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/use-action";

/** Marks a manual task done: it moves to Live, which unblocks what waited. */
export function DoneButton({ itemKey }: { itemKey: string }) {
  const { pending, run } = useAction();
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-7 gap-1"
      aria-label={`Done: ${itemKey}`}
      disabled={pending}
      onClick={() =>
        void run(() => moveItemAction({ key: itemKey, to: "live" }), {
          success: `${itemKey} is done`,
        })
      }
    >
      <CheckIcon className="size-3.5" /> Done
    </Button>
  );
}
