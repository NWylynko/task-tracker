import "server-only";
import { and, eq, gte, not, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
} from "@/lib/attachment-types";
import { UPLOAD_CHUNK_BYTES, formatBytes } from "@/lib/uploads";
import { db } from "@/server/db/client";
import { uploadSessions } from "@/server/db/schema";
import type { Actor } from "@/server/domain/actor";
import {
  attachmentLimits,
  checkAttachmentTarget,
  checkContents,
  createAttachment,
  requireStore,
  type AttachmentView,
} from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { itemKeySchema } from "@/server/domain/inputs";
import { parseInput } from "@/server/domain/mutation";
import { logger } from "@/server/logger";
import { piecesOf, streamOf, toStream } from "@/server/storage/streams";
import { SNIFF_BYTES } from "@/server/storage/sniff";
import { objectStore, type ObjectStore } from "@/server/storage/object-store";

/**
 * Uploads arrive in chunks of at most UPLOAD_CHUNK_BYTES, one request each,
 * from the web app and from agents (PUT /mcp).
 *
 * Why not one request per file: while proxy.ts runs (it matches every
 * path), Next.js copies the whole request body into memory before the route
 * sees it, and cuts it off silently past `proxyClientMaxBodySize` (10 MB by
 * default). Cloudflare also refuses bodies over 100 MB on most plans.
 *
 * Any copy of the app may get any chunk (TT-42), so nothing about an upload
 * is kept in memory: its state is a row in `upload_sessions`, and the chunks
 * wait in storage under `uploads/<id>/<n>` until the last one comes. The copy
 * that gets that one feeds them all to createAttachment as a single stream.
 * However an upload ends, its chunks and its row are removed: right away, or
 * by the next sweep of any copy when the one handling it went away.
 */

/** An upload with no chunk for this long is abandoned. */
const IDLE_MS = 60_000;
/** While a chunk is being handled, its upload is kept alive this often. */
const HEARTBEAT_MS = 15_000;
/** At most this many uploads in flight at once (bounds memory). */
const MAX_SESSIONS = 6;

type Uploaded = AttachmentView & { key: string | null };
type Session = typeof uploadSessions.$inferSelect;

const alive = sql`${uploadSessions.touchedAt} > now() - make_interval(secs => ${IDLE_MS / 1000})`;

function expired(): DomainError {
  return new DomainError(
    "not_found",
    "That upload was canceled or timed out.",
    { hint: "Attach the file again." },
  );
}

const chunkKey = (id: string, index: number) =>
  `uploads/${id}/${String(index)}`;

/**
 * Ends an upload, whichever copy is handling it: marks it dead, so that no
 * chunk is accepted any more, then removes its chunks and its row. If that
 * fails halfway, a sweep tries again.
 */
async function discard(id: string): Promise<void> {
  const [session] = await db()
    .update(uploadSessions)
    .set({ touchedAt: new Date(0) })
    .where(eq(uploadSessions.id, id))
    .returning({ parts: uploadSessions.parts });
  if (!session) return;
  const store = objectStore();
  if (!store) return;
  try {
    // One more than recorded: a copy may have stopped between the two.
    for (let index = 0; index <= session.parts; index++)
      await store.delete(chunkKey(id, index));
    await db().delete(uploadSessions).where(eq(uploadSessions.id, id));
  } catch (error) {
    logger.warn({ err: error, upload: id }, "could not remove an upload");
  }
}

/** Removes uploads that went idle, or whose copy of the app went away. */
export async function sweepUploads(): Promise<void> {
  const dead = await db()
    .select({ id: uploadSessions.id })
    .from(uploadSessions)
    .where(not(alive));
  for (const { id } of dead) await discard(id);
}

let sweep: ReturnType<typeof setTimeout> | undefined;

/** Sweeps once this copy's latest upload could have gone idle. */
function sweepLater() {
  clearTimeout(sweep);
  sweep = setTimeout(() => {
    sweepUploads().catch((error: unknown) => {
      logger.warn({ err: error }, "could not sweep idle uploads");
    });
  }, IDLE_MS + 1_000);
  sweep.unref();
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
  await sweepUploads();
  if ((await openUploads()) >= MAX_SESSIONS) {
    throw new DomainError("conflict", "Too many uploads are running.", {
      hint: "Wait for one to finish, then try again.",
    });
  }
  const id = uuidv7();
  await db()
    .insert(uploadSessions)
    .values({
      id,
      actor,
      itemKey: input.key ?? null,
      commentId: input.commentId ?? null,
      filename: input.filename,
      contentType,
      size: input.size,
    });
  sweepLater();
  return { uploadId: id, chunkSize: UPLOAD_CHUNK_BYTES };
}

export type ChunkResult =
  { done: false; received: number } | { done: true; attachment: Uploaded };

