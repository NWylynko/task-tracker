import { and, asc, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
  type AttachmentContentType,
  type AttachmentKind,
} from "@/lib/attachment-types";
import type { AttachmentSettings } from "@/lib/uploads";
import { db, type Executor } from "@/server/db/client";
import { attachments, comments, items, projects } from "@/server/db/schema";
import { env } from "@/server/env";
import { logger } from "@/server/logger";
import { objectStore, type ObjectStore } from "@/server/storage/object-store";
import { SNIFF_BYTES, sniffContentType } from "@/server/storage/sniff";
import {
  TooLargeError,
  limitBytes,
  peek,
  toStream,
} from "@/server/storage/streams";
import { actorConnectionId, type Actor } from "./actor";
import { recordActivity } from "./activity";
import { DomainError, notFound } from "./errors";
import { itemKeySchema } from "./inputs";
import { findItemId, touchItem } from "./item-store";
import { mutation, parseInput } from "./mutation";
import {
  assertMayUploadPending,
  sweepAbandonedUploads,
} from "./pending-uploads";

export type AttachmentView = {
  id: string;
  /** Where the app serves it (behind Cloudflare Access). */
  url: string;
  filename: string;
  contentType: AttachmentContentType;
  kind: AttachmentKind;
  size: number;
  commentId: string | null;
  uploadedBy: { kind: "owner" | "agent"; name: string };
  createdAt: Date;
};

type AttachmentRow = typeof attachments.$inferSelect;

export function attachmentUrl(id: string) {
  return `/attachments/${id}`;
}

function view(row: AttachmentRow): AttachmentView {
  const contentType = row.contentType as AttachmentContentType;
  return {
    id: row.id,
    url: attachmentUrl(row.id),
    filename: row.filename,
    contentType,
    kind: ATTACHMENT_TYPES[contentType].kind,
    size: row.size,
    commentId: row.commentId,
    uploadedBy: { kind: row.uploaderKind, name: row.uploaderName },
    createdAt: row.createdAt,
  };
}

const MEGABYTE = 1024 * 1024;

/** Upload limits in bytes, from ATTACHMENT_MAX_IMAGE_MB / _VIDEO_MB. */
export function attachmentLimits(): Record<AttachmentKind, number> {
  const config = env();
  return {
    image: Math.floor(config.ATTACHMENT_MAX_IMAGE_MB * MEGABYTE),
    video: Math.floor(config.ATTACHMENT_MAX_VIDEO_MB * MEGABYTE),
  };
}

/** What the web app's editors need to know; read per request. */
export function attachmentSettings(): AttachmentSettings {
  return { enabled: objectStore() !== null, limits: attachmentLimits() };
}

export function formatSize(bytes: number) {
  if (bytes < MEGABYTE) return `${String(Math.round(bytes / 1024))} KB`;
  return `${String(Math.round((bytes / MEGABYTE) * 10) / 10)} MB`;
}

const ALIASES: Record<string, AttachmentContentType> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
};

/** Declared types we ignore in favour of the sniffed one. */
export const UNSPECIFIC = new Set(["", "application/octet-stream"]);

export function normaliseDeclared(raw: string | undefined): string {
  const base = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return ALIASES[base] ?? base;
}

const EXTRA_EXTENSIONS: Partial<Record<AttachmentContentType, string[]>> = {
  "image/jpeg": ["jpeg"],
  "video/mp4": ["m4v"],
};

/**
 * A display name safe to put in a header and to save to disk: no path,
 * no control characters, at most 200 characters, and an extension that
 * matches the content type (so "x.html" served as PNG saves as "x.html.png").
 */
