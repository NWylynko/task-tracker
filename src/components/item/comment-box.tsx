"use client";

import { MoreHorizontalIcon, PencilIcon, TrashIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  addCommentAction,
  deleteCommentAction,
  editCommentAction,
} from "@/app/(app)/actions";
import { MarkdownEditor } from "@/components/markdown-editor";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAction } from "@/lib/use-action";

export function CommentBox({ itemKey }: { itemKey: string }) {
  const [body, setBody] = useState("");
  const [uploading, setUploading] = useState(false);
  const { pending, run } = useAction();

  async function submit() {
    if (body.trim() === "" || uploading) return;
    const result = await run(() => addCommentAction({ key: itemKey, body }));
    if (result) setBody("");
  }

  return (
    <div className="flex flex-col gap-2">
      <MarkdownEditor
        label="Comment"
        value={body}
        onChange={setBody}
        onSubmit={() => void submit()}
        rows={4}
        placeholder="Leave a comment… (⌘/Ctrl+Enter to send)"
        attachments
        onUploadingChange={setUploading}
      />
      <div className="flex justify-end">
        <Button
          size="sm"
          onClick={() => void submit()}
          disabled={pending || uploading || body.trim() === ""}
        >
          Comment
        </Button>
      </div>
    </div>
  );
}

/**
 * A comment in the history. `header` and `body` are rendered on the server;
 * the owner's own comments get an always-visible menu (touch has no hover).
 */
export function CommentCard({
  id,
  source,
  editable,
  header,
  body,
}: {
  id: string;
  source: string;
  editable: boolean;
  header: ReactNode;
  body: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [value, setValue] = useState(source);
  const [uploading, setUploading] = useState(false);
  const { pending, run } = useAction();

  return (
    <li className="rounded-lg border bg-card" data-testid="comment">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
        {header}
        {editable && !editing ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="-mr-1.5 size-6"
                aria-label="Comment actions"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => {
                  setValue(source);
                  setEditing(true);
                }}
              >
                <PencilIcon /> Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setConfirming(true);
                }}
              >
                <TrashIcon /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="px-3 py-2">
        {editing ? (
          <div className="flex flex-col gap-2">
            <MarkdownEditor
              label="Edit comment"
              value={value}
              onChange={setValue}
              onSubmit={() => void save()}
              onCancel={() => {
                setEditing(false);
              }}
              rows={4}
              autoFocus
              attachments
              onUploadingChange={setUploading}
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={pending || uploading || value.trim() === ""}
                onClick={() => void save()}
              >
                Save
              </Button>
            </div>
          </div>
        ) : (
          body
        )}
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears from the ticket. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                void run(() => deleteCommentAction(id), {
                  success: "Comment deleted",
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

  async function save() {
    if (value.trim() === "" || uploading) return;
    const result = await run(() => editCommentAction({ id, body: value }));
    if (result) setEditing(false);
  }
}
