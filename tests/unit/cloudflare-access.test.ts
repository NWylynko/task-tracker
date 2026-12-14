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

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  verify = createAccessVerifier({
    teamDomain: TEAM,
    audience: AUD,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

function token(
  claims: Record<string, unknown> = {},
  options: {
    key?: CryptoKey;
    issuer?: string;
    audience?: string;
    expires?: string;
  } = {},
) {
  return new SignJWT({ email: "owner@example.com", type: "app", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("user-1")
    .setIssuer(options.issuer ?? `https://${TEAM}`)
    .setAudience(options.audience ?? AUD)
    .setIssuedAt()
    .setExpirationTime(options.expires ?? "1h")
    .sign(options.key ?? privateKey);
}

describe("Cloudflare Access verifier", () => {
  it("accepts a valid token and returns the identity", async () => {
    await expect(verify(await token())).resolves.toEqual({
      email: "owner@example.com",
      subject: "user-1",
    });
  });

  it("accepts a service token's common name as the identity", async () => {
    const identity = await verify(
      await token({ email: undefined, common_name: "ci.access" }),
    );
    expect(identity.email).toBe("ci.access");
  });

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
