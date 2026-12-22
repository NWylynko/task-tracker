import "server-only";
import { z } from "zod";
import { REPO_URL, currentBuild } from "@/lib/build-info";
import { logger } from "@/server/logger";

/**
 * TT-7: which of this tracker's own pull requests are in the running build,
 * so a merged ticket that is already deployed can say so. The repository is
 * public, so GitHub needs no token: two requests, for the last 100 commits
 * of the running build and the last 100 closed PRs. The answer can't change
 * while the process runs, so it is kept; a failure is retried after a while
 * and until then nothing is flagged. A development build asks nothing.
 */

/** owner/name, lower case: GitHub ignores case, and work records vary. */
export const OWN_REPO = new URL(REPO_URL).pathname.slice(1).toLowerCase();

const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 4_000;

const commitsSchema = z.array(z.object({ sha: z.string() }));
const pullsSchema = z.array(
  z.object({
    number: z.number(),
    merged_at: z.string().nullable(),
    merge_commit_sha: z.string().nullable(),
  }),
);

type Get = (path: string) => Promise<unknown>;

async function githubGet(path: string): Promise<unknown> {
  const response = await fetch(
    `https://api.github.com/repos/${OWN_REPO}/${path}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "task-tracker",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${path}`);
  }
  return response.json();
}

/** The numbers of the PRs whose merge commit is at or before `sha`. */
export async function pullsInBuild(
  sha: string,
  get: Get = githubGet,
): Promise<ReadonlySet<number>> {
  const [commits, pulls] = await Promise.all([
    get(`commits?sha=${sha}&per_page=100`),
    get("pulls?state=closed&sort=updated&direction=desc&per_page=100"),
  ]);
  const deployed = new Set(commitsSchema.parse(commits).map((c) => c.sha));
  return new Set(
    pullsSchema
      .parse(pulls)
      .filter(
        (pull) =>
          pull.merged_at !== null &&
          pull.merge_commit_sha !== null &&
          deployed.has(pull.merge_commit_sha),
      )
      .map((pull) => pull.number),
  );
}

const NONE: ReadonlySet<number> = new Set();
let known: { until: number; pulls: Promise<ReadonlySet<number>> } | undefined;

/** Pull requests in the running build; empty when that can't be told. */
export function deployedPulls(): Promise<ReadonlySet<number>> {
  const { sha } = currentBuild();
  if (sha === null) return Promise.resolve(NONE);
  if (known && Date.now() < known.until) return known.pulls;
  const entry = {
    until: Infinity,
    pulls: pullsInBuild(sha).catch((error: unknown) => {
      logger.warn({ err: error }, "could not tell which PRs are deployed");
      entry.until = Date.now() + RETRY_MS;
      return NONE;
    }),
  };
  known = entry;
  return entry.pulls;
}

/** Whether every merged PR of a ticket is one of this tracker's, deployed. */
export function isDeployed(
  work: { repo: string; prNumber: number | null; state: string }[],
  deployed: ReadonlySet<number>,
): boolean {
  const merged = work.filter((record) => record.state === "merged");
  return (
    merged.length > 0 &&
    merged.every(
      (record) =>
        record.repo.toLowerCase() === OWN_REPO &&
        record.prNumber !== null &&
        deployed.has(record.prNumber),
    )
  );
}
