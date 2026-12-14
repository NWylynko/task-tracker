"use client";

import { useId, useState } from "react";
import { MarkdownPreview } from "@/components/markdown-preview";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** Markdown textarea with a Write/Preview toggle. ⌘/Ctrl+Enter submits. */
export function MarkdownEditor({
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  rows = 6,
  autoFocus = false,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  label: string;
  className?: string;
}) {
  const [tab, setTab] = useState("write");
  const id = useId();
  return (
    <Tabs value={tab} onValueChange={setTab} className={cn("gap-2", className)}>
      <TabsList className="h-7">
        <TabsTrigger value="write" className="px-2 text-xs">
          Write
        </TabsTrigger>
        <TabsTrigger value="preview" className="px-2 text-xs">
          Preview
        </TabsTrigger>
      </TabsList>
      <TabsContent value="write">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Textarea
          id={id}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              onSubmit
            ) {
              event.preventDefault();
              onSubmit();
            }
            if (event.key === "Escape" && onCancel) {
              event.preventDefault();
              onCancel();
            }
          }}
          placeholder={placeholder}
          rows={rows}
          autoFocus={autoFocus}
          className="font-mono text-sm"
        />
      </TabsContent>
      <TabsContent
        value="preview"
        className="min-h-24 rounded-md border px-3 py-2"
      >
        <MarkdownPreview source={value} />
      </TabsContent>
    </Tabs>
  );
}
