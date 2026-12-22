"use client";

import { useState } from "react";
import { updateItemAction } from "@/app/(app)/actions";
import { Input } from "@/components/ui/input";
import { useAction } from "@/lib/use-action";

export function TitleEditor({
  itemKey,
  title,
  revision,
}: {
  itemKey: string;
  title: string;
  revision: number;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const { pending, run } = useAction();

  async function save() {
    const next = value.trim();
    if (next === "" || next === title) {
      setValue(title);
      setEditing(false);
      return;
    }
    const result = await run(() =>
      updateItemAction({ key: itemKey, title: next, ifRevision: revision }),
    );
    if (result) setEditing(false);
  }

  if (editing) {
    return (
      <Input
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          }
          if (event.key === "Escape") {
            setValue(title);
            setEditing(false);
          }
        }}
        disabled={pending}
        autoFocus
        aria-label="Title"
        className="h-auto py-1 text-xl font-semibold md:text-xl"
      />
    );
  }
  return (
    <h1 className="text-xl font-semibold text-balance wrap-anywhere">
      <button
        type="button"
        className="w-full cursor-text rounded-md text-left hover:bg-muted/60"
        onClick={() => {
          setValue(title);
          setEditing(true);
        }}
        title="Click to edit"
      >
        {title}
      </button>
    </h1>
  );
}
