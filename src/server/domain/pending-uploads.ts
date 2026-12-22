import { and, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, type Executor } from "@/server/db/client";
import { attachments } from "@/server/db/schema";
import { logger } from "@/server/logger";
import type { ObjectStore } from "@/server/storage/object-store";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError } from "./errors";

/**
 * Files the owner adds in the create-item dialog are uploaded before their
 * item exists: attachments whose `item_id` is null (TT-25). Creating the
 * item attaches them; ones never used are swept after a day.
 *
 * Only a type is imported from the storage module, so scripts that create
 * items (scripts/seed.ts) can run outside Next.js.
 */

/** Uploads without an item are the web app's create dialog only. */
export function assertMayUploadPending(actor: Actor) {
  if (actor.kind !== "owner") {
    throw new DomainError(
      "forbidden",
      "Only the owner can upload files before their item exists.",
      { hint: "Create the item first, then attach to it." },
    );
  }
}

/**
 * Attaches exactly these pending uploads to a new item, in the transaction
 * creating it. One that isn't pending (already on an item, swept, unknown)
 * refuses the whole create, so an attachment never moves between items.
 */
export async function attachPendingUploads(
  tx: Executor,
  actor: Actor,
  itemId: string,
  uploads: readonly string[],
) {
  const ids = [...new Set(uploads)];
  if (ids.length === 0) return;
  assertMayUploadPending(actor);
  const rows = await tx
    .update(attachments)
    .set({ itemId })
    .where(and(inArray(attachments.id, ids), isNull(attachments.itemId)))
    .returning();
  if (rows.length !== ids.length) {
    throw new DomainError(
      "invalid",
      "A file in the description is no longer available: it expired or is already on another item.",
      { hint: "Remove it from the description and attach it again." },
    );
  }
  for (const row of rows) {
    await recordActivity(tx, itemId, actor, "attachment_added", {
      id: row.id,
      filename: row.filename,
      contentType: row.contentType,
      size: row.size,
    });
  }
}

/** Removes uploads abandoned over a day ago. Runs before each new upload. */
export async function sweepAbandonedUploads(store: ObjectStore) {
  const swept = await db()
    .delete(attachments)
    .where(
      and(
        isNull(attachments.itemId),
        lt(attachments.createdAt, sql`now() - interval '1 day'`),
      ),
    )
    .returning({ id: attachments.id, storageKey: attachments.storageKey });
  for (const { id, storageKey } of swept) {
    await store.delete(storageKey).catch((error: unknown) => {
      logger.warn(
        { err: error, attachment: id },
        "could not remove an abandoned upload's bytes",
      );
    });
  }
  if (swept.length > 0) {
    logger.info({ count: swept.length }, "removed abandoned uploads");
  }
}
