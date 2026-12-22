import "server-only";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
} from "@/lib/attachment-types";
import { UPLOAD_CHUNK_BYTES, formatBytes } from "@/lib/uploads";
import { db } from "@/server/db/client";
import type { Actor } from "@/server/domain/actor";
import {
  attachmentLimits,
  checkAttachmentTarget,
  createAttachment,
  type AttachmentView,
} from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { itemKeySchema } from "@/server/domain/inputs";
import { parseInput } from "@/server/domain/mutation";
import { objectStore } from "@/server/storage/object-store";

/**
 * Uploads from the web app arrive in chunks of at most UPLOAD_CHUNK_BYTES,
 * one request each, and are fed into a single stream that createAttachment
 * sends on to S3 as it goes.
 *
 * Why not one request per file: while proxy.ts runs (it matches every
 * path), Next.js copies the whole request body into memory before the route
 * sees it, and cuts it off silently past `proxyClientMaxBodySize` (10 MB by
 * default). Cloudflare also refuses bodies over 100 MB on most plans. Small
 * chunks keep memory bounded (one chunk plus the S3 part buffers per
 * upload) without touching the proxy.
 *
 * Sessions live in this process's memory: the app runs as one replica, and
 * an interrupted upload simply has to be started again.
 */

/** An upload with no chunk for this long is abandoned. */
const IDLE_MS = 60_000;
/** At most this many uploads in flight at once (bounds memory). */
const MAX_SESSIONS = 6;

type Uploaded = AttachmentView & { key: string | null };

type Session = {
  id: string;
  size: number;
  received: number;
  busy: boolean;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  /** Settles when createAttachment finishes (or fails). */
  result: Promise<Uploaded>;
  timer: ReturnType<typeof setTimeout> | undefined;
};

const globalForUploads = globalThis as unknown as {
  __trackerUploads?: Map<string, Session>;
};

function sessions(): Map<string, Session> {
  globalForUploads.__trackerUploads ??= new Map();
  return globalForUploads.__trackerUploads;
}

function expired(): DomainError {
  return new DomainError(
    "not_found",
    "That upload was canceled or timed out.",
    { hint: "Attach the file again." },
  );
}

function end(session: Session, reason: unknown) {
  clearTimeout(session.timer);
  sessions().delete(session.id);
  session.writer.abort(reason).catch(() => undefined);
}

function keepAlive(session: Session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    end(session, expired());
  }, IDLE_MS);
  session.timer.unref();
}

export const startUploadInput = z.object({
  /** Left out by the create dialog, whose item doesn't exist yet. */
  key: itemKeySchema.optional(),
  filename: z.string().max(1_000),
  contentType: z.string().max(200),
  size: z.number().int().positive(),
  commentId: z.uuid().optional(),
});

/**
 * Checks what can be checked up front (storage on, item exists if one is
 * named, type and size within limits) and opens an upload. The bytes follow
 * in chunks.
 */
export async function startUpload(
  actor: Actor,
  raw: unknown,
): Promise<{ uploadId: string; chunkSize: number }> {
  const input = parseInput(startUploadInput, raw);
  if (!objectStore()) {
    throw new DomainError(
      "unavailable",
      "Attachments are turned off on this server.",
      {
        hint: "The owner enables them by setting the S3_* variables (see .env.example).",
      },
    );
  }
  const contentType = input.contentType.split(";")[0]?.trim().toLowerCase();
  if (!contentType || !isAttachmentContentType(contentType)) {
    throw new DomainError(
      "invalid",
      "Only PNG, JPEG, GIF and WebP images and MP4 and WebM videos can be attached.",
    );
  }
  const kind = ATTACHMENT_TYPES[contentType].kind;
  const limit = attachmentLimits()[kind];
  if (input.size > limit) {
    throw new DomainError(
      "invalid",
      `That ${kind} is larger than the ${formatBytes(limit)} limit for ${kind}s.`,
      { hint: "Compress or trim it, then try again." },
    );
  }
  await checkAttachmentTarget(db(), actor, input);
  if (sessions().size >= MAX_SESSIONS) {
    throw new DomainError("conflict", "Too many uploads are running.", {
      hint: "Wait for one to finish, then try again.",
    });
  }

  const pipe = new TransformStream<Uint8Array, Uint8Array>();
  const result = createAttachment(actor, {
    ...(input.key ? { key: input.key } : {}),
    filename: input.filename,
    contentType,
    size: input.size,
    ...(input.commentId ? { commentId: input.commentId } : {}),
    body: pipe.readable,
  });
  // Observed through putChunk; never an unhandled rejection.
  result.catch(() => undefined);

  const session: Session = {
    id: uuidv7(),
    size: input.size,
    received: 0,
    busy: false,
    writer: pipe.writable.getWriter(),
    result,
    timer: undefined,
  };
  sessions().set(session.id, session);
  keepAlive(session);
  return { uploadId: session.id, chunkSize: UPLOAD_CHUNK_BYTES };
}

