import "server-only";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  agentConnections,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
} from "@/server/db/schema";
import { DomainError } from "@/server/domain/errors";
import { logger } from "@/server/logger";
import { hashToken, mcpResourceUrl } from "./auth";

/** An approved connection, as Settings → Agents lists it. */
export type AgentConnection = {
  id: string;
  name: string;
  clientName: string;
  approvedAt: Date;
  lastUsedAt: Date | null;
};

export async function listConnections(): Promise<AgentConnection[]> {
  return db()
    .select({
      id: agentConnections.id,
      name: agentConnections.name,
      clientName: agentConnections.clientName,
      approvedAt: agentConnections.approvedAt,
      lastUsedAt: agentConnections.lastUsedAt,
    })
    .from(agentConnections)
    .where(isNull(agentConnections.revokedAt))
    .orderBy(desc(agentConnections.approvedAt));
}

/**
 * Ends a connection: its tokens are deleted, so the agent's next MCP call
 * gets 401 and it has to connect again with a new PIN.
 */
export async function revokeConnection(id: string) {
  return db().transaction(async (tx) => {
    const [connection] = await tx
      .update(agentConnections)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(agentConnections.id, id), isNull(agentConnections.revokedAt)),
      )
      .returning({ name: agentConnections.name });
    if (!connection) {
      throw new DomainError("not_found", "That connection was not found.", {
        hint: "It may have been revoked already.",
      });
    }
    await tx
      .delete(oauthAccessToken)
      .where(eq(oauthAccessToken.referenceId, id));
    await tx
      .delete(oauthRefreshToken)
      .where(eq(oauthRefreshToken.referenceId, id));
    await tx.delete(oauthConsent).where(eq(oauthConsent.referenceId, id));
    logger.info({ connectionId: id }, "agent connection revoked");
    return connection;
  });
}

/** Who a valid /mcp access token belongs to. */
export type AgentTokenInfo = {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt: Date;
  connectionId: string;
  connectionName: string;
};

/** How often last_used_at is written; it is shown in minutes. */
const TOUCH_INTERVAL = sql`interval '1 minute'`;

/**
 * Checks a bearer token sent to /mcp: an unexpired, unrevoked access token
 * issued for the /mcp resource, belonging to a connection that has not been
 * revoked. Returns null otherwise.
 */
export async function verifyAgentToken(
  token: string,
): Promise<AgentTokenInfo | null> {
  if (token.length < 16 || token.length > 512) return null;
  const now = new Date();
  const [row] = await db()
    .select({
      clientId: oauthAccessToken.clientId,
      scopes: oauthAccessToken.scopes,
      resources: oauthAccessToken.resources,
      expiresAt: oauthAccessToken.expiresAt,
      connectionId: agentConnections.id,
      connectionName: agentConnections.name,
    })
    .from(oauthAccessToken)
    .innerJoin(
      agentConnections,
      eq(sql`${agentConnections.id}::text`, oauthAccessToken.referenceId),
    )
    .where(
      and(
        eq(oauthAccessToken.token, hashToken(token)),
        isNull(oauthAccessToken.revoked),
        gt(oauthAccessToken.expiresAt, now),
        isNull(agentConnections.revokedAt),
      ),
    );
  if (!row?.expiresAt) return null;
  if (!row.resources?.includes(mcpResourceUrl())) return null;

  await db()
    .update(agentConnections)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(agentConnections.id, row.connectionId),
        or(
          isNull(agentConnections.lastUsedAt),
          lt(agentConnections.lastUsedAt, sql`now() - ${TOUCH_INTERVAL}`),
        ),
      ),
    );

  return {
    token,
    clientId: row.clientId,
    scopes: row.scopes,
    expiresAt: row.expiresAt,
    connectionId: row.connectionId,
    connectionName: row.connectionName,
  };
}