export function sanitiseFilename(
  raw: string,
  contentType: AttachmentContentType,
): string {
  const extension = ATTACHMENT_TYPES[contentType].extension;
  const base =
    raw
      .split(/[/\\]/)
      .pop()
      ?.replace(/[\u0000-\u001f\u007f-\u009f"]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "") ?? "";
  const name = base || "attachment";
  const current = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  const allowed = [extension, ...(EXTRA_EXTENSIONS[contentType] ?? [])];
  const withExtension =
    current && allowed.includes(current) ? name : `${name}.${extension}`;
  if (withExtension.length <= 200) return withExtension;
  const suffix = withExtension.slice(withExtension.lastIndexOf("."));
  return withExtension.slice(0, 200 - suffix.length) + suffix;
}

export const createAttachmentInput = z.object({
  /** Left out by the create dialog, whose item doesn't exist yet. */
  key: itemKeySchema.optional(),
  commentId: z.uuid().optional(),
  filename: z.string().max(1_000),
  contentType: z.string().max(200).optional(),
  /** Declared size, when known (Content-Length); checked before reading. */
  size: z.number().int().nonnegative().optional(),
});

export type CreateAttachmentInput = z.input<typeof createAttachmentInput> & {
  body: ReadableStream<Uint8Array> | Uint8Array;
};

export function requireStore(): ObjectStore {
  const store = objectStore();
  if (!store) {
    throw new DomainError(
      "unavailable",
      "Attachments are turned off on this server.",
      {
        hint: "The owner enables them by setting the S3_* variables (see .env.example).",
      },
    );
  }
  return store;
}

export async function loadComment(
  tx: Executor,
  itemId: string,
  commentId: string,
) {
  const [comment] = await tx
    .select({
      id: comments.id,
      kind: comments.kind,
      deletedAt: comments.deletedAt,
    })
    .from(comments)
    .where(and(eq(comments.id, commentId), eq(comments.itemId, itemId)));
  if (!comment || comment.deletedAt) {
    throw notFound("Comment", "Attach to a comment on the same item.");
  }
  if (comment.kind !== "discussion") {
    throw new DomainError(
      "invalid",
      "Progress updates can't have attachments.",
      { hint: "Attach to the item or to a discussion comment instead." },
    );
  }
}

export function tooLarge(kind: AttachmentKind, limit: number): DomainError {
  return new DomainError(
    "invalid",
    `That ${kind} is larger than the ${formatSize(limit)} limit for ${kind}s.`,
    { hint: "Compress or trim it, then try again." },
  );
}

/**
 * The item an upload is for, or null for a pending one (no key), after
 * checking that the actor may upload there and that the comment is on it.
 */
export async function checkAttachmentTarget(
  tx: Executor,
  actor: Actor,
  {
    key,
    commentId,
  }: { key?: string | undefined; commentId?: string | undefined },
) {
  if (key === undefined) {
    assertMayUploadPending(actor);
    if (commentId) {
      throw new DomainError(
        "invalid",
        "A comment's file needs its item's key.",
      );
    }
    return null;
  }
  const item = await findItemId(tx, key);
  if (commentId) await loadComment(tx, item.id, commentId);
  return item;
}

/**
 * Stores an image or video and attaches it to an item (or one of its
 * discussion comments). The type is read from the file's first bytes and
 * must match the declared type; size limits are enforced while streaming.
 * Anyone may attach, as anyone may comment. Without a key (owner only) the
 * attachment stays pending until createItem attaches it.
 */
export async function createAttachment(
  actor: Actor,
  { body, ...raw }: CreateAttachmentInput,
): Promise<AttachmentView & { key: string | null }> {
  const input = parseInput(createAttachmentInput, raw);
  const store = requireStore();
  const limits = attachmentLimits();

  // Refuse early, before reading anything, when we already know it's wrong
  // (and release the caller's stream).
  const declared = normaliseDeclared(input.contentType);
  try {
    await checkAttachmentTarget(db(), actor, input);
    if (!UNSPECIFIC.has(declared) && !isAttachmentContentType(declared)) {
      throw unsupported();
    }
    if (input.size !== undefined && input.size > limits.video) {
      throw tooLarge("video", limits.video);
    }
    await sweepAbandonedUploads(store);
  } catch (error) {
    if (!(body instanceof Uint8Array))
      await body.cancel().catch(() => undefined);
    throw error;
  }

  const { head, stream } = await peek(toStream(body), SNIFF_BYTES);
  let contentType: AttachmentContentType;
  try {
    contentType = checkContents(head, declared);
  } catch (error) {
    await stream.cancel();
    throw error;
  }
  const kind = ATTACHMENT_TYPES[contentType].kind;
  const limit = limits[kind];
  if (input.size !== undefined && input.size > limit) {
    await stream.cancel();
    throw tooLarge(kind, limit);
  }

  const id = uuidv7();
  const storageKey = `attachments/${id}`;
  const limited = limitBytes(stream, limit);
  try {
    await store.put(storageKey, limited.stream, contentType);
  } catch (error) {
    if (error instanceof TooLargeError || limited.size() > limit) {
      throw tooLarge(kind, limit);
    }
    throw error;
  }
  const size = limited.size();

  try {
    return await mutation(async (ctx) => {
      const current = await checkAttachmentTarget(ctx.tx, actor, input);
      const [row] = await ctx.tx
        .insert(attachments)
        .values({
          id,
          itemId: current?.id ?? null,
          commentId: input.commentId ?? null,
          uploaderKind: actor.kind,
          uploaderName: actor.name,
          uploaderConnectionId: actorConnectionId(actor),
          filename: sanitiseFilename(input.filename, contentType),
          contentType,
          size,
          storageKey,
        })
        .returning();
      if (!row) throw new Error("insert returned no row");
      if (!current) return { ...view(row), key: null };
      await recordActivity(ctx.tx, current.id, actor, "attachment_added", {
        id: row.id,
        filename: row.filename,
        contentType,
        size,
        ...(row.commentId ? { commentId: row.commentId } : {}),
      });
      await touchItem(ctx.tx, current.id);
      ctx.emit({
        type: "item",
        projectKey: current.projectKey,
        itemKey: current.key,
        change: "attachment",
      });
      return { ...view(row), key: current.key };
    });
  } catch (error) {
    await store.delete(storageKey).catch((cleanup: unknown) => {
      logger.warn(
        { err: cleanup, attachment: id },
        "could not remove an orphaned attachment",
      );
    });
    throw error;
  }
}

/** The type a file's first bytes show, which must be the declared one. */
export function checkContents(
  head: Uint8Array,
  declared: string,
): AttachmentContentType {
  const contentType = sniffContentType(head);
  if (!contentType) {
    throw head.length === 0
      ? new DomainError("invalid", "The file is empty.")
      : unsupported();
  }
  if (!UNSPECIFIC.has(declared) && declared !== contentType) {
    throw new DomainError(
      "invalid",
      `The file says it is ${declared}, but its contents are ${contentType}.`,
      { hint: "Upload it with its real type." },
    );
  }
  return contentType;
}

export function unsupported(): DomainError {
  return new DomainError(
    "invalid",
    "Only PNG, JPEG, GIF and WebP images and MP4 and WebM videos can be attached.",
  );
}

/** An item's attachments, oldest first. */
export async function listAttachments(
  tx: Executor,
  rawKey: string,
): Promise<AttachmentView[]> {
  const key = parseInput(itemKeySchema, rawKey);
  const item = await findItemId(tx, key);
  const rows = await tx
    .select()
    .from(attachments)
    .where(eq(attachments.itemId, item.id))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));
  return rows.map(view);
}

