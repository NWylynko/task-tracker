import "server-only";
import { EventEmitter } from "node:events";
import { generateId } from "@better-auth/core/utils/id";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { serializeSignedCookie } from "better-call";
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db/client";
import {
  agentApprovals,
  agentConnections,
  authSession,
  authUser,
  oauthClient,
  type AgentApprovalStatus,
} from "@/server/db/schema";
import { DomainError } from "@/server/domain/errors";
import { env } from "@/server/env";
import { logger } from "@/server/logger";
import { agentAuth, issueForConnection } from "./auth";
import { formatUserCode, generateUserCode, normalizeUserCode } from "./pin";
import { redirectHost } from "./redirects";

/**
 * The PIN approval that stands in for a login (plan 4.2, from
 * agentic-dev-machines):
 *
 * 1. The OAuth provider sends the agent's browser to /connect with its signed
 *    authorization request. /connect calls `createApproval`, which verifies
 *    the signature and shows a code such as KQ7M-3XHP.
 * 2. The owner types the code in Settings → Agents, names the connection and
 *    approves or denies it (`decideApproval`). Typing the code is what ties
 *    the approval to the request the owner started: there is no one-click
 *    approval from a list.
 * 3. /connect long-polls `waitForApproval`. Once approved, `issueCode`
 *    creates the connection and asks the provider for an authorization code,
 *    through a session that exists only server-side and expires with the code.
 */

export const APPROVAL_SECONDS = 10 * 60;
export const LONGEST_WAIT_MS = 50_000;
const POLL_MS = 1_500;

/** Parameters better-auth adds when it signs the request for /connect. */
const SIGNING_PARAMS = ["sig", "exp", "ba_iat", "ba_pl", "ba_param"];

/** Wakes waiting /connect polls in this process as soon as the owner decides. */
const decisions = new EventEmitter();
decisions.setMaxListeners(0);

export class ConnectError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "unknown_client"
      | "unknown_approval"
      | "server_error",
    message: string,
  ) {
    super(message);
    this.name = "ConnectError";
  }
}

export type PendingApproval = {
  id: string;
  userCode: string;
  clientName: string;
  redirectHost: string;
  expiresAt: Date;
};

/** Step 1: a new code for the authorization request /connect received. */
export async function createApproval(
  signedQuery: string,
): Promise<PendingApproval> {
  const valid = await verifyOAuthQueryParams(
    signedQuery,
    env().BETTER_AUTH_SECRET,
  ).catch(() => false);
  if (!valid) {
    throw new ConnectError(
      "invalid_request",
      "This sign-in link is invalid or has expired. Connect again from your agent.",
    );
  }
  const query = new URLSearchParams(signedQuery);
  for (const name of SIGNING_PARAMS) query.delete(name);
  const clientId = query.get("client_id");
  const redirectUri = query.get("redirect_uri");
  if (!clientId || !redirectUri) {
    throw new ConnectError(
      "invalid_request",
      "The sign-in request has no client_id or redirect_uri.",
    );
  }

  const [client] = await db()
    .select({ name: oauthClient.name, disabled: oauthClient.disabled })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId));
  if (!client || client.disabled) {
    throw new ConnectError(
      "unknown_client",
      "This agent is not registered. Connect again from your agent.",
    );
  }

  const clientName = client.name?.trim() || "Unnamed client";
  const expiresAt = new Date(Date.now() + APPROVAL_SECONDS * 1000);
  // Codes are unique for good; retry the rare collision.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const userCode = generateUserCode();
    const [row] = await db()
      .insert(agentApprovals)
      .values({
        userCode,
        oauthClientId: clientId,
        clientName,
        redirectHost: redirectHost(redirectUri),
        authorizationQuery: query.toString(),
        expiresAt,
      })
      .onConflictDoNothing({ target: agentApprovals.userCode })
      .returning();
    if (row) {
      logger.info(
        { approvalId: row.id, clientId, redirectHost: row.redirectHost },
        "agent connection pending approval",
      );
      return {
        id: row.id,
        userCode: formatUserCode(userCode),
        clientName,
        redirectHost: row.redirectHost,
        expiresAt,
      };
    }
  }
  throw new ConnectError("server_error", "Could not create a code. Try again.");
}

const approvalLookupSchema = z.object({ code: z.string().max(32) });

