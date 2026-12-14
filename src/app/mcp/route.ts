import { verifyAgentToken } from "@/server/auth/agents/connections";
import { protectedResourceMetadataUrl } from "@/server/auth/agents/metadata";

/**
 * The MCP endpoint. Every request needs an access token from the PIN
 * approval flow; without one the client is pointed at the RFC 9728 metadata
 * to start it. The MCP server itself arrives in M6.
 */
async function handle(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  const info = token ? await verifyAgentToken(token) : null;
  if (!info) {
    const error = token
      ? `, error="invalid_token", error_description="The access token is invalid, expired or revoked"`
      : "";
    return Response.json(
      {
        error: token ? "invalid_token" : "unauthorized",
        error_description: "Connect with OAuth; the owner approves with a PIN.",
      },
      {
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${protectedResourceMetadataUrl()}"${error}`,
        },
      },
    );
  }
  return Response.json(
    { error: "not_implemented", error_description: "MCP arrives in M6." },
    { status: 501 },
  );
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
