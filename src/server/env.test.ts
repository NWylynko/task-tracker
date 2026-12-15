import { describe, expect, it } from "vitest";
import { parseEnv, s3Settings } from "./env";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  PUBLIC_URL: "https://tracker.example.com/",
  BETTER_AUTH_SECRET: "x".repeat(32),
  CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  CF_ACCESS_AUD: "aud-tag",
};

describe("parseEnv", () => {
  it("accepts a complete production configuration", () => {
    const env = parseEnv({ ...base, NODE_ENV: "production" });
    expect(env.PUBLIC_URL).toBe("https://tracker.example.com");
    expect(env.CLAIM_STALE_HOURS).toBe(4);
    expect(env.AUTH_DEV_BYPASS).toBe(false);
    expect(env.MCP_EXTRA_REDIRECT_URIS).toEqual([]);
  });

  it("requires Cloudflare Access settings unless the dev bypass is on", () => {
    expect(() => parseEnv({ ...base, CF_ACCESS_AUD: undefined })).toThrow(
      /CF_ACCESS_AUD/,
    );
    expect(() =>
      parseEnv({ ...base, CF_ACCESS_AUD: undefined, AUTH_DEV_BYPASS: "true" }),
    ).not.toThrow();
  });

  it("refuses the dev bypass in production", () => {
    expect(() =>
      parseEnv({ ...base, NODE_ENV: "production", AUTH_DEV_BYPASS: "true" }),
    ).toThrow(/must not be set in production/);
  });

  it("names every problem and points at .env.example", () => {
    expect(() => parseEnv({})).toThrow(
      /DATABASE_URL[\s\S]*PUBLIC_URL[\s\S]*\.env\.example/,
    );
  });

  it("splits extra redirect URIs", () => {
    const env = parseEnv({
      ...base,
      MCP_EXTRA_REDIRECT_URIS:
        "https://a.example.com/cb, https://b.example.com/cb",
    });
    expect(env.MCP_EXTRA_REDIRECT_URIS).toEqual([
      "https://a.example.com/cb",
      "https://b.example.com/cb",
    ]);
  });
});

describe("attachment storage settings", () => {
  const s3 = {
    S3_ENDPOINT: "http://s3.storage.svc:7070",
    S3_BUCKET: "tracker-attachments",
    S3_ACCESS_KEY_ID: "id",
    S3_SECRET_ACCESS_KEY: "secret",
  };

  it("turns attachments off when no S3 variable is set", () => {
    const env = parseEnv({ ...base, S3_ENDPOINT: "", S3_REGION: "" });
    expect(s3Settings(env)).toBeNull();
    expect(env.ATTACHMENT_MAX_IMAGE_MB).toBe(10);
    expect(env.ATTACHMENT_MAX_VIDEO_MB).toBe(100);
  });

  it("turns attachments on with the full set, path-style by default", () => {
    expect(s3Settings(parseEnv({ ...base, ...s3 }))).toEqual({
      endpoint: "http://s3.storage.svc:7070",
      region: "us-east-1",
      bucket: "tracker-attachments",
      accessKeyId: "id",
      secretAccessKey: "secret",
      forcePathStyle: true,
    });
    expect(
      s3Settings(parseEnv({ ...base, ...s3, S3_FORCE_PATH_STYLE: "false" }))
        ?.forcePathStyle,
    ).toBe(false);
  });

  it("names the missing variables when only some are set", () => {
    expect(() =>
      parseEnv({ ...base, S3_ENDPOINT: s3.S3_ENDPOINT, S3_BUCKET: "bucket" }),
    ).toThrow(/S3_ACCESS_KEY_ID[\s\S]*S3_SECRET_ACCESS_KEY/);
  });

  it("rejects a malformed endpoint or bucket", () => {
    expect(() => parseEnv({ ...base, ...s3, S3_ENDPOINT: "s3" })).toThrow(
      /S3_ENDPOINT/,
    );
    expect(() => parseEnv({ ...base, ...s3, S3_BUCKET: "Bad_Bucket" })).toThrow(
      /S3_BUCKET/,
    );
  });
});
