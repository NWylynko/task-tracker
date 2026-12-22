import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
  type AttachmentContentType,
} from "@/lib/attachment-types";
import { db } from "@/server/db/client";
import { agentConnections, attachmentUploads } from "@/server/db/schema";
import { cancelUpload, startUpload } from "@/server/storage/upload-sessions";
import type { AgentActor } from "./actor";
import {
  attachmentLimits,
  loadComment,
  normaliseDeclared,
  requireStore,
  tooLarge,
  unsupported,
} from "./attachments";
import { DomainError } from "./errors";
import { itemKeySchema } from "./inputs";
import { findItemId } from "./item-store";
import { parseInput } from "./mutation";

/**
 * Agents' uploads for files too large for attach_file (TT-13). create_upload
 * opens an upload session (src/server/storage/upload-sessions.ts, shared
 * with the web app) and returns a random token for it; the agent then PUTs
 * the file to /mcp in chunks (src/server/mcp/upload.ts). Tokens:
 * - are 256 random bits, and only their SHA-256 is stored;
 * - are bound to the connection that asked, the item (and comment), the
 *   declared filename, size and type, and that one session;
 * - work for that session's chunks only, and die (`used_at`) when it
 *   completes or fails, after UPLOAD_TTL_MS, or when the session times out.
 */

export const UPLOAD_TTL_MS = 10 * 60 * 1000;

/** 32 random bytes, base64url without padding. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashUploadToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const createUploadInput = z.object({
  key: itemKeySchema,
  commentId: z
    .uuid()
    .optional()
    .describe("A discussion comment on the same item to attach to"),
  filename: z.string().trim().min(1).max(1_000),
  contentType: z
    .string()
    .max(200)
    .describe(
      "image/png, image/jpeg, image/gif, image/webp, video/mp4 or video/webm",
    ),
  size: z.number().int().positive().describe("Exact size of the file in bytes"),
});

export type UploadGrant = {
  token: string;
  chunkSize: number;
  expiresAt: Date;
  key: string;
  commentId: string | null;
  filename: string;
  contentType: AttachmentContentType;
  size: number;
};

/** Opens an upload session for the actor's connection and issues its token. */
export async function createUpload(
  actor: AgentActor,
  raw: z.input<typeof createUploadInput>,
): Promise<UploadGrant> {
  const input = parseInput(createUploadInput, raw);
  requireStore();
  if (!actor.connectionId) {
    throw new DomainError(
      "forbidden",
      "Upload URLs are only issued to approved agent connections.",
    );
  }
  const contentType = normaliseDeclared(input.contentType);
  if (!isAttachmentContentType(contentType)) throw unsupported();
  const kind = ATTACHMENT_TYPES[contentType].kind;
  const limit = attachmentLimits()[kind];
  if (input.size > limit) throw tooLarge(kind, limit);

  const item = await findItemId(db(), input.key);
  if (input.commentId) await loadComment(db(), item.id, input.commentId);

  let session: Awaited<ReturnType<typeof startUpload>>;
  try {
    session = await startUpload(actor, {
      key: item.key,
      filename: input.filename,
      contentType,
      size: input.size,
      ...(input.commentId ? { commentId: input.commentId } : {}),
    });
  } catch (error) {
    if (error instanceof DomainError && error.code === "conflict") {
      throw new DomainError(
        "conflict",
        "Too many uploads are running on the server right now.",
        {
          hint: "Wait a minute for one to finish, then call create_upload again.",
        },
      );
    }
    throw error;
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
  try {
    // Housekeeping: forget tokens that are long dead.
    await db()
      .delete(attachmentUploads)
      .where(lt(attachmentUploads.expiresAt, sql`now() - interval '1 day'`));
    await db()
      .insert(attachmentUploads)
      .values({
        tokenHash: hashUploadToken(token),
        sessionId: session.uploadId,
        connectionId: actor.connectionId,
        agentName: actor.name,
        itemId: item.id,
        commentId: input.commentId ?? null,
        filename: input.filename,
        contentType,
        size: input.size,
        expiresAt,
      });
  } catch (error) {
    await cancelUpload(session.uploadId);
    throw error;
  }
  return {
    token,
    chunkSize: session.chunkSize,
    expiresAt,
    key: item.key,
    commentId: input.commentId ?? null,
    filename: input.filename,
    contentType,
    size: input.size,
  };
}

/** A live upload, as the PUT handler needs it. */
export type PendingUpload = {
  id: string;
  sessionId: string;
  connectionId: string;
  contentType: AttachmentContentType;
  size: number;
};

/**
 * The upload a token grants, if it is well formed, known, unused and
 * unexpired, and its connection is still approved. Null otherwise, without
 * saying which (callers answer every case the same way). A token whose
 * connection was revoked is ended on the way.
 */
export async function findPendingUpload(
  token: string,
): Promise<PendingUpload | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await db()
    .select({
      id: attachmentUploads.id,
      sessionId: attachmentUploads.sessionId,
      connectionId: attachmentUploads.connectionId,
      revokedAt: agentConnections.revokedAt,
      contentType: attachmentUploads.contentType,
      size: attachmentUploads.size,
    })
    .from(attachmentUploads)
    .innerJoin(
      agentConnections,
      eq(agentConnections.id, attachmentUploads.connectionId),
    )
    .where(
      and(
        eq(attachmentUploads.tokenHash, hashUploadToken(token)),
        isNull(attachmentUploads.usedAt),
        gt(attachmentUploads.expiresAt, sql`now()`),
      ),
    );
  if (!row) return null;
  if (row.revokedAt || !isAttachmentContentType(row.contentType)) {
    await endUpload(row);
    return null;
  }
  return {
    id: row.id,
    sessionId: row.sessionId,
    connectionId: row.connectionId,
    contentType: row.contentType,
    size: row.size,
  };
}

/**
 * Kills a token and abandons its session (if still open). True for the
 * one caller that ended it.
 */
export async function endUpload(upload: {
  id: string;
  sessionId: string;
}): Promise<boolean> {
  await cancelUpload(upload.sessionId);
  const rows = await db()
    .update(attachmentUploads)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(attachmentUploads.id, upload.id),
        isNull(attachmentUploads.usedAt),
      ),
    )
    .returning({ id: attachmentUploads.id });
  return rows.length === 1;
}
