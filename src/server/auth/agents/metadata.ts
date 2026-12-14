import "server-only";
import { z } from "zod";
import { AGENT_SCOPES, agentAuth, mcpResourceUrl } from "./auth";

const serverMetadata = z.looseObject({ issuer: z.string() });

/** RFC 8414 authorization server metadata, from the provider. */
export async function authorizationServerMetadata() {
  return serverMetadata.parse(await agentAuth().api.getOAuthServerConfig());
}

/** RFC 9728 metadata for /mcp: where agents get tokens for it. */
export async function protectedResourceMetadata() {
  const { issuer } = await authorizationServerMetadata();
  return {
    resource: mcpResourceUrl(),
    resource_name: "task-tracker",
    authorization_servers: [issuer],
    scopes_supported: AGENT_SCOPES,
    bearer_methods_supported: ["header"],
  };
}

export function protectedResourceMetadataUrl(): string {
  return mcpResourceUrl().replace(
    /^(https?:\/\/[^/]+)/,
    "$1/.well-known/oauth-protected-resource",
  );
}
