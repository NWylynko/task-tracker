import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as authorizationServer from "@/app/.well-known/oauth-authorization-server/[[...issuer]]/route";
import * as protectedResource from "@/app/.well-known/oauth-protected-resource/[[...resource]]/route";
import * as authRoute from "@/app/api/auth/[...all]/route";
import * as connectStart from "@/app/connect/start/route";
import * as connectWait from "@/app/connect/wait/route";
import * as mcpRoute from "@/app/mcp/route";
import { decideApproval } from "@/server/auth/agents/approvals";
import {
  listConnections,
  revokeConnection,
} from "@/server/auth/agents/connections";
import { agentApprovals, authSession } from "@/server/db/schema";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();

const ORIGIN = "http://tracker.test";
const RESOURCE = `${ORIGIN}/mcp`;

type Handler = (request: Request) => Promise<Response> | Response;
type Routes = Partial<Record<"GET" | "POST" | "DELETE", Handler>>;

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
  throw new Error(`no route for ${pathname}`);
}

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(new URL(url, ORIGIN), init);
  const handler = route(new URL(request.url).pathname)[
    request.method as "GET" | "POST"
  ];
  if (!handler) throw new Error(`no ${request.method} ${url}`);
  return handler(request);
}

function form(values: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values).toString(),
  };
}

function json(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

async function body<T = Record<string, unknown>>(
  response: Response,
): Promise<T> {
  return (await response.json()) as T;
}

type Result = Record<string, unknown> & { status: number };

async function withStatus(response: Response): Promise<Result> {
  return { ...(await body(response)), status: response.status };
}

type Metadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};

