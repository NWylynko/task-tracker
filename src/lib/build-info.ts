/**
 * Which build is running. `next.config.ts` inlines APP_GIT_SHA and
 * APP_BUILT_AT at build time: the image build passes the commit as the
 * GIT_SHA build arg, and anything built without it (local dev, a plain
 * `pnpm build`) reports the version `dev`.
 */

export const REPO_URL = "https://github.com/NWylynko/task-tracker";

export interface BuildInfo {
  /** The full commit SHA, or null outside an image build. */
  sha: string | null;
  /** Short SHA (7 characters), or `dev`. */
  version: string;
  /** When `next build` ran (ISO 8601), or null if unknown. */
  builtAt: string | null;
}

const SHA = /^[0-9a-f]{7,40}$/;

/** Builds the info from raw values; anything that isn't a SHA is `dev`. */
export function buildInfo(
  gitSha: string | undefined,
  builtAt: string | undefined,
): BuildInfo {
  const sha = gitSha?.trim().toLowerCase() ?? "";
  const time = builtAt ? new Date(builtAt) : null;
  return {
    sha: SHA.test(sha) ? sha : null,
    version: SHA.test(sha) ? sha.slice(0, 7) : "dev",
    builtAt: time && !Number.isNaN(time.getTime()) ? time.toISOString() : null,
  };
}

/** The running build. */
export function currentBuild(): BuildInfo {
  return buildInfo(process.env.APP_GIT_SHA, process.env.APP_BUILT_AT);
}

/** The commit on GitHub, or null for a dev build. */
export function commitUrl(info: BuildInfo): string | null {
  return info.sha ? `${REPO_URL}/commit/${info.sha}` : null;
}

/** The /healthz body. */
export function healthPayload(info: BuildInfo) {
  return {
    status: "ok" as const,
    version: info.version,
    builtAt: info.builtAt,
  };
}
