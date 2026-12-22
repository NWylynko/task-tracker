"use client";

import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
  type AttachmentKind,
} from "@/lib/attachment-types";
import { formatBytes, type AttachmentSettings } from "@/lib/uploads";

export type UploadedAttachment = {
  id: string;
  url: string;
  filename: string;
  kind: AttachmentKind;
  size: number;
};

/** A refusal to show the user as is. */
export class UploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadError";
  }
}

/** Checks a file before sending it; returns the refusal, or null. */
export function checkFile(
  file: File,
  settings: AttachmentSettings,
): string | null {
  const type = file.type.toLowerCase();
  if (!isAttachmentContentType(type)) {
    return `${file.name || "That file"} can't be attached: only PNG, JPEG, GIF and WebP images and MP4 and WebM videos can.`;
  }
  const kind = ATTACHMENT_TYPES[type].kind;
  const limit = settings.limits[kind];
  if (file.size > limit) {
    return `${file.name || "That file"} is ${formatBytes(file.size)}; ${kind}s can be up to ${formatBytes(limit)}.`;
  }
  if (file.size === 0) return `${file.name || "That file"} is empty.`;
  return null;
}

async function send(input: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(input, { ...init, credentials: "same-origin" });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new UploadError(
      "Couldn't reach the server. Check your connection and try again.",
    );
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON (a proxy's error page, say).
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "error" in body
        ? String(body.error)
        : `The upload failed (HTTP ${String(response.status)}).`;
    throw new UploadError(message);
  }
  return body;
}

/**
 * Uploads a file in chunks (see src/server/storage/upload-sessions.ts) and
 * returns the stored attachment. Reports progress from 0 to 1.
 */
export async function uploadFile(
  file: File,
  options: {
    /** Null while creating an item: createItem attaches the upload. */
    itemKey: string | null;
    signal?: AbortSignal;
    onProgress?: (fraction: number) => void;
  },
): Promise<UploadedAttachment> {
  const start = (await send("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...(options.itemKey === null ? {} : { key: options.itemKey }),
      filename: file.name || "pasted",
      contentType: file.type,
      size: file.size,
    }),
    signal: options.signal,
  })) as { uploadId: string; chunkSize: number };

  const target = `/api/uploads/${encodeURIComponent(start.uploadId)}`;
  try {
    let offset = 0;
    for (;;) {
      const chunk = file.slice(offset, offset + start.chunkSize);
      const result = (await send(`${target}?offset=${String(offset)}`, {
        method: "PUT",
        headers: {
          "content-type": "application/octet-stream",
          "x-chunk-length": String(chunk.size),
        },
        body: chunk,
        signal: options.signal,
      })) as
        | { done: false; received: number }
        | { done: true; attachment: UploadedAttachment };
      if (result.done) {
        options.onProgress?.(1);
        return result.attachment;
      }
      if (result.received !== offset + chunk.size) {
        throw new UploadError("The upload got out of step. Try again.");
      }
      offset = result.received;
      options.onProgress?.(offset / file.size);
    }
  } catch (error) {
    // Free the server's side straight away (it would time out anyway).
    void fetch(target, { method: "DELETE", credentials: "same-origin" }).catch(
      () => undefined,
    );
    throw error;
  }
}
