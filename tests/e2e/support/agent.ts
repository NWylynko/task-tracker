import { createHash, randomBytes } from "node:crypto";
import { BASE_URL } from "./settings";

/**
 * The agent's side of sign-in, as an MCP client does it: dynamic client
 * registration, a PKCE authorization request (opened in a browser by the
 * test) and the code exchange.
 */

export const MCP_URL = `${BASE_URL}/mcp`;
export const CALLBACK = "http://localhost:47011/callback";

export async function registerAgent(name = "E2E Agent") {
  const response = await fetch(`${BASE_URL}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (response.status !== 201) {
    throw new Error(`registration failed: ${await response.text()}`);
  }
  const { client_id } = (await response.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorizeUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "e2e-state",
    scope: "offline_access",
    resource: MCP_URL,
  }).toString();
  return {
    clientId: client_id,
    verifier,
    authorizeUrl: authorizeUrl.toString(),
  };
}

export async function exchangeCode(
  agent: { clientId: string; verifier: string },
  code: string,
) {
  const response = await fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: CALLBACK,
      client_id: agent.clientId,
      code_verifier: agent.verifier,
      resource: MCP_URL,
    }).toString(),
  });
  if (!response.ok) throw new Error(`token: ${await response.text()}`);
  return (await response.json()) as {
    access_token: string;
    refresh_token: string;
  };
}