async function findByCode(typed: string) {
  const code = normalizeUserCode(typed);
  if (!code) {
    throw new DomainError("invalid", `"${typed}" is not a connection code.`, {
      hint: "Codes are 8 letters and digits, like KQ7M-3XHP.",
    });
  }
  const [approval] = await db()
    .select()
    .from(agentApprovals)
    .where(eq(agentApprovals.userCode, code));
  if (!approval) {
    throw new DomainError(
      "not_found",
      `No connection request has code ${formatUserCode(code)}.`,
      {
        hint: "Check the code on the agent's sign-in page.",
      },
    );
  }
  if (approval.status !== "pending") {
    throw new DomainError(
      "conflict",
      `Code ${formatUserCode(code)} was already ${approval.status === "denied" ? "denied" : "approved"}.`,
    );
  }
  if (approval.expiresAt <= new Date()) {
    throw new DomainError(
      "conflict",
      `Code ${formatUserCode(code)} has expired.`,
      {
        hint: "Connect again from the agent for a new code.",
      },
    );
  }
  return approval;
}

/** What the owner sees before deciding: which client, returning where. */
export async function lookupApproval(input: unknown) {
  const { code } = approvalLookupSchema.parse(input);
  const approval = await findByCode(code);
  return {
    userCode: formatUserCode(approval.userCode),
    clientName: approval.clientName,
    redirectHost: approval.redirectHost,
    expiresAt: approval.expiresAt,
    suggestedName: await suggestConnectionName(),
  };
}

export async function suggestConnectionName(): Promise<string> {
  const [row] = await db().select({ n: count() }).from(agentConnections);
  return `bot-${String((row?.n ?? 0) + 1)}`;
}

const decisionSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("approve"),
    code: z.string().max(32),
    name: z
      .string()
      .trim()
      .min(1, "Give the connection a name.")
      .max(40, "Keep the name under 40 characters.")
      .regex(
        /^[\w .@-]+$/,
        "Use letters, digits, spaces, dots, dashes or underscores.",
      ),
  }),
  z.object({ decision: z.literal("deny"), code: z.string().max(32) }),
]);

/** Step 2: the owner approves (naming the connection) or denies a code. */
export async function decideApproval(input: unknown) {
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError(
      "invalid",
      parsed.error.issues[0]?.message ?? "Invalid input.",
    );
  }
  const request = parsed.data;
  const approval = await findByCode(request.code);
  const status: AgentApprovalStatus =
    request.decision === "approve" ? "approved" : "denied";
  const [updated] = await db()
    .update(agentApprovals)
    .set({
      status,
      decidedAt: new Date(),
      connectionName: request.decision === "approve" ? request.name : null,
    })
    .where(
      and(
        eq(agentApprovals.id, approval.id),
        eq(agentApprovals.status, "pending"),
      ),
    )
    .returning();
  if (!updated) {
    throw new DomainError("conflict", "That code was decided a moment ago.");
  }
  decisions.emit(updated.id);
  logger.info(
    { approvalId: updated.id, status, clientName: updated.clientName },
    "agent connection decided",
  );
  return {
    status,
    clientName: updated.clientName,
    name: updated.connectionName,
  };
}

export type WaitResult =
  | { status: "pending" }
  | { status: "denied" | "expired" | "used" }
  | { status: "approved"; redirect: string };

/**
 * Step 3, the /connect long-poll: answers when the owner decides, the code
 * expires, or after `LONGEST_WAIT_MS` (the page polls again). Approval
 * issues the authorization code right away, once.
 */
export async function waitForApproval(
  id: string,
  signal: AbortSignal,
): Promise<WaitResult> {
  const deadline = Date.now() + LONGEST_WAIT_MS;
  for (;;) {
    const [approval] = await db()
      .select({
        status: agentApprovals.status,
        expiresAt: agentApprovals.expiresAt,
      })
      .from(agentApprovals)
      .where(eq(agentApprovals.id, id));
    if (!approval) {
      throw new ConnectError("unknown_approval", "Unknown connection request.");
    }
    if (approval.status === "denied") return { status: "denied" };
    if (approval.status === "issued") return { status: "used" };
    if (approval.expiresAt <= new Date()) return { status: "expired" };
    if (approval.status === "approved") return issueCode(id);

    const remaining = Math.min(
      deadline - Date.now(),
      approval.expiresAt.getTime() - Date.now(),
    );
    if (remaining <= 0 || signal.aborted) return { status: "pending" };
    // Another replica may take the decision, so poll as well as listen.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        decisions.off(id, done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(POLL_MS, remaining));
      decisions.on(id, done);
      signal.addEventListener("abort", done);
    });
  }
}

/** The single owner user better-auth's grants belong to. */
const OWNER_USER_EMAIL = "owner@task-tracker.invalid";

