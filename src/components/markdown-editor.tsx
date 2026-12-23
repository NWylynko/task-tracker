"use client";

import { PaperclipIcon } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";
import {
  ACCEPT,
  useAttachmentUploads,
} from "@/components/attachments/use-attachment-uploads";
import { MarkdownPreview } from "@/components/markdown-preview";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

function hasFiles(event: DragEvent) {
  return event.dataTransfer.types.includes("Files");
}

/**
 * Markdown textarea with a Write/Preview toggle. ⌘/Ctrl+Enter submits.
 * With `attachments` (inside an AttachmentProvider, with storage on), files
 * can be pasted, dropped or picked with the Attach button.
 */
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
  attachments = false,
  onUploadingChange,
  onUploaded,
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
  /** Allow pasting, dropping and picking files (see AttachmentProvider). */
  attachments?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
  /** Called with each stored attachment's id. */
  onUploaded?: (id: string) => void;
}) {
  const [tab, setTab] = useState("write");
  const [dragging, setDragging] = useState(false);
  const id = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const uploads = useAttachmentUploads({
    enabled: attachments,
    onChange,
    textarea,
    onUploadingChange,
    onUploaded,
  });
  return (
    <Tabs value={tab} onValueChange={setTab} className={cn("gap-2", className)}>
      <div className="flex items-center gap-2">
        <TabsList className="h-7">
          <TabsTrigger value="write" className="px-2 text-xs">
            Write
          </TabsTrigger>
          <TabsTrigger value="preview" className="px-2 text-xs">
            Preview
          </TabsTrigger>
        </TabsList>
        {uploads.active ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground"
              onClick={() => picker.current?.click()}
            >
              <PaperclipIcon className="size-3.5" aria-hidden />
              Attach
            </Button>
            <input
              ref={picker}
              type="file"
              accept={ACCEPT}
              multiple
              hidden
              data-testid="attach-input"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                uploads.attach(files);
              }}
            />
          </>
        ) : null}
      </div>
      {/* Stays mounted behind the preview, so the cursor keeps its place. */}
      <TabsContent
        value="write"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Textarea
          ref={textarea}
          id={id}
          value={value}
          {...(uploads.active
            ? {
                onPaste: (event) => {
                  const files = [...event.clipboardData.files];
                  // Spreadsheets and documents put a picture of the
                  // selection next to its text: paste the text then.
                  if (
                    files.length === 0 ||
                    event.clipboardData.types.includes("text/plain")
                  )
                    return;
                  event.preventDefault();
                  uploads.attach(files);
                },
                onDragOver: (event) => {
                  if (!hasFiles(event)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                  setDragging(true);
                },
                onDragLeave: () => {
                  setDragging(false);
                },
                onDrop: (event) => {
                  setDragging(false);
                  const files = [...event.dataTransfer.files];
                  if (files.length === 0) return;
                  event.preventDefault();
                  uploads.attach(files);
                },
              }
            : {})}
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
          className={cn(
            "font-mono text-sm",
            dragging && "border-ring ring-3 ring-ring/50",
          )}
        />
        {uploads.uploads.length > 0 ? (
          <ul
            className="mt-1 flex flex-col gap-0.5 text-xs text-muted-foreground"
            data-testid="uploads"
          >
            {uploads.uploads.map((upload) => (
              <li key={upload.id} className="truncate">
                Uploading {upload.name}… {Math.round(upload.progress * 100)}%
              </li>
            ))}
          </ul>
        ) : null}
        <p className="sr-only" aria-live="polite">
          {uploads.announcement}
        </p>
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
