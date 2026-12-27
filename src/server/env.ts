import { z } from "zod";

/**
 * All configuration comes from environment variables (see .env.example).
 * Validation is lazy so `next build` works without secrets; the first request
 * (or script) that needs config fails loudly if something is missing.
 */

const booleanFlag = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((value) => value === "true" || value === "1");

const commaList = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

/** Settings for S3-compatible attachment storage; all or nothing. */
export const S3_KEYS = [
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

const optionalText = z
  .string()
  .optional()
  .transform((value) => (value?.trim() ? value.trim() : undefined));

const megabytes = z.coerce.number().positive().max(1024);

const schema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    PUBLIC_URL: z
      .url({ protocol: /^https?$/ })
      .transform((value) => value.replace(/\/+$/, "")),
    CF_ACCESS_TEAM_DOMAIN: z
      .string()
      .regex(
        /^[a-z0-9.-]+$/i,
        "a host name such as yourteam.cloudflareaccess.com",
      )
      .optional(),
    CF_ACCESS_AUD: z.string().min(1).optional(),
    /**
     * The one Cloudflare service token let in, by its client ID, as a
     * read-only reader. Unset: every service token is refused.
     */
    CF_ACCESS_REVIEW_AGENT_CLIENT_ID: optionalText.pipe(
      z
        .string()
        .regex(
          /^[\w-]+\.access$/,
          "a service token's Client ID, which ends in .access (never its secret)",
        )
        .optional(),
    ),
    /** Opens GET /api/overview and nothing else. Unset: there is no overview. */
    OVERVIEW_TOKEN: optionalText.pipe(
      z
        .string()
        .min(32, "use at least 32 random characters (openssl rand -hex 32)")
        .optional(),
    ),
    /** The service that starts agents (TT-86). Unset: no Start button. */
    AGENT_STARTER_URL: optionalText.pipe(
      z
        .url({ protocol: /^https?$/ })
        .transform((value) => value.replace(/\/+$/, ""))
        .optional(),
    ),
    /** Overrides the JWKS URL derived from the team domain (tests only). */
    CF_ACCESS_CERTS_URL: z.url().optional(),
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, "use at least 32 random characters (openssl rand -base64 32)"),
    OWNER_NAME: z.string().min(1).default("Owner"),
    /** Decides when a day starts for the owner (TT-93). */
    OWNER_TIME_ZONE: z
      .string()
      .refine((zone) => {
        try {
          // Postgres reads an offset such as +05:00 the other way round.
          return (
            /^[A-Za-z]/.test(zone) &&
            Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }))
          );
        } catch {
          return false;
        }
      }, "a time zone's name, such as America/Toronto")
      .default("America/Toronto"),
    CLAIM_STALE_HOURS: z.coerce.number().positive().default(4),
    MCP_EXTRA_REDIRECT_URIS: commaList,
    AUTH_DEV_BYPASS: booleanFlag,
    DEV_OWNER_EMAIL: z.email().default("owner@example.com"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    /**
     * Attachment storage (S3 API). Attachments are off unless the endpoint,
     * bucket and both keys are set; setting only some of them is an error.
     */
    S3_ENDPOINT: optionalText.pipe(z.url({ protocol: /^https?$/ }).optional()),
    S3_REGION: optionalText.pipe(z.string().default("us-east-1")),
    S3_BUCKET: optionalText.pipe(
      z
        .string()
        .regex(
          /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
          "a bucket name: 3-63 lowercase letters, digits, '.' or '-'",
        )
        .optional(),
    ),
    S3_ACCESS_KEY_ID: optionalText,
    S3_SECRET_ACCESS_KEY: optionalText,
    /** Path-style URLs (endpoint/bucket/key); most self-hosted servers need it. */
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false", "1", "0", ""])
      .optional()
      .transform((value) => value !== "false" && value !== "0"),
    ATTACHMENT_MAX_IMAGE_MB: megabytes.default(10),
    ATTACHMENT_MAX_VIDEO_MB: megabytes.default(100),
  })
  .superRefine((env, ctx) => {
    if (env.AUTH_DEV_BYPASS && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_DEV_BYPASS"],
        message: "AUTH_DEV_BYPASS must not be set in production",
      });
    }
    const s3Set = S3_KEYS.filter((key) => env[key] !== undefined);
    if (s3Set.length > 0 && s3Set.length < S3_KEYS.length) {
      for (const key of S3_KEYS) {
        if (env[key] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when any of ${S3_KEYS.join(", ")} is set (leave them all unset to turn attachments off)`,
          });
        }
      }
    }
    if (!env.AUTH_DEV_BYPASS) {
      for (const key of ["CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD"] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required unless AUTH_DEV_BYPASS=true (local development)`,
          });
        }
      }
    }
  });

export type Env = z.infer<typeof schema>;

export type S3Settings = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
};

/** The storage settings, or null when attachments are turned off. */
export function s3Settings(config: Env = env()): S3Settings | null {
  const {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: bucket,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = config;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    region: config.S3_REGION,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
  };
}

let cached: Env | undefined;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map(
        (issue) => `  - ${issue.path.join(".") || "(env)"}: ${issue.message}`,
      )
      .join("\n");
    throw new Error(`Invalid configuration:\n${problems}\nSee .env.example.`);
  }
  return result.data;
}

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/** For tests that change process.env between cases. */
export function resetEnvCache() {
  cached = undefined;
}