/**
 * Adds the owner if this is the first sign-in, then reads the row, so
 * sign-ins at the same moment, in any replica, get the same owner. Not
 * better-auth's createUser: it fails when the email is already there.
 */
async function ownerUserId(): Promise<string> {
  await db()
    .insert(authUser)
    .values({
      id: generateId(),
      email: OWNER_USER_EMAIL,
      name: env().OWNER_NAME,
      emailVerified: true,
    })
    .onConflictDoNothing({ target: authUser.email });
  const [owner] = await db()
    .select({ id: authUser.id })
    .from(authUser)
    .where(eq(authUser.email, OWNER_USER_EMAIL));
  if (!owner) throw new Error("the owner user is missing after adding it");
  return owner.id;
}

/**
 * Creates the connection and gets the authorization code from the provider,
 * as the owner, through a session made for this one request. The session
 * never leaves the server and expires with the code (the provider redeems
 * codes only while their session lives). Runs at most once per approval.
 */
async function issueCode(id: string): Promise<WaitResult> {
  const claimed = await db().transaction(async (tx) => {
    const [approval] = await tx
      .update(agentApprovals)
      .set({ status: "issued" })
      .where(
        and(
          eq(agentApprovals.id, id),
          eq(agentApprovals.status, "approved"),
          gt(agentApprovals.expiresAt, sql`now()`),
        ),
      )
      .returning();
    if (!approval) return undefined;
    const [connection] = await tx
      .insert(agentConnections)
      .values({
        name: approval.connectionName ?? "agent",
        oauthClientId: approval.oauthClientId,
        clientName: approval.clientName,
      })
      .returning({ id: agentConnections.id });
    if (!connection) throw new Error("connection insert returned nothing");
    await tx
      .update(agentApprovals)
      .set({ connectionId: connection.id })
      .where(eq(agentApprovals.id, id));
    return { approval, connectionId: connection.id };
  });
  if (!claimed) return { status: "used" };

  const { approval, connectionId } = claimed;
  try {
    const redirect = await authorizeAsOwner(
      approval.authorizationQuery,
      connectionId,
    );
    logger.info(
      { approvalId: id, connectionId, clientName: approval.clientName },
      "agent connection approved; authorization code issued",
    );
    return { status: "approved", redirect };
  } catch (error) {
    logger.error(
      { err: error, approvalId: id },
      "issuing the authorization code failed",
    );
    await db()
      .update(agentConnections)
      .set({ revokedAt: new Date() })
      .where(eq(agentConnections.id, connectionId));
    throw new ConnectError(
      "server_error",
      "The connection was approved but signing in failed. Connect again from your agent.",
    );
  }
}

const redirectResult = z.object({ url: z.string() });

async function authorizeAsOwner(
  authorizationQuery: string,
  connectionId: string,
): Promise<string> {
  const auth = agentAuth();
  const context = await auth.$context;
  // Sessions only live for one issue; clear out any that have ended.
  await db().delete(authSession).where(lt(authSession.expiresAt, new Date()));
  // Lives as long as the code (session.expiresIn in auth.ts).
  const session = await context.internalAdapter.createSession(
    await ownerUserId(),
  );
  const cookie = await serializeSignedCookie(
    context.authCookies.sessionToken.name,
    session.token,
    context.secret,
  );
  // JSON, so the provider answers with the redirect instead of sending one.
  const headers = new Headers({
    cookie: cookie.split(";")[0] ?? "",
    accept: "application/json",
  });
  const query = Object.fromEntries(new URLSearchParams(authorizationQuery));

  return issueForConnection(connectionId, async () => {
    // With a session but no consent for this connection, the provider sends
    // the request to the consent page with a freshly signed query...
    const authorized = redirectResult.parse(
      await auth.api.oauth2Authorize({ query, body: query, headers }),
    );
    const next = new URL(authorized.url, env().PUBLIC_URL);
    if (next.searchParams.has("code")) return next.toString();
    // ...and approving the PIN is the consent.
    const consented = redirectResult.parse(
      await auth.api.oauth2Consent({
        body: { accept: true, oauth_query: next.search.slice(1) },
        headers,
      }),
    );
    const final = new URL(consented.url, env().PUBLIC_URL);
    if (!final.searchParams.has("code")) {
      throw new Error(
        `the provider did not issue a code: ${final.searchParams.get("error") ?? "no error"} ${final.searchParams.get("error_description") ?? ""}`,
      );
    }
    return final.toString();
  });
}
