import { connection } from "next/server";

/** Liveness: the process is up and serving. No dependencies checked. */
export async function GET() {
  await connection();
  return Response.json(
    { status: "ok" },
    { headers: { "cache-control": "no-store" } },
  );
}
