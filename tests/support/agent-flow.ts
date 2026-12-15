import { createHash, randomBytes } from "node:crypto";
import { expect } from "vitest";
import * as authorizationServer from "@/app/.well-known/oauth-authorization-server/[[...issuer]]/route";
import * as protectedResource from "@/app/.well-known/oauth-protected-resource/[[...resource]]/route";
import * as authRoute from "@/app/api/auth/[...all]/route";
import * as connectStart from "@/app/connect/start/route";
import * as connectWait from "@/app/connect/wait/route";
import * as mcpRoute from "@/app/mcp/route";
import * as skillRoute from "@/app/skill.md/route";
import { decideApproval } from "@/server/auth/agents/approvals";

/**
 * Agent sign-in driven in-process: requests go straight to the route
 * handlers `next start` would pick, so tests walk the same path an MCP
 * client does (discovery, registration, PKCE, /connect, the owner's
 * approval, the code exchange).
 */

export const ORIGIN = "http://tracker.test";
export const RESOURCE = `${ORIGIN}/mcp`;

type Handler = (request: Request) => Promise<Response> | Response;
type Routes = Partial<Record<"GET" | "POST" | "PUT" | "DELETE", Handler>>;

/** Sends a request to the route handler `next start` would pick. */
function route(pathname: string): Routes {
  if (pathname.startsWith("/api/auth/")) return authRoute;
  if (pathname.startsWith("/.well-known/oauth-authorization-server"))
    return authorizationServer;
  if (pathname.startsWith("/.well-known/oauth-protected-resource"))
    return protectedResource;
  if (pathname === "/connect/start") return connectStart;
  if (pathname === "/connect/wait") return connectWait;
  if (pathname === "/mcp") return mcpRoute;
  if (pathname === "/skill.md") return skillRoute;
  throw new Error(`no route for ${pathname}`);
}

export async function call(
  url: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const target = new URL(url, ORIGIN);
  const headers = new Headers(init.headers);
  // As Next.js sees it: requests arrive with a Host header.
  if (!headers.has("host")) headers.set("host", target.host);
  const request = new Request(target, { ...init, headers });
  const handler = route(new URL(request.url).pathname)[
    request.method as "GET" | "POST" | "PUT"
  ];
  if (!handler) throw new Error(`no ${request.method} ${url}`);
  return handler(request);
}

export function form(values: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values).toString(),
  };
}

export function json(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

export async function body<T = Record<string, unknown>>(
  response: Response,
): Promise<T> {
  return (await response.json()) as T;
}

export type Result = Record<string, unknown> & { status: number };

export async function withStatus(response: Response): Promise<Result> {
  return { ...(await body(response)), status: response.status };
}

export type Metadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};

export async function discover() {
  const challenge = await call("/mcp", { method: "POST" });
  expect(challenge.status).toBe(401);
  const header = challenge.headers.get("www-authenticate") ?? "";
  const resourceMetadata = /resource_metadata="([^"]+)"/.exec(header)?.[1];
  expect(resourceMetadata).toBe(
    `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
  );
  const prm = await body<{
    resource: string;
    authorization_servers: string[];
  }>(await call(resourceMetadata ?? ""));
  expect(prm.resource).toBe(RESOURCE);
  const issuer = prm.authorization_servers[0] ?? "";
  const issuerPath = new URL(issuer).pathname.replace(/\/$/, "");
  return body<Metadata>(
    await call(`/.well-known/oauth-authorization-server${issuerPath}`),
  );
}

export async function register(metadata: Metadata, redirectUri: string) {
  const response = await call(
    metadata.registration_endpoint,
    json({
      client_name: "Claude Code (test)",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  );
  return withStatus(response);
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Everything up to the PIN on /connect: register, authorize, start. */
export async function startConnection(
  redirectUri = "http://localhost:51234/callback",
) {
  const metadata = await discover();
  const client = await register(
    metadata,
    redirectUri.replace(/:\d+\//, ":33418/"),
  );
  expect(client.status).toBe(201);
  const clientId = String(client.client_id);
  const { verifier, challenge } = pkce();
  const authorize = new URL(metadata.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    // A different port from the registered one: loopback matches any port.
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    scope: "offline_access",
    resource: RESOURCE,
  }).toString();
  const authorized = await call(authorize.toString());
  expect(authorized.status).toBe(302);
  const connect = new URL(authorized.headers.get("location") ?? "", ORIGIN);
  expect(connect.pathname).toBe("/connect");

  const started = await call(
    "/connect/start",
    json({ query: connect.search.slice(1) }),
  );
  expect(started.status).toBe(200);
  const approval = await body<{
    id: string;
    userCode: string;
    clientName: string;
    redirectHost: string;
  }>(started);
  expect(approval.userCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect(approval.clientName).toBe("Claude Code (test)");
  return { metadata, clientId, verifier, approval, redirectUri };
}

export function wait(id: string) {
  return call(`/connect/wait?approval=${id}`).then((r) =>
    body<{ status: string; redirect?: string }>(r),
  );
}

export async function exchange(
  started: Awaited<ReturnType<typeof startConnection>>,
  code: string,
) {
  const response = await call(
    started.metadata.token_endpoint,
    form({
      grant_type: "authorization_code",
      code,
      redirect_uri: started.redirectUri,
      client_id: started.clientId,
      code_verifier: started.verifier,
      resource: RESOURCE,
    }),
  );
  return withStatus(response);
}

/** The whole flow, approved as `name`. Returns the client and its tokens. */
export async function connectAgent(name: string) {
  const started = await startConnection();
  const waiting = wait(started.approval.id);
  await decideApproval({
    decision: "approve",
    code: started.approval.userCode.toLowerCase(),
    name,
  });
  const result = await waiting;
  expect(result.status).toBe("approved");
  const redirect = new URL(result.redirect ?? "");
  expect(`${redirect.origin}${redirect.pathname}`).toBe(
    "http://localhost:51234/callback",
  );
  expect(redirect.searchParams.get("state")).toBe("state-123");
  const code = redirect.searchParams.get("code") ?? "";
  const tokens = await exchange(started, code);
  expect(tokens.status).toBe(200);
  return {
    ...started,
    code,
    accessToken: String(tokens.access_token),
    refreshToken: String(tokens.refresh_token),
    tokens,
  };
}
