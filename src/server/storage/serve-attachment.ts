import "server-only";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
} from "@/lib/attachment-types";
import { db } from "@/server/db/client";
import { findAttachment } from "@/server/domain/attachments";
import { logger } from "@/server/logger";
import { contentDisposition, etagFor, matchesEtag, parseRange } from "./http";
import { objectStore } from "./object-store";

/**
 * Attachments never change once stored (a new upload gets a new id), so the
 * browser may keep them; `private` keeps them out of shared caches,
 * including Cloudflare's.
 */
const CACHE_CONTROL = "private, max-age=31536000, immutable";

function plain(status: number, message: string) {
  return new Response(`${message}\n`, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * Streams an attachment from storage. The caller has already checked who is
 * asking (the route verifies the owner's Access token).
 */
export async function serveAttachment(
  request: Request,
  id: string,
  options: { head?: boolean } = {},
): Promise<Response> {
  const store = objectStore();
  if (!store) return plain(404, "Attachments are turned off on this server.");

  const row = await findAttachment(db(), id);
  // The database CHECK makes the type test redundant; it stays as the last
  // line of defence before anything is served inline.
  if (!row || !isAttachmentContentType(row.contentType)) {
    return plain(404, "Attachment not found.");
  }

  const etag = etagFor(row.id);
  const headers = new Headers({
    "content-type": row.contentType,
    "content-disposition": contentDisposition(row.filename),
    "x-content-type-options": "nosniff",
    "cache-control": CACHE_CONTROL,
    etag,
    "accept-ranges": "bytes",
  });
  if (matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }

  // Only videos are worth seeking in, but Range works for every type.
  const ifRange = request.headers.get("if-range");
  const range =
    ifRange && ifRange !== etag
      ? ({ kind: "full" } as const)
      : parseRange(request.headers.get("range"), row.size);
  if (range.kind === "unsatisfiable") {
    headers.set("content-range", `bytes */${String(row.size)}`);
    headers.delete("content-type");
    headers.delete("content-disposition");
    return new Response(null, { status: 416, headers });
  }

  const status = range.kind === "partial" ? 206 : 200;
  const length =
    range.kind === "partial" ? range.end - range.start + 1 : row.size;
  headers.set("content-length", String(length));
  if (range.kind === "partial") {
    headers.set(
      "content-range",
      `bytes ${String(range.start)}-${String(range.end)}/${String(row.size)}`,
    );
  }
  if (options.head) return new Response(null, { status, headers });

  let body: ReadableStream<Uint8Array> | null;
  try {
    body = await store.get(
      row.storageKey,
      range.kind === "partial" ? range : undefined,
    );
  } catch (error) {
    logger.error({ err: error, attachment: row.id }, "attachment read failed");
    return plain(502, "Storage is unavailable; try again shortly.");
  }
  if (!body) {
    logger.warn({ attachment: row.id }, "attachment bytes are missing");
    return plain(404, "Attachment not found.");
  }
  logger.debug(
    {
      attachment: row.id,
      kind: ATTACHMENT_TYPES[row.contentType].kind,
      status,
    },
    "attachment served",
  );
  return new Response(body, { status, headers });
}
