"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { ATTACHMENT_CONTENT_TYPES } from "@/lib/attachment-types";
import { checkFile, UploadError, uploadFile } from "@/lib/upload-client";
import type { AttachmentSettings } from "@/lib/uploads";

type AttachmentTarget = {
  /** Null in the create dialog: the item doesn't exist yet. */
  itemKey: string | null;
  settings: AttachmentSettings;
};

const AttachmentContext = createContext<AttachmentTarget | null>(null);

/**
 * Lets the markdown editors inside (the description, the comment box) attach
 * files to this item. Editors opt in with `attachments`.
 */
export function AttachmentProvider({
  itemKey,
  settings,
  children,
}: AttachmentTarget & { children: ReactNode }) {
  return (
    <AttachmentContext value={{ itemKey, settings }}>
      {children}
    </AttachmentContext>
  );
}

/** What the file picker offers (photos and videos on phones). */
export const ACCEPT = ATTACHMENT_CONTENT_TYPES.join(",");

function placeholderFor(name: string, existing: string): string {
  const base = `![Uploading ${name.replace(/[[\]]/g, "")}…]()`;
  if (!existing.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const numbered = `![Uploading ${name.replace(/[[\]]/g, "")} (${String(n)})…]()`;
    if (!existing.includes(numbered)) return numbered;
  }
}

/** Markdown for a stored attachment; alt text is the filename. */
function markdownFor(attachment: { filename: string; url: string }) {
  const alt = attachment.filename.replace(/[[\]\\]/g, "");
  return `![${alt}](${attachment.url})`;
}

/**
 * Paste, drop and pick uploads for a markdown textarea: each file gets a
 * placeholder at the cursor, replaced by its markdown once stored, or
 * removed (with a toast) if it's refused.
 */
export function useAttachmentUploads({
  enabled,
  onChange,
  textarea,
  onUploadingChange,
  onUploaded,
}: {
  enabled: boolean;
  onChange: (value: string) => void;
  textarea: RefObject<HTMLTextAreaElement | null>;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded?: (id: string) => void;
}) {
  const target = useContext(AttachmentContext);
  const active = enabled && target !== null && target.settings.enabled;
  const [uploads, setUploads] = useState<
    { id: number; name: string; progress: number }[]
  >([]);
  const [announcement, setAnnouncement] = useState("");
  const counter = useRef(0);

  // Browsers start the cursor before existing text; a picture goes after it
  // until the user moves the cursor.
  useEffect(() => {
    const element = textarea.current;
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [textarea]);

  // An editor that goes away (its dialog closed) can't take the result.
  const inFlight = useRef(new Set<AbortController>());
  useEffect(() => {
    const controllers = inFlight.current;
    return () => {
      for (const controller of controllers) controller.abort();
    };
  }, []);

  const uploading = uploads.length > 0;
  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [uploading, onUploadingChange]);

  /**
   * Sets the text and the cursor (or selection) together: on its own, new
   * text moves the cursor to the end. React renders it right away: a live
   * update it is already rendering would otherwise put the old text back
   * first, and the cursor with it.
   */
  function write(
    element: HTMLTextAreaElement,
    next: string,
    selectionStart: number,
    selectionEnd = selectionStart,
  ) {
    element.value = next;
    flushSync(() => {
      onChange(next);
    });
    element.setSelectionRange(selectionStart, selectionEnd);
  }

  function insertAtCursor(element: HTMLTextAreaElement, text: string) {
    const before = element.value.slice(0, element.selectionStart);
    const after = element.value.slice(element.selectionEnd);
    const lead = before === "" || before.endsWith("\n") ? "" : "\n";
    const trail = after.startsWith("\n") ? "" : "\n";
    const inserted = `${before}${lead}${text}`;
    // The cursor goes to the start of the next line.
    write(element, `${inserted}${trail}${after}`, inserted.length + 1);
  }

  function replace(
    element: HTMLTextAreaElement,
    placeholder: string,
    text: string,
  ) {
    const { value, selectionStart, selectionEnd } = element;
    const at = value.indexOf(placeholder);
    if (at === -1) return; // Deleted while uploading: leave it out.
    let end = at + placeholder.length;
    // Removing: take the line break we added with it.
    if (text === "" && value[end] === "\n") end += 1;
    // The cursor stays with the text around it; inside the placeholder, it
    // goes after what replaces it.
    const moved = (cursor: number) =>
      cursor <= at ? cursor : at + text.length + Math.max(0, cursor - end);
    write(
      element,
      value.slice(0, at) + text + value.slice(end),
      moved(selectionStart),
      moved(selectionEnd),
    );
  }

  async function uploadOne(file: File) {
    // Kept for the whole upload: a closed dialog still has to take the
    // placeholder out of its draft.
    const element = textarea.current;
    if (!target || !element) return;
    const refusal = checkFile(file, target.settings);
    if (refusal) {
      toast.error(refusal);
      return;
    }
    const id = (counter.current += 1);
    const name = file.name || "pasted file";
    const placeholder = placeholderFor(name, element.value);
    insertAtCursor(element, placeholder);
    setUploads((all) => [...all, { id, name, progress: 0 }]);
    setAnnouncement(`Uploading ${name}`);
    const controller = new AbortController();
    inFlight.current.add(controller);
    try {
      const attachment = await uploadFile(file, {
        itemKey: target.itemKey,
        signal: controller.signal,
        onProgress: (progress) => {
          setUploads((all) =>
            all.map((upload) =>
              upload.id === id ? { ...upload, progress } : upload,
            ),
          );
        },
      });
      onUploaded?.(attachment.id);
      replace(element, placeholder, markdownFor(attachment));
      setAnnouncement(`Attached ${attachment.filename}`);
    } catch (error) {
      replace(element, placeholder, "");
      if (controller.signal.aborted) return;
      const message =
        error instanceof UploadError
          ? error.message
          : `Couldn't upload ${name}. Try again.`;
      toast.error(message);
      setAnnouncement(message);
    } finally {
      inFlight.current.delete(controller);
      setUploads((all) => all.filter((upload) => upload.id !== id));
    }
  }

  function attach(files: Iterable<File>) {
    for (const file of files) void uploadOne(file);
  }

  return { active, attach, uploads, announcement };
}
