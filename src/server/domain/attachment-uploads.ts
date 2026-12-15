import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  ATTACHMENT_TYPES,
  isAttachmentContentType,
  type AttachmentContentType,
} from "@/lib/attachment-types";
import { db } from "@/server/db/client";
import {
  agentConnections,
  attachmentUploads,
  items,
  projects,
} from "@/server/db/schema";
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
 * Upload URLs for files too large for attach_file (TT-13). create_upload
 * returns a random token; PUT /mcp with it (src/server/mcp/upload.ts)
 * streams the bytes into createAttachment. Tokens:
 * - are 256 random bits, and only their SHA-256 is stored;
 * - are bound to the connection that asked, the item (and comment), and
 *   the declared filename, size and type;
 * - expire after UPLOAD_TTL_MS and are consumed atomically by the first
 *   PUT that gets past the checks, whether or not the upload then succeeds.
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
  expiresAt: Date;
  key: string;
  commentId: string | null;
  filename: string;
  contentType: AttachmentContentType;
  size: number;
};

/** Issues an upload token for the actor's connection. */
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

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
  // Housekeeping: forget tokens that are long dead.
  await db()
    .delete(attachmentUploads)
    .where(lt(attachmentUploads.expiresAt, sql`now() - interval '1 day'`));
  await db()
    .insert(attachmentUploads)
    .values({
      tokenHash: hashUploadToken(token),
      connectionId: actor.connectionId,
      agentName: actor.name,
      itemId: item.id,
      commentId: input.commentId ?? null,
      filename: input.filename,
      contentType,
      size: input.size,
      expiresAt,
    });
  return {
    token,
    expiresAt,
    key: item.key,
    commentId: input.commentId ?? null,
    filename: input.filename,
    contentType,
    size: input.size,
  };
}

/** A usable upload, as the PUT handler needs it. */
export type PendingUpload = {
  id: string;
  connectionId: string;
  connectionName: string;
  agentName: string;
  key: string;
  commentId: string | null;
  filename: string;
  contentType: AttachmentContentType;
  size: number;
};

function live() {
  return and(
    isNull(attachmentUploads.usedAt),
    gt(attachmentUploads.expiresAt, sql`now()`),
  );
}

/**
 * The upload a token grants, if it is well formed, known, unused, unexpired
 * and its connection is still approved. Null otherwise, without saying
 * which (callers answer every case the same way).
 */
export async function findPendingUpload(
  token: string,
): Promise<PendingUpload | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await db()
    .select({
      id: attachmentUploads.id,
      connectionId: attachmentUploads.connectionId,
      connectionName: agentConnections.name,
      agentName: attachmentUploads.agentName,
      projectKey: projects.key,
      number: items.number,
      commentId: attachmentUploads.commentId,
      filename: attachmentUploads.filename,
      contentType: attachmentUploads.contentType,
      size: attachmentUploads.size,
    })
    .from(attachmentUploads)
    .innerJoin(
      agentConnections,
      eq(agentConnections.id, attachmentUploads.connectionId),
    )
    .innerJoin(items, eq(items.id, attachmentUploads.itemId))
    .innerJoin(projects, eq(projects.id, items.projectId))
    .where(
      and(
        eq(attachmentUploads.tokenHash, hashUploadToken(token)),
        live(),
        isNull(agentConnections.revokedAt),
      ),
    );
  if (!row || !isAttachmentContentType(row.contentType)) return null;
  return {
    id: row.id,
    connectionId: row.connectionId,
    connectionName: row.connectionName,
    agentName: row.agentName,
    key: `${row.projectKey}-${String(row.number)}`,
    commentId: row.commentId,
    filename: row.filename,
    contentType: row.contentType,
    size: row.size,
  };
}

/**
 * Marks an upload used. True for exactly one caller: the update only
 * matches while the row is still unused and unexpired.
 */
export async function consumeUpload(id: string): Promise<boolean> {
  const rows = await db()
    .update(attachmentUploads)
    .set({ usedAt: sql`now()` })
    .where(and(eq(attachmentUploads.id, id), live()))
    .returning({ id: attachmentUploads.id });
  return rows.length === 1;
}
