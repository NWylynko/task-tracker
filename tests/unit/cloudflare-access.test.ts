import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createAccessVerifier,
  type AccessVerifier,
} from "@/server/auth/cloudflare-access";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag-123";

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let verify: AccessVerifier;
let verifyWithReviewAgent: AccessVerifier;
const REVIEW_AGENT = "review.access";

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  const options = {
    teamDomain: TEAM,
    audience: AUD,
    keys: createLocalJWKSet({ keys: [jwk] }),
  };
  verify = createAccessVerifier(options);
  verifyWithReviewAgent = createAccessVerifier({
    ...options,
    reviewAgentClientId: REVIEW_AGENT,
  });
});

function token(
  claims: Record<string, unknown> = {},
  options: {
    key?: CryptoKey;
    issuer?: string;
    audience?: string;
    expires?: string;
    subject?: string;
  } = {},
) {
  return new SignJWT({ email: "owner@example.com", type: "app", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject(options.subject ?? "user-1")
    .setIssuer(options.issuer ?? `https://${TEAM}`)
    .setAudience(options.audience ?? AUD)
    .setIssuedAt()
    .setExpirationTime(options.expires ?? "1h")
    .sign(options.key ?? privateKey);
}

describe("Cloudflare Access verifier", () => {
  it("accepts a valid token and returns the identity", async () => {
    await expect(verify(await token())).resolves.toEqual({
      kind: "user",
      email: "owner@example.com",
      subject: "user-1",
    });
  });

  // Cloudflare leaves a service token's `sub` empty; a filled one changes nothing.
  it.each(["", "user-1"])(
    "accepts only the review agent's service token (sub: %j)",
    async (subject) => {
      const service = (common_name: string) =>
        token({ email: undefined, common_name }, { subject });
      await expect(
        verifyWithReviewAgent(await service(REVIEW_AGENT)),
      ).resolves.toEqual({ kind: "review-agent" });
      await expect(
        verifyWithReviewAgent(await service("other.access")),
      ).rejects.toThrow(/service token is not allowed/);
      await expect(verify(await service(REVIEW_AGENT))).rejects.toThrow(
        /service token is not allowed/,
      );
    },
  );

  it.each([
    ["a missing token", () => Promise.resolve(undefined), /no Access token/],
    [
      "another audience",
      () => token({}, { audience: "other" }),
      /invalid token/,
    ],
    [
      "another team",
      () => token({}, { issuer: "https://evil.cloudflareaccess.com" }),
      /invalid token/,
    ],
    ["an expired token", () => token({}, { expires: "-5m" }), /expired/],
    [
      "a foreign signature",
      () => token({}, { key: otherKey }),
      /invalid token/,
    ],
    ["garbage", () => Promise.resolve("not-a-jwt"), /invalid token/],
    [
      "a token without identity",
      () => token({ email: undefined }),
      /no identity/,
    ],
  ])("rejects %s", async (_name, make, message) => {
    const value = await make();
    const result = verify(value);
    await expect(result).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(verify(value)).rejects.toThrow(message);
  });
});
