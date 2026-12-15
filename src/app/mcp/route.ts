import {
  hostHeaderValidationResponse,
  OAuthError,
  OAuthErrorCode,
  originValidationResponse,
  requireBearerAuth,
} from "@modelcontextprotocol/server";
import { mcpResourceUrl } from "@/server/auth/agents/auth";
import { verifyAgentToken } from "@/server/auth/agents/connections";
import { protectedResourceMetadataUrl } from "@/server/auth/agents/metadata";
import { env } from "@/server/env";
import { mcpHandler } from "@/server/mcp/server";
import { handleUpload, uploadTokenOf } from "@/server/mcp/upload";

/**
 * The MCP endpoint. Every request needs an access token from the PIN
 * approval flow (a 401 points the client at the RFC 9728 metadata to start
 * it); the token decides which connection the request acts for. Host and
 * Origin are checked against PUBLIC_URL (DNS rebinding protection).
 *
 * The one exception to the bearer gate: PUT with an upload token from
 * create_upload (X-Upload-Token header or `upload` query parameter), after
 * the same Host/Origin checks. src/server/mcp/upload.ts checks that token
 * itself. Every other method ignores upload tokens.
 */

let gate: ReturnType<typeof requireBearerAuth> | undefined;

function bearerGate() {
  gate ??= requireBearerAuth({
    verifier: {
      async verifyAccessToken(token) {
        const info = await verifyAgentToken(token);
        if (!info) {
          throw new OAuthError(
            OAuthErrorCode.InvalidToken,
            "The access token is invalid, expired or revoked. Connect again; the owner approves with a code.",
          );
        }
        return {
          token,
          clientId: info.clientId,
          scopes: info.scopes,
          expiresAt: Math.floor(info.expiresAt.getTime() / 1000),
          resource: new URL(mcpResourceUrl()),
          extra: {
            connectionId: info.connectionId,
            connectionName: info.connectionName,
          },
        };
      },
    },
    expectedResource: new URL(mcpResourceUrl()),
    resourceMetadataUrl: protectedResourceMetadataUrl(),
  });
  return gate;
}

function rejectedHost(request: Request) {
  const host = new URL(env().PUBLIC_URL).hostname;
  return (
    hostHeaderValidationResponse(request, [host]) ??
    originValidationResponse(request, [host])
  );
}

async function handle(request: Request) {
  const rejected = rejectedHost(request);
  if (rejected) return rejected;

  const auth = await bearerGate()(request);
  if (auth instanceof Response) return auth;
  return mcpHandler().fetch(request, { authInfo: auth });
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;

export async function PUT(request: Request) {
  const rejected = rejectedHost(request);
  if (rejected) return rejected;
  const token = uploadTokenOf(request);
  if (!token) {
    return Response.json(
      {
        error: "method_not_allowed",
        message:
          "PUT /mcp only takes uploads, with the token from create_upload.",
      },
      { status: 405, headers: { allow: "GET, POST, DELETE, PUT" } },
    );
  }
  return handleUpload(request, token);
}
