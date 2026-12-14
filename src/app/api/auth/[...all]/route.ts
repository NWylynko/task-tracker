import { agentAuth, AUTH_BASE_PATH } from "@/server/auth/agents/auth";

/**
 * The OAuth endpoints agents use, served by better-auth. Only these are
 * exposed: better-auth's other endpoints (sessions, users) are for its own
 * use and stay unreachable from outside.
 */
const ALLOWED = new Set([
  "GET /oauth2/authorize",
  "POST /oauth2/token",
  "POST /oauth2/register",
  "POST /oauth2/revoke",
]);

function handle(request: Request) {
  const path = new URL(request.url).pathname.slice(AUTH_BASE_PATH.length);
  if (!ALLOWED.has(`${request.method} ${path}`)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return agentAuth().handler(request);
}

export const GET = handle;
export const POST = handle;
