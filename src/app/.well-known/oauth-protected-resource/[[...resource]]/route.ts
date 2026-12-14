import { protectedResourceMetadata } from "@/server/auth/agents/metadata";

/** RFC 9728 metadata for /mcp, at the root and at /mcp's path. */
export async function GET() {
  return Response.json(await protectedResourceMetadata(), {
    headers: {
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