const idSchema = z.uuid();

/** The stored row for serving, or null (unknown or malformed id). */
export async function findAttachment(
  tx: Executor,
  id: string,
): Promise<AttachmentRow | null> {
  if (!idSchema.safeParse(id).success) return null;
  const [row] = await tx
    .select()
    .from(attachments)
    .where(eq(attachments.id, id));
  return row ?? null;
}

/**
 * An attachment for an agent to look at (TT-29): its details, with its
 * item's key, and the bytes of an image up to `maxImageBytes`. Videos and
 * larger images come back without bytes, so nothing big is read. Takes the
 * id or the `/attachments/<id>` path from an embed.
 */
export async function readAttachment(
  rawId: string,
  { maxImageBytes }: { maxImageBytes: number },
): Promise<{
  attachment: AttachmentView & { key: string };
  bytes: Uint8Array | null;
}> {
  const store = requireStore();
  const id = rawId.trim().replace(/^.*\/attachments\//, "");
  const row = await findAttachment(db(), id);
  if (!row?.itemId) {
    throw notFound(
      "Attachment",
      "Use an id from get_item's attachments, or the /attachments/<id> path of an embed.",
    );
  }
  const item = await itemKeyById(db(), row.itemId);
  const attachment = { ...view(row), key: item.key };
  if (attachment.kind !== "image" || row.size > maxImageBytes) {
    return { attachment, bytes: null };
  }
  const stream = await store.get(row.storageKey);
  if (!stream) {
    throw new Error(`attachment ${row.id} has no stored object`);
  }
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.length !== row.size) {
    throw new Error(
      `attachment ${row.id} is stored as ${String(bytes.length)} bytes, not ${String(row.size)}`,
    );
  }
  return { attachment, bytes };
}