/** Takes the upload for one chunk, or says why it can't be taken. */
async function claim(
  id: string,
  offset: number,
  length: number,
): Promise<Session> {
  if (!z.uuid().safeParse(id).success) throw expired();
  const fits =
    Number.isSafeInteger(offset) &&
    Number.isSafeInteger(length) &&
    offset >= 0 &&
    length >= 1 &&
    length <= UPLOAD_CHUNK_BYTES;
  if (fits) {
    const [session] = await db()
      .update(uploadSessions)
      .set({ busy: true, touchedAt: sql`now()` })
      .where(
        and(
          eq(uploadSessions.id, id),
          eq(uploadSessions.busy, false),
          eq(uploadSessions.received, offset),
          gte(uploadSessions.size, offset + length),
          alive,
        ),
      )
      .returning();
    if (session) return session;
  }
  const [session] = await db()
    .select({ busy: uploadSessions.busy })
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, id), alive));
  if (!session) throw expired();
  if (session.busy) {
    throw new DomainError("conflict", "A chunk of this upload is in flight.", {
      hint: "Send chunks one at a time.",
    });
  }
  await discard(id);
  throw new DomainError(
    "invalid",
    "The upload's chunks arrived out of order.",
    { hint: "Attach the file again." },
  );
}

/** Keeps an upload from going idle; false when it has been ended. */
async function touch(id: string): Promise<boolean> {
  const rows = await db()
    .update(uploadSessions)
    .set({ touchedAt: sql`now()` })
    .where(and(eq(uploadSessions.id, id), alive))
    .returning({ id: uploadSessions.id });
  return rows.length === 1;
}

/** The whole chunk; refused when it isn't as long as the client said. */
async function readChunk(
  body: ReadableStream<Uint8Array> | null,
  length: number,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let got = 0;
  try {
    if (body) {
      for await (const piece of piecesOf(body)) {
        if (got + piece.length > length) throw new Error("too long");
        bytes.set(piece, got);
        got += piece.length;
      }
    }
    if (got !== length) throw new Error("too short");
  } catch {
    throw new DomainError("invalid", "The upload was interrupted.", {
      hint: "Attach the file again.",
    });
  }
  return bytes;
}

/** The stored chunks, then the last one. Stops when the upload is ended. */
async function* wholeFile(
  store: ObjectStore,
  session: Session,
  last: Uint8Array,
): AsyncGenerator<Uint8Array> {
  for (let index = 0; index < session.parts; index++) {
    if (!(await touch(session.id))) throw expired();
    const part = await store.get(chunkKey(session.id, index));
    if (!part) throw new Error(`upload chunk ${String(index)} is missing`);
    yield* piecesOf(part);
  }
  if (!(await touch(session.id))) throw expired();
  yield last;
}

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
  let session: Session;
  try {
    session = await claim(uploadId, offset, length);
  } catch (error) {
    await body?.cancel().catch(() => undefined);
    throw error;
  }
  const heartbeat = setInterval(() => {
    touch(session.id).catch(() => undefined);
  }, HEARTBEAT_MS);
  try {
    const store = requireStore();
    const bytes = await readChunk(body, length);
    // Refused now rather than after the last chunk, when there's enough of it.
    if (offset === 0 && bytes.length >= SNIFF_BYTES)
      checkContents(bytes.subarray(0, SNIFF_BYTES), session.contentType);

    const received = offset + length;
    if (received < session.size) {
      const key = chunkKey(session.id, session.parts);
      await store.put(key, toStream(bytes), "application/octet-stream");
      const [saved] = await db()
        .update(uploadSessions)
        .set({
          busy: false,
          received,
          parts: session.parts + 1,
          touchedAt: sql`now()`,
        })
        .where(and(eq(uploadSessions.id, session.id), alive))
        .returning({ id: uploadSessions.id });
      if (!saved) {
        // Canceled meanwhile, perhaps before this chunk was stored.
        await store.delete(key);
        throw expired();
      }
      sweepLater();
      return { done: false, received };
    }

    const attachment = await createAttachment(session.actor, {
      ...(session.itemKey ? { key: session.itemKey } : {}),
      filename: session.filename,
      contentType: session.contentType,
      size: session.size,
      ...(session.commentId ? { commentId: session.commentId } : {}),
      body: streamOf(wholeFile(store, session, bytes)),
    });
    await discard(session.id);
    return { done: true, attachment };
  } catch (error) {
    await discard(session.id);
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

/** Abandons an upload (the user canceled, or the client gave up). */
export async function cancelUpload(uploadId: string): Promise<void> {
  if (z.uuid().safeParse(uploadId).success) await discard(uploadId);
}

/** How many uploads are open. */
export async function openUploads(): Promise<number> {
  return db().$count(uploadSessions, alive);
}
