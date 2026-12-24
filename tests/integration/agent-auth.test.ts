import { eq } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  listConnections,
  revokeConnection,
} from "@/server/auth/agents/connections";
import { agentApprovals, authSession, authUser } from "@/server/db/schema";
import { decideApproval } from "@/server/auth/agents/approvals";
import {
  RESOURCE,
  call,
  connectAgent,
  discover,
  exchange,
  form,
  json,
  pkce,
  register,
  startConnection,
  wait,
  body,
} from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();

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
    expect(none.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://tracker.test/.well-known/oauth-protected-resource/mcp"',
    );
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

  it("signs in the first two agents of a new install at the same moment (TT-59)", async () => {
    await database.db.delete(authUser);
    const agents = [await startConnection(), await startConnection()];
    for (const [index, { approval }] of agents.entries()) {
      await decideApproval({
        decision: "approve",
        code: approval.userCode,
        name: `bot-first-${String(index)}`,
      });
    }

    // The lock lets both sign-ins look for the owner, but neither add it
    // until both are trying to.
    const holder = postgres(database.url, { max: 1 });
    const waiting = await holder.begin(async (sql) => {
      await sql`lock table auth_user in share row exclusive mode`;
      const results = agents.map(({ approval }) => wait(approval.id));
      await expect
        .poll(
          async () => {
            // A transaction keeps the list of connections it saw first, and
            // the sign-ins may still have to open theirs.
            await sql`select pg_stat_clear_snapshot()`;
            const [row] = await sql<{ count: number }[]>`
              select count(*)::int as count from pg_stat_activity
              where wait_event_type = 'Lock' and datname = current_database()`;
            return row?.count;
          },
          { timeout: 10_000, interval: 10 },
        )
        .toBe(2);
      return { results };
    });
    await holder.end();

    const results = await Promise.all(waiting.results);
    expect(results.map((result) => result.status)).toEqual([
      "approved",
      "approved",
    ]);
    for (const [index, agent] of agents.entries()) {
      const redirect = new URL(results[index]?.redirect ?? "");
      const tokens = await exchange(
        agent,
        redirect.searchParams.get("code") ?? "",
      );
      expect((await mcp(String(tokens.access_token))).status).not.toBe(401);
    }
    expect(await database.db.select().from(authUser)).toHaveLength(1);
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
