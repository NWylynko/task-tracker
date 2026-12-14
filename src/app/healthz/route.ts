import { connection } from "next/server";
import { currentBuild, healthPayload } from "@/lib/build-info";

/**
 * Liveness: the process is up and serving. No dependencies checked. Also
 * reports which commit is running, so agents can tell when a merge is live.
 */
export async function GET() {
  await connection();
  return Response.json(healthPayload(currentBuild()), {
    headers: { "cache-control": "no-store" },
  });
}