/** The error createAttachment failed with, or `fallback` if it didn't. */
async function failure(session: Session, fallback: unknown): Promise<unknown> {
  const settled = await Promise.race([
    session.result.then(
      () => undefined,
      (error: unknown) => error,
    ),
    new Promise<undefined>((resolve) => setTimeout(resolve, 5_000)),
  ]);
  return settled ?? fallback;
}

export type ChunkResult =
  { done: false; received: number } | { done: true; attachment: Uploaded };

/**
 * Appends one chunk at `offset`. `length` is the chunk's size as the client
 * sent it: a body that arrives shorter or longer (cut off on the way) ends
 * the upload instead of storing a damaged file. The last chunk returns the
 * stored attachment.
 */
export async function putChunk(
  uploadId: string,
  offset: number,
  length: number,
  body: ReadableStream<Uint8Array> | null,
): Promise<ChunkResult> {
  const session = sessions().get(uploadId);
  if (!session) {
    await body?.cancel().catch(() => undefined);
    throw expired();
  }
  if (session.busy) {
    await body?.cancel().catch(() => undefined);
    throw new DomainError("conflict", "A chunk of this upload is in flight.", {
      hint: "Send chunks one at a time.",
    });
  }
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset !== session.received ||
    length < 1 ||
    length > UPLOAD_CHUNK_BYTES ||
    offset + length > session.size
  ) {
    await body?.cancel().catch(() => undefined);
    const error = new DomainError(
      "invalid",
      "The upload's chunks arrived out of order.",
      { hint: "Attach the file again." },
    );
    end(session, error);
    throw error;
  }

  session.busy = true;
  keepAlive(session);
  // Resolves only if createAttachment finishes before the last byte, which
  // means it failed; it rejects with that failure.
  const early = session.result.then(() => {
    throw new Error("the upload finished before its last chunk");
  });
  early.catch(() => undefined);

  let got = 0;
  try {
    if (body) {
      const reader = body.getReader();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          got += next.value.length;
          if (got > length) throw new Error("chunk longer than declared");
          await Promise.race([session.writer.write(next.value), early]);
          keepAlive(session);
        }
      } finally {
        reader.releaseLock();
      }
    }
    if (got !== length) throw new Error("chunk shorter than declared");
  } catch (error) {
    // Ending the stream lets createAttachment settle; if it had already
    // refused the file (wrong type, too large), that refusal is the answer.
    end(session, error);
    const reason = await failure(session, error);
    await body?.cancel().catch(() => undefined);
    if (reason instanceof DomainError) throw reason;
    throw new DomainError("invalid", "The upload was interrupted.", {
      hint: "Attach the file again.",
    });
  } finally {
    session.busy = false;
  }

  session.received += got;
  if (session.received < session.size) {
    return { done: false, received: session.received };
  }

  clearTimeout(session.timer);
  sessions().delete(session.id);
  await session.writer.close().catch(() => undefined);
  return { done: true, attachment: await session.result };
}

/** Abandons an upload (the user canceled, or the client gave up). */
export function cancelUpload(uploadId: string): void {
  const session = sessions().get(uploadId);
  if (session) end(session, expired());
}

/** For tests: how many uploads are open. */
export function openUploads(): number {
  return sessions().size;
}