async function discover() {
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

async function register(metadata: Metadata, redirectUri: string) {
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

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Everything up to the PIN on /connect: register, authorize, start. */
async function startConnection(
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

function wait(id: string) {
  return call(`/connect/wait?approval=${id}`).then((r) =>
    body<{ status: string; redirect?: string }>(r),
  );
}

async function exchange(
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
async function connectAgent(name: string) {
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

function mcp(token: string) {
  return call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("agent sign-in (OAuth with PIN approval)", () => {
  it("connects an agent end to end once the owner approves its code", async () => {
    const agent = await connectAgent("bot-1");
    expect(agent.tokens).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
    });
    expect(agent.refreshToken).not.toBe("undefined");

    // The token gets past /mcp's auth (the MCP server itself is M6).
    expect((await mcp(agent.accessToken)).status).not.toBe(401);

    const [connection] = await listConnections();
    expect(connection).toMatchObject({
      name: "bot-1",
      clientName: "Claude Code (test)",
    });
    expect(connection?.lastUsedAt).toBeInstanceOf(Date);

    // The approval's session lives only as long as its code.
    const sessions = await database.db.select().from(authSession);
    for (const session of sessions) {
      expect(session.expiresAt.getTime()).toBeLessThan(Date.now() + 120_000);
    }
  });

  it("refuses tokens it did not issue, and requests without one", async () => {
    const none = await call("/mcp", { method: "POST" });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).not.toContain("invalid_token");
    const forged = await mcp("forged-token-forged-token-forged");
    expect(forged.status).toBe(401);
    expect(forged.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("rotates refresh tokens, and replaying a spent one revokes the grant", async () => {
    const agent = await connectAgent("bot-rotate");
    // Refreshing happens long after the approval's short session is gone.
    await database.db.delete(authSession);
    const refreshed = await call(
      agent.metadata.token_endpoint,
      form({
        grant_type: "refresh_token",
        refresh_token: agent.refreshToken,
        client_id: agent.clientId,
        resource: RESOURCE,
      }),
    );
    expect(refreshed.status).toBe(200);
    const next = await body<{ access_token: string; refresh_token: string }>(
      refreshed,
    );
    expect(next.refresh_token).not.toBe(agent.refreshToken);
    expect((await mcp(next.access_token)).status).not.toBe(401);

    const replayed = await call(
      agent.metadata.token_endpoint,
      form({
        grant_type: "refresh_token",
        refresh_token: agent.refreshToken,
        client_id: agent.clientId,
      }),
    );
    expect(replayed.status).toBe(400);
    expect((await mcp(next.access_token)).status).toBe(401);
  });

  it("makes authorization codes single-use", async () => {
    const agent = await connectAgent("bot-code");
    const again = await exchange(agent, agent.code);
    expect(again.status).toBe(400);
    expect(again.error).toBe("invalid_grant");
  });

  it("stops a revoked connection's tokens at once", async () => {
    const agent = await connectAgent("bot-revoke");
    const connection = (await listConnections()).find(
      (c) => c.name === "bot-revoke",
    );
    expect(connection).toBeDefined();
    await revokeConnection(connection?.id ?? "");
    expect((await mcp(agent.accessToken)).status).toBe(401);
    const refreshed = await call(
      agent.metadata.token_endpoint,
      form({
        grant_type: "refresh_token",
        refresh_token: agent.refreshToken,
        client_id: agent.clientId,
      }),
    );
    expect(refreshed.status).toBe(400);
  });

  it("tells the waiting page when the owner denies the code", async () => {
    const started = await startConnection();
    const waiting = wait(started.approval.id);
    await decideApproval({ decision: "deny", code: started.approval.userCode });
    expect(await waiting).toEqual({ status: "denied" });
    await expect(
      decideApproval({
        decision: "approve",
        code: started.approval.userCode,
        name: "late",
      }),
    ).rejects.toThrow(/already denied/);
  });

  it("refuses unknown, malformed and expired codes", async () => {
    await expect(
      decideApproval({ decision: "approve", code: "ABCD-EFGH", name: "x" }),
    ).rejects.toThrow(/No connection request has code ABCD-EFGH/);
    await expect(
      decideApproval({ decision: "approve", code: "nope", name: "x" }),
    ).rejects.toThrow(/not a connection code/);

    const started = await startConnection();
    await database.db
      .update(agentApprovals)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(agentApprovals.id, started.approval.id));
    await expect(
      decideApproval({
        decision: "approve",
        code: started.approval.userCode,
        name: "x",
      }),
    ).rejects.toThrow(/expired/);
    expect(await wait(started.approval.id)).toEqual({ status: "expired" });
  });

  it("issues a code at most once per approval", async () => {
    const started = await startConnection();
    await decideApproval({
      decision: "approve",
      code: started.approval.userCode,
      name: "bot-once",
    });
    const results = await Promise.all([
      wait(started.approval.id),
      wait(started.approval.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["approved", "used"]);
  });

  it("only lets Claude's callback and loopback addresses register", async () => {
    const metadata = await discover();
    for (const uri of [
      "https://evil.example/callback",
      "http://192.168.1.5:3000/callback",
      "https://localhost/callback",
    ]) {
      const refused = await register(metadata, uri);
      expect(refused.status, uri).toBe(400);
    }
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback",
      "http://127.0.0.1:8080/callback",
    ]) {
      const accepted = await register(metadata, uri);
      expect(accepted.status, uri).toBe(201);
    }
  });

  it("requires the /mcp resource and PKCE on authorization", async () => {
    const metadata = await discover();
    const client = await register(metadata, "http://localhost:4000/cb");
    const base = {
      response_type: "code",
      client_id: String(client.client_id),
      redirect_uri: "http://localhost:4000/cb",
      state: "s",
    };
    const { challenge } = pkce();
    const noResource = await call(
      `${metadata.authorization_endpoint}?${new URLSearchParams({ ...base, code_challenge: challenge, code_challenge_method: "S256" }).toString()}`,
    );
    expect(noResource.status).toBe(400);
    const noPkce = await call(
      `${metadata.authorization_endpoint}?${new URLSearchParams({ ...base, resource: RESOURCE }).toString()}`,
    );
    const location = noPkce.headers.get("location") ?? "";
    expect(location).not.toContain("/connect");
    expect(location).toContain("error=invalid_request");
  });

  it("refuses a /connect request whose signature does not verify", async () => {
    const response = await call(
      "/connect/start",
      json({ query: "client_id=x&redirect_uri=http://localhost:1/cb&sig=bad" }),
    );
    expect(response.status).toBe(400);
  });

  it("exposes only the OAuth endpoints of better-auth", async () => {
    expect((await call("/api/auth/get-session")).status).toBe(404);
    expect((await call("/api/auth/ok")).status).toBe(404);
    expect(
      (await call("/api/auth/sign-in/email", json({ email: "a@b.c" }))).status,
    ).toBe(404);
  });
});
