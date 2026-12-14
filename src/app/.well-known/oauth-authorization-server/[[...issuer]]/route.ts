import { authorizationServerMetadata } from "@/server/auth/agents/metadata";

/**
 * RFC 8414 metadata, at the root and at the issuer's path
 * (/.well-known/oauth-authorization-server/api/auth).
 */
export async function GET() {
  return Response.json(await authorizationServerMetadata(), {
    headers: {
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
