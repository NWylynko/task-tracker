import { sql } from "@/server/db/client";

/**
 * How far the database is: which transactions had ended when this was asked.
 * Two markers are the same only if nothing was committed between them,
 * whichever pods asked. A marker that differs can also mean a write that no
 * page shows, or one that was rolled back.
 */
export async function changeMarker(): Promise<string> {
  const [row] = await sql()<
    { marker: string }[]
  >`select pg_current_snapshot()::text as marker`;
  if (!row) throw new Error("Postgres returned no snapshot");
  return row.marker;
}