/** Removes an attachment and its stored bytes. Only the owner may. */
export async function deleteAttachment(
  actor: Actor,
  id: string,
): Promise<{ id: string; key: string }> {
  if (actor.kind !== "owner") {
    throw new DomainError(
      "forbidden",
      "Only the owner can delete attachments.",
    );
  }
  const store = requireStore();
  const removed = await mutation(async (ctx) => {
    const row = await findAttachment(ctx.tx, id);
    if (!row?.itemId) throw notFound("Attachment");
    await ctx.tx.delete(attachments).where(eq(attachments.id, row.id));
    const item = await itemKeyById(ctx.tx, row.itemId);
    await recordActivity(ctx.tx, row.itemId, actor, "attachment_removed", {
      id: row.id,
      filename: row.filename,
    });
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "attachment",
    });
    return { id: row.id, key: item.key, storageKey: row.storageKey };
  });
  // After commit: a failure here leaves an unreferenced object, never a
  // row pointing at nothing.
  await store.delete(removed.storageKey).catch((error: unknown) => {
    logger.warn(
      { err: error, attachment: removed.id },
      "could not remove a deleted attachment's bytes",
    );
  });
  return { id: removed.id, key: removed.key };
}

async function itemKeyById(tx: Executor, itemId: string) {
  const [row] = await tx
    .select({ number: items.number, projectKey: projects.key })
    .from(items)
    .innerJoin(projects, eq(items.projectId, projects.id))
    .where(eq(items.id, itemId));
  if (!row) throw notFound("Item");
  return { key: `${row.projectKey}-${row.number}`, projectKey: row.projectKey };
}

/**
 * Whether each of these attachments is an image or a video, for rendering
 * `![…](/attachments/<id>)` in markdown. Unknown and malformed ids are left
 * out.
 */
export async function attachmentKinds(
  tx: Executor,
  ids: readonly string[],
): Promise<Map<string, AttachmentKind>> {
  const valid = [...new Set(ids)].filter(
    (id) => idSchema.safeParse(id).success,
  );
  if (valid.length === 0) return new Map();
  const rows = await tx
    .select({ id: attachments.id, contentType: attachments.contentType })
    .from(attachments)
    .where(inArray(attachments.id, valid));
  const kinds = new Map<string, AttachmentKind>();
  for (const row of rows) {
    if (isAttachmentContentType(row.contentType)) {
      kinds.set(row.id, ATTACHMENT_TYPES[row.contentType].kind);
    }
  }
  return kinds;
}
