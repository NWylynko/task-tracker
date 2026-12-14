import { env } from "@/server/env";
import {
  createAccessVerifier,
  type AccessIdentity,
  type AccessVerifier,
} from "./cloudflare-access";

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
      ...(config.CF_ACCESS_CERTS_URL
        ? { certsUrl: config.CF_ACCESS_CERTS_URL }
        : {}),
    });
  }
  return verifier;
}

/**
 * Resolves the owner's identity from a request's Access token, or the dev
 * identity when AUTH_DEV_BYPASS is on (never in production; see env.ts).
 */
export async function identifyOwner(
  token: string | null | undefined,
): Promise<AccessIdentity> {
  const config = env();
  if (config.AUTH_DEV_BYPASS) {
    return { email: config.DEV_OWNER_EMAIL, subject: "dev" };
  }
  return accessVerifier()(token);
}
