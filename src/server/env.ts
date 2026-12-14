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
    /** Overrides the JWKS URL derived from the team domain (tests only). */
    CF_ACCESS_CERTS_URL: z.url().optional(),
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, "use at least 32 random characters (openssl rand -base64 32)"),
    OWNER_NAME: z.string().min(1).default("Owner"),
    CLAIM_STALE_HOURS: z.coerce.number().positive().default(4),
    MCP_EXTRA_REDIRECT_URIS: commaList,
    AUTH_DEV_BYPASS: booleanFlag,
    DEV_OWNER_EMAIL: z.email().default("owner@example.com"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
  })
  .superRefine((env, ctx) => {
    if (env.AUTH_DEV_BYPASS && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_DEV_BYPASS"],
        message: "AUTH_DEV_BYPASS must not be set in production",
      });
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
