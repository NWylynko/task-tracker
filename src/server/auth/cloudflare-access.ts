import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";

export type AccessIdentity =
  /** A person who signed in. */
  | { kind: "user"; email: string; subject: string }
  /** The service token named by `reviewAgentClientId`. */
  | { kind: "review-agent" };

export class AccessDeniedError extends Error {
  constructor(reason: string) {
    super(`Cloudflare Access: ${reason}`);
    this.name = "AccessDeniedError";
  }
}

export type AccessVerifierOptions = {
  teamDomain: string;
  audience: string;
  /** The only service token accepted, by client ID; none when unset. */
  reviewAgentClientId?: string;
  /** Defaults to https://<teamDomain>/cdn-cgi/access/certs. */
  certsUrl?: string;
  /** Injected key set (tests). */
  keys?: JWTVerifyGetKey;
};

/**
 * Verifies the JWT Cloudflare Access adds to every request it lets through
 * (header `Cf-Access-Jwt-Assertion`, cookie `CF_Authorization`): signature
 * against the team's published keys, issuer, audience (the application's AUD
 * tag) and expiry. A person's token that passes is trusted as the owner. A
 * service token has no email: Cloudflare puts its client ID in `common_name`
 * and leaves `sub` empty. Only the review agent's is accepted.
 */
export function createAccessVerifier(options: AccessVerifierOptions) {
  const issuer = `https://${options.teamDomain}`;
  const keys =
    options.keys ??
    createRemoteJWKSet(
      new URL(options.certsUrl ?? `${issuer}/cdn-cgi/access/certs`),
      { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 },
    );

  return async function verify(
    token: string | null | undefined,
  ): Promise<AccessIdentity> {
    if (!token) throw new AccessDeniedError("no Access token on the request");
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: options.audience,
        algorithms: ["RS256"],
        clockTolerance: 30,
      });
      const { email, common_name: clientId, sub } = payload;
      if (email === undefined && typeof clientId === "string" && clientId) {
        if (clientId !== options.reviewAgentClientId) {
          throw new AccessDeniedError("this service token is not allowed");
        }
        return { kind: "review-agent" };
      }
      if (typeof email !== "string" || !email || !sub) {
        throw new AccessDeniedError("token has no identity");
      }
      return { kind: "user", email, subject: sub };
    } catch (error) {
      if (error instanceof AccessDeniedError) throw error;
      if (error instanceof errors.JWTExpired) {
        throw new AccessDeniedError("token expired");
      }
      if (error instanceof errors.JOSEError) {
        throw new AccessDeniedError(`invalid token (${error.code})`);
      }
      throw error;
    }
  };
}

export type AccessVerifier = ReturnType<typeof createAccessVerifier>;
