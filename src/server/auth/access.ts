import type { Viewer } from "@/server/domain/actor";
import { env } from "@/server/env";
import { createAccessVerifier, type AccessVerifier } from "./cloudflare-access";

export const ACCESS_HEADER = "cf-access-jwt-assertion";
export const ACCESS_COOKIE = "CF_Authorization";

let verifier: AccessVerifier | undefined;

function accessVerifier(): AccessVerifier {
  if (!verifier) {
    const config = env();
    if (!config.CF_ACCESS_TEAM_DOMAIN || !config.CF_ACCESS_AUD) {
      throw new Error("Cloudflare Access is not configured");
    }
    verifier = createAccessVerifier({
      teamDomain: config.CF_ACCESS_TEAM_DOMAIN,
      audience: config.CF_ACCESS_AUD,
      ...(config.CF_ACCESS_REVIEW_AGENT_CLIENT_ID
        ? { reviewAgentClientId: config.CF_ACCESS_REVIEW_AGENT_CLIENT_ID }
        : {}),
      ...(config.CF_ACCESS_CERTS_URL
        ? { certsUrl: config.CF_ACCESS_CERTS_URL }
        : {}),
    });
  }
  return verifier;
}

/**
 * Resolves who a request's Access token belongs to: the owner, or the review
 * agent as a reader. Always the owner when AUTH_DEV_BYPASS is on (never in production; see env.ts).
 */
export async function identifyViewer(
  token: string | null | undefined,
): Promise<Viewer> {
  const config = env();
  const owner = (email: string): Viewer => ({
    kind: "owner",
    name: config.OWNER_NAME,
    email,
  });
  if (config.AUTH_DEV_BYPASS) return owner(config.DEV_OWNER_EMAIL);
  const identity = await accessVerifier()(token);
  return identity.kind === "user"
    ? owner(identity.email)
    : { kind: "reader", name: "review-agent" };
}
