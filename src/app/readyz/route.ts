import { connection } from "next/server";
import { sql } from "@/server/db/client";
import { logger } from "@/server/logger";

/** Readiness: configuration is valid and the database answers. */
export async function GET() {
  await connection();
  try {
    await sql()`select 1`;
    return Response.json(
      { status: "ready" },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    logger.warn({ err: error }, "readiness check failed");
    return Response.json(
      { status: "unavailable" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
