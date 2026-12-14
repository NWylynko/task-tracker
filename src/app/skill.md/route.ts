import { readGuide } from "@/server/mcp/guide";

/**
 * The agent guide, for agents and people who want to read it directly.
 * It ships with the build, so the route is static.
 */
export function GET() {
  return new Response(readGuide(), {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
