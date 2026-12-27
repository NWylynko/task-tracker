import { sql, type SQL } from "drizzle-orm";
import { db } from "@/server/db/client";
import { env } from "@/server/env";

/** Postgres works out the day, so it handles daylight saving. */
const inOwnersZone = () => sql`at time zone ${env().OWNER_TIME_ZONE}::text`;

/** The date it is now for the owner. */
export const ownersToday = (): SQL => sql`(now() ${inOwnersZone()})::date`;

/** How long until the owner's next day starts. */
export async function untilTomorrow(): Promise<{ inMs: number }> {
  const [row] = await db().execute<{ inMs: number }>(
    sql`select ceil(extract(epoch from
      (${ownersToday()} + 1)::timestamp ${inOwnersZone()} - now()) * 1000)::int as "inMs"`,
  );
  if (!row) throw new Error("Postgres returned no time until tomorrow");
  return { inMs: row.inMs };
}
