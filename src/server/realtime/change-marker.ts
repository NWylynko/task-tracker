import { sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import { ownersToday } from "@/server/domain/owner-day";

/**
 * How far the database is: the owner's day, and which transactions had ended
 * when this was asked. Two markers are the same only if nothing was committed
 * and no day started between them, whichever pods asked. A marker that differs
 * can also mean a write that no page shows, or one that was rolled back.
 */
export async function changeMarker(): Promise<string> {
  const [row] = await db().execute<{ marker: string }>(
    sql`select ${ownersToday()}::text || ' ' || pg_current_snapshot()::text as marker`,
  );
  if (!row) throw new Error("Postgres returned no snapshot");
  return row.marker;
}
