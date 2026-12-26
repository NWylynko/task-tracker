import { connection } from "next/server";
import { hasOverviewToken, OVERVIEW_PATH } from "@/server/auth/overview-token";
import { db } from "@/server/db/client";
import { readOverview } from "@/server/domain/overview";
import { env } from "@/server/env";
import { logger } from "@/server/logger";

/**
 * What another program may show of the tracker. OVERVIEW_TOKEN is its only
 * login: a browser's sign-in or an agent's token doesn't open it.
 */
export async function GET(request: Request) {
  await connection();
  const token = env().OVERVIEW_TOKEN;
  if (!token) return Response.json({ error: "not_found" }, { status: 404 });
  if (!hasOverviewToken(request, token)) {
    logger.warn({ path: OVERVIEW_PATH }, "refused: not the overview token");
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "www-authenticate": "Bearer" } },
    );
  }
  // The database refuses a write here, and all parts are of the same moment.
  const overview = await db().transaction(readOverview, {
    accessMode: "read only",
    isolationLevel: "repeatable read",
  });
  return Response.json(overview, { headers: { "cache-control": "no-store" } });
}
