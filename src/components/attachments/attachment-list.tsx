"use client";

import { FilmIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { deleteAttachmentAction } from "@/app/(app)/actions";
import { RelativeTime } from "@/components/item-meta";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { AttachmentKind } from "@/lib/attachment-types";
import { formatBytes } from "@/lib/uploads";
import { useAction } from "@/lib/use-action";

export type AttachmentRow = {
  id: string;
  url: string;
  filename: string;
  kind: AttachmentKind;
  size: number;
  uploadedBy: string;
  createdAt: Date;
};

/**
 * The item's attachments, newest last. Only the owner uses the web app, so
 * every row has a delete button; deleteAttachment refuses anyone else.
 */
export function AttachmentList({
  attachments,
}: {
  attachments: AttachmentRow[];
}) {
  const [confirming, setConfirming] = useState<AttachmentRow | null>(null);
  const { pending, run } = useAction();

  return (
    <>
      <ul
        className="flex flex-col"
        aria-label="Attachments"
        data-testid="attachments"
      >
        {attachments.map((attachment) => (
          <li
            key={attachment.id}
            className="flex items-center gap-3 rounded-md px-1 py-1.5 text-sm hover:bg-muted/50"
          >
            {attachment.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={attachment.url}
                alt=""
                loading="lazy"
                decoding="async"
                className="size-10 shrink-0 rounded border object-cover"
              />
            ) : (
              <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted">
                <FilmIcon
                  className="size-4 text-muted-foreground"
                  role="img"
                  aria-label="Video"
                />
              </span>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <a
                href={attachment.url}
                target="_blank"
                rel="noopener"
                className="truncate hover:underline"
                title={attachment.filename}
              >
                {attachment.filename}
              </a>
              <span className="truncate text-xs text-muted-foreground">
                {formatBytes(attachment.size)} · {attachment.uploadedBy} ·{" "}
                <RelativeTime date={attachment.createdAt} />
              </span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground"
              aria-label={`Delete ${attachment.filename}`}
              disabled={pending}
              onClick={() => {
                setConfirming(attachment);
              }}
            >
              <TrashIcon className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirming?.filename}?</AlertDialogTitle>
            <AlertDialogDescription>
              The file is removed from storage. Descriptions and comments that
              show it will show a broken image instead. This can&apos;t be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = confirming;
                if (!target) return;
                void run(() => deleteAttachmentAction(target.id), {
                  success: "Attachment deleted",
                });
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
