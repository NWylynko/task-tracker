/**
 * Runs what CI runs. CI's `verify` and `e2e` jobs each run their part of it.
 *
 *   pnpm run ci           # everything
 *   pnpm run ci verify    # lint, types, formatting, unit and integration tests, the build
 *   pnpm run ci e2e       # the build and the browser tests
 *
 * Without the variables below it starts docker-compose's Postgres and S3, and
 * leaves them running. Node runs this file itself, before anything is installed,
 * so it imports only Node's own modules.
 *
 * The unit and integration tests go through Déjà vu (scripts/dejavu), which
 * leaves out those that passed on this commit. Only a pull request and a
 * workspace may do that. Anywhere else, or without a login, every test runs.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Each runs the suite in dejavu.json that has the name after the colon. */
const TESTS = ["test:unit", "test:integration"];
const VERIFY = ["lint", "typecheck", "format:check", ...TESTS, "build"];
const E2E = ["build", "test:e2e"];
const PARTS: Record<string, string[]> = {
  all: [...new Set([...VERIFY, ...E2E])],
  verify: VERIFY,
  e2e: E2E,
};

const part = process.argv[2] ?? "all";
const steps = PARTS[part];
if (!steps) {
  console.error(`Unknown part "${part}": use verify, e2e or nothing.`);
  process.exit(2);
}

/** Where Docker publishes ports: an ADM workspace's Docker is another machine. */
function dockerHost() {
  const { TESTCONTAINERS_HOST_OVERRIDE, DOCKER_HOST } = process.env;
  if (TESTCONTAINERS_HOST_OVERRIDE) return TESTCONTAINERS_HOST_OVERRIDE;
  return DOCKER_HOST?.startsWith("tcp://")
    ? new URL(DOCKER_HOST).hostname
    : "localhost";
}

const host = dockerHost();
const services: Record<string, string> = {
  TEST_DATABASE_URL: `postgres://tracker:tracker@${host}:5432/tracker`,
  TEST_S3_ENDPOINT: `http://${host}:7070`,
  E2E_DATABASE_URL: `postgres://tracker:tracker@${host}:5432/tracker_e2e`,
  E2E_S3_ENDPOINT: `http://${host}:7070`,
};
const needed = Object.keys(services).filter((name) =>
  name.startsWith("TEST_")
    ? steps.includes("test:integration")
    : steps.includes("test:e2e"),
);

// CI=true gives Playwright CI's time limits and its one retry everywhere. The
// number of workers follows the machine's processors (playwright.config.ts).
const env: NodeJS.ProcessEnv = { ...services, ...process.env, CI: "true" };

// Only a pull request may leave out tests on GitHub: main and releases have to
// run every test, whatever passed or failed before.
const maySkip =
  !process.env.GITHUB_ACTIONS ||
  process.env.GITHUB_EVENT_NAME === "pull_request";

// Déjà vu's logins: an agent's token, and GitHub's for one job. Only the
// commands that ask Déjà vu get them.
const login: Record<string, string | undefined> = {};
for (const name of [
  "DEJAVU_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_URL",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
]) {
  if (maySkip && env[name]) login[name] = env[name];
  Reflect.deleteProperty(env, name);
}

function run(command: string, args: string[], extraEnv?: typeof login) {
  const name = [command, ...args].join(" ");
  const grouped = Boolean(process.env.GITHUB_ACTIONS);
  console.log(grouped ? `::group::${name}` : `\n== ${name}`);
  const start = performance.now();
  const { status, error } = spawnSync(command, args, {
    env: { ...env, ...extraEnv },
    stdio: "inherit",
  });
  if (grouped) console.log("::endgroup::");
  const seconds = Math.round((performance.now() - start) / 1000);
  if (error) console.error(error.message);
  console.log(
    `== ${name}: ${status === 0 ? "passed" : "FAILED"} in ${String(seconds)} s`,
  );
  if (status !== 0) process.exit(status ?? 1);
}

/** Runs a suite of dejavu.json: the tests that haven't passed on this commit. */
function runSuite(suite: string) {
  const { suites } = JSON.parse(
    readFileSync(path.join(import.meta.dirname, "../dejavu.json"), "utf8"),
  ) as { suites: Record<string, { command: string[] }> };
  const command = suites[suite]?.command;
  if (!command) throw new Error(`dejavu.json has no suite "${suite}"`);
  const options = ["--suite", suite, ...(maySkip ? [] : ["--no-skip"])];
  run(
    "pnpm",
    ["exec", "scripts/dejavu", "run", ...options, "--", ...command],
    login,
  );
}

const suiteOf = (step: string) => step.replace("test:", "");

if (maySkip && steps.includes("test:unit")) {
  // Fails here, before anything is installed, if a test already failed on this commit.
  const suites = TESTS.map(suiteOf).join(",");
  run("scripts/dejavu", ["check", "--suites", suites], login);
}
if (needed.some((name) => !process.env[name])) {
  run("docker", ["compose", "up", "--detach", "--wait", "postgres", "s3"]);
}
run("pnpm", ["install", "--frozen-lockfile"]);
for (const step of steps) {
  if (TESTS.includes(step)) runSuite(suiteOf(step));
  else run("pnpm", [step]);
}
console.log(`\n== Everything passed (${part})`);
