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
 * The tests go through Déjà vu (scripts/dejavu), which leaves out those that
 * passed on this commit. If all browser tests did, `e2e` doesn't build the app
 * either. Only a pull request and a workspace may do that. Anywhere else, or
 * without a login, every test runs.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Each runs the suite in dejavu.json that has the name after the colon. */
const TESTS = ["test:unit", "test:integration", "test:e2e"];
const VERIFY = [
  "lint",
  "typecheck",
  "format:check",
  "test:unit",
  "test:integration",
  "build",
];
const E2E = ["build", "test:e2e"];
const PARTS: Record<string, string[]> = {
  all: [...new Set([...VERIFY, ...E2E])],
  verify: VERIFY,
  e2e: E2E,
};

const part = process.argv[2] ?? "all";
let steps = PARTS[part];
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

/**
 * What Déjà vu knows of a suite on this commit: `passed` only if every test of
 * it did. Stops here if one failed. Without a clear answer, the suite runs.
 */
function hasPassed(suite: string) {
  const { status, stdout } = spawnSync(
    "scripts/dejavu",
    ["check", "--suites", suite],
    {
      env: { ...env, ...login },
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    },
  );
  if (status !== 0) {
    console.error(`== ${suite}: Déjà vu's check FAILED`);
    process.exit(status ?? 1);
  }
  const passed = stdout.trim() === "passed";
  console.log(
    `== ${suite}: ${passed ? "every test passed on this commit before" : "has to run"}`,
  );
  return passed;
}

/** The commit that is checked out, and whether files differ from it. */
function checkedOut() {
  const { status, stdout } = spawnSync(
    "git",
    ["describe", "--always", "--abbrev=40", "--exclude=*", "--dirty"],
    { env, stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" },
  );
  if (status !== 0) throw new Error("git can't say which commit this is");
  return stdout.trim();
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

if (maySkip) {
  // Before anything is installed, so that a known failure stops here.
  const passed = steps.filter(
    (step) => TESTS.includes(step) && hasPassed(suiteOf(step)),
  );
  steps = steps.filter((step) => !passed.includes(step));
}
// Only the browser tests need `e2e`'s build. In `verify` it is a check itself.
if (part === "e2e" && !steps.includes("test:e2e")) {
  console.log("\n== Nothing to run (e2e)");
  process.exit(0);
}
const needed = Object.keys(services).filter((name) =>
  steps.includes(name.startsWith("TEST_") ? "test:integration" : "test:e2e"),
);
if (needed.some((name) => !process.env[name])) {
  run("docker", ["compose", "up", "--detach", "--wait", "postgres", "s3"]);
}
run("pnpm", ["install", "--frozen-lockfile"]);
let built = "";
for (const step of steps) {
  if (step === "build") built = checkedOut();
  // Git ignores the build, so Déjà vu can't see that it is of other code.
  if (step === "test:e2e" && checkedOut() !== built) {
    console.error("== The code changed during the build. Run this again.");
    process.exit(1);
  }
  if (TESTS.includes(step)) runSuite(suiteOf(step));
  else run("pnpm", [step]);
}
console.log(`\n== Everything passed (${part})`);
