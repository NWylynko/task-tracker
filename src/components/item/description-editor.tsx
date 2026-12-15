"use client";

import { PencilIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { updateItemAction } from "@/app/(app)/actions";
import { MarkdownEditor } from "@/components/markdown-editor";
import { Button } from "@/components/ui/button";
import { useAction } from "@/lib/use-action";

/** Shows the server-rendered description; swaps to an editor on demand. */
export function DescriptionEditor({
  itemKey,
  source,
  revision,
  children,
}: {
  itemKey: string;
  source: string;
  revision: number;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(source);
  const [uploading, setUploading] = useState(false);
  const { pending, run } = useAction();

  async function save() {
    if (uploading) return;
    if (value === source) {
      setEditing(false);
      return;
    }
    const result = await run(
      () =>
        updateItemAction({
          key: itemKey,
          description: value,
          ifRevision: revision,
        }),
      { success: "Description saved" },
    );
    if (result) setEditing(false);
  }

  if (editing) {
    return (
      <div className="flex flex-col gap-2">
        <MarkdownEditor
          label="Description"
          value={value}
          onChange={setValue}
          onSubmit={() => void save()}
          onCancel={() => {
            setEditing(false);
          }}
          rows={14}
          autoFocus
          placeholder="Describe the problem or the work. Markdown supported."
          attachments
          onUploadingChange={setUploading}
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setValue(source);
              setEditing(false);
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => void save()}
            disabled={pending || uploading}
          >
            Save
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="group relative">
      {source.trim() === "" ? (
        <button
          type="button"
          className="w-full rounded-md border border-dashed px-3 py-4 text-left text-sm text-muted-foreground hover:bg-muted/50"
          onClick={() => {
            setValue(source);
            setEditing(true);
          }}
        >
          Add a description…
        </button>
      ) : (
        <>
          {children}
          <Button
            variant="ghost"
            size="icon"
            className="absolute -top-1 right-0 size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
            onClick={() => {
              setValue(source);
              setEditing(true);
            }}
            aria-label="Edit description"
          >
            <PencilIcon className="size-3.5" />
          </Button>
        </>
      )}
    </div>
  );
}
