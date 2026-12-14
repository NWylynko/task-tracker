import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { db } from "@/server/db/client";
import { authTables } from "@/server/db/auth-schema";
import { env } from "@/server/env";
import { logger } from "@/server/logger";
import { isAllowedRedirectUri, redirectMatches } from "./redirects";

/**
 * The OAuth 2.1 authorization server agents sign in through (plan 4.2).
 * better-auth's OAuth provider does the protocol: metadata, dynamic client
 * registration, PKCE, codes, opaque tokens, refresh rotation with reuse
 * detection, and revocation. This app adds the policy around it:
 *
 * - the owner approves every connection by typing a PIN (see approvals.ts);
 *   that approval is the login and the consent, so there is no login form;
 * - redirect URIs are limited to Claude's callback and loopback;
 * - every token is for the /mcp resource and carries the connection it
 *   belongs to as its `referenceId`;
 * - tokens are stored as SHA-256 hashes (see hashToken), which /mcp uses to
 *   look them up.
 */

export const ACCESS_TOKEN_SECONDS = 60 * 60;
export const AUTHORIZATION_CODE_SECONDS = 60;
/** The only scope: refresh tokens that outlive the approval's session. */
export const AGENT_SCOPES = ["offline_access"];
export const AUTH_BASE_PATH = "/api/auth";

export function mcpResourceUrl(): string {
  return `${env().PUBLIC_URL}/mcp`;
}

/** How tokens and codes are stored: hex SHA-256, never the token itself. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The connection an authorization code is being issued for. Set only while
 * /connect turns an approved PIN into a code (approvals.ts); the provider
 * stores it on the consent and on every token of the grant as `referenceId`.
 */
const issuingFor = new AsyncLocalStorage<{ connectionId: string }>();

export function issueForConnection<T>(
  connectionId: string,
  run: () => Promise<T>,
): Promise<T> {
  return issuingFor.run({ connectionId }, run);
}

function createAgentAuth() {
  const config = env();
  const resource = `${config.PUBLIC_URL}/mcp`;
  const extraRedirects = config.MCP_EXTRA_REDIRECT_URIS;

  return betterAuth({
    appName: "task-tracker",
    baseURL: config.PUBLIC_URL,
    basePath: AUTH_BASE_PATH,
    secret: config.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db(), { provider: "pg", schema: authTables }),
    telemetry: { enabled: false },
    // No sign-in methods: the only sessions are the short ones /connect
    // creates server-side after the owner approves a PIN.
    emailAndPassword: { enabled: false },
    // Those sessions last as long as the authorization code they issue (the
    // provider redeems a code only while its session lives) and never slide.
    session: {
      expiresIn: AUTHORIZATION_CODE_SECONDS + 30,
      disableSessionRefresh: true,
    },
    rateLimit: {
      enabled: config.NODE_ENV !== "test",
      storage: "memory",
      window: 60,
      max: 120,
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
    },
    logger: {
      log: (level, message) => {
        const log =
          level === "error"
            ? logger.error.bind(logger)
            : level === "warn"
              ? logger.warn.bind(logger)
              : logger.debug.bind(logger);
        log({ component: "better-auth" }, message);
      },
    },
    hooks: {
      before: createAuthMiddleware((ctx) => {
        if (ctx.path === "/oauth2/register") {
          const body = ctx.body as { redirect_uris?: unknown } | undefined;
          const uris = Array.isArray(body?.redirect_uris)
            ? body.redirect_uris
            : [];
          const refused = uris.filter(
            (uri) =>
              typeof uri !== "string" ||
              !isAllowedRedirectUri(uri, extraRedirects),
          );
          if (uris.length === 0 || refused.length > 0) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_redirect_uri",
              error_description:
                "redirect_uris may only be Claude's callback (https://claude.ai/api/mcp/auth_callback) or loopback addresses (http://localhost:<port>/..., http://127.0.0.1:<port>/...)",
            });
          }
        }
        if (ctx.path === "/oauth2/authorize") {
          const query = ctx.query as { resource?: unknown } | undefined;
          if (query?.resource !== resource) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_target",
              error_description: `resource must be ${resource}`,
            });
          }
        }
        return Promise.resolve();
      }),
    },
    plugins: [
      oauthProvider({
        // The PIN page. The provider sends the client's request here when
        // there is no session; nobody ever signs in on it.
        loginPage: "/connect",
        // Never shown: approving the PIN is the consent, given server-side.
        consentPage: "/connect",
        disableJwtPlugin: true,
        scopes: AGENT_SCOPES,
        clientRegistrationDefaultScopes: AGENT_SCOPES,
        clientRegistrationAllowedScopes: AGENT_SCOPES,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        // CLIs such as Claude Code register loopback callbacks without
        // saying they are native apps.
        clientRegistrationDefaultApplicationType: "infer",
        resources: [{ identifier: resource, name: "task-tracker MCP" }],
        clientRegistrationDefaultResources: [resource],
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
        codeExpiresIn: AUTHORIZATION_CODE_SECONDS,
        storeTokens: { hash: (token) => hashToken(token) },
        validateRedirectUri: (uri, registered) =>
          isAllowedRedirectUri(uri, extraRedirects) &&
          registered.some((entry) => redirectMatches(entry, uri)),
        // Ties every grant to the connection the owner approved.
        postLogin: {
          page: "/connect",
          shouldRedirect: () => false,
          consentReferenceId: () => {
            const issuing = issuingFor.getStore();
            if (!issuing) {
              throw new APIError("FORBIDDEN", {
                error: "access_denied",
                error_description:
                  "connections are approved with a PIN in Settings → Agents",
              });
            }
            return issuing.connectionId;
          },
        },
        rateLimit: {
          register: { window: 60, max: 10 },
          authorize: { window: 60, max: 30 },
          token: { window: 60, max: 60 },
        },
      }),
    ],
  });
}

export type AgentAuth = ReturnType<typeof createAgentAuth>;

const globalForAuth = globalThis as unknown as { __trackerAuth?: AgentAuth };

export function agentAuth(): AgentAuth {
  globalForAuth.__trackerAuth ??= createAgentAuth();
  return globalForAuth.__trackerAuth;
}

/** Tests rebuild the instance after swapping the database. */
export function resetAgentAuthForTests() {
  globalForAuth.__trackerAuth = undefined;
}
