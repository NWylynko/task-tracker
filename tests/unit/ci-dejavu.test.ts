import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Only a pull request and a workspace may leave out tests that Déjà vu knows
 * have passed. Everything else, such as main and a release, runs every test.
 * Runs the real scripts/ci.ts, with stand-ins for `pnpm`, `git` and
 * `scripts/dejavu` that write down each command and which logins it was given.
 */

const CI = path.resolve(import.meta.dirname, "../../scripts/ci.ts");
const LOGINS = {
  DEJAVU_TOKEN: "stand-in",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://login.invalid/?job=1",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "stand-in",
};
const COMMANDS = {
  unit: "vitest run --project unit",
  integration: "vitest run --project integration",
  e2e: "playwright test",
};
type Suite = keyof typeof COMMANDS;
const SUITES = Object.keys(COMMANDS) as Suite[];
const check = (suite: Suite) => `dejavu check --suites ${suite}`;
const runs = (suite: Suite, option = "") =>
  `pnpm exec scripts/dejavu run --suite ${suite} ${option}-- ${COMMANDS[suite]}`;
const INSTALL = "pnpm install --frozen-lockfile";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "ci-dejavu-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

function standIn(file: string, name: string, end = "") {
  const target = path.join(folder, file);
  mkdirSync(path.dirname(target), { recursive: true });
  const seen = Object.keys(LOGINS)
    .map((login) => `\${${login}:+ ${login}}`)
    .join("");
  writeFileSync(
    target,
    `#!/bin/sh\necho "${name} $*|${seen}" >> "${folder}/log"\n${end}\n`,
  );
  chmodSync(target, 0o755);
}

/** Runs `pnpm run ci`, and gives each command with the logins it saw. */
function runCi(
  event: Record<string, string>,
  dejavuEnd = "echo run",
  { part = "", pnpmEnd = "" } = {},
) {
  standIn("bin/pnpm", "pnpm", pnpmEnd);
  standIn("bin/git", "git", `cat "${folder}/code" 2>/dev/null || true`);
  standIn("scripts/dejavu", "dejavu", dejavuEnd);
  const { status } = spawnSync(
    process.execPath,
    [CI, ...(part ? [part] : [])],
    {
      cwd: folder,
      env: {
        NODE_ENV: "test",
        PATH: `${folder}/bin:${process.env.PATH ?? ""}`,
        TEST_DATABASE_URL: "postgres://unused.invalid/unused",
        TEST_S3_ENDPOINT: "http://unused.invalid",
        E2E_DATABASE_URL: "postgres://unused.invalid/unused_e2e",
        E2E_S3_ENDPOINT: "http://unused.invalid",
        ...LOGINS,
        ...event,
      },
    },
  );
  const log = path.join(folder, "log");
  const lines = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  const commands = lines.map((line) => {
    const [command = "", seen = ""] = line.split("|");
    return { command, logins: seen.trim().split(" ").filter(Boolean) };
  });
  return { status, commands };
}

const github = (name: string, ref: string) => ({
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: name,
  GITHUB_REF: ref,
});

describe("pnpm run ci", () => {
  it.each([
    ["a push to main", github("push", "refs/heads/main")],
    ["a run by hand", github("workflow_dispatch", "refs/heads/main")],
    ["a schedule", github("schedule", "refs/heads/main")],
    ["an event nobody thought of", github("merge_group", "refs/heads/x")],
  ])("on %s leaves nothing out, whatever was recorded", (_, event) => {
    const { status, commands } = runCi(event, "echo failed; exit 1");
    expect(status).toBe(0);
    const names = commands.map(({ command }) => command);
    expect(names).toEqual(
      expect.arrayContaining(SUITES.map((suite) => runs(suite, "--no-skip "))),
    );
    expect(names.join("\n")).not.toContain("dejavu check");
    for (const { command, logins } of commands) {
      expect(logins, command).toEqual([]);
    }
  });

  it.each([
    ["a pull request", github("pull_request", "refs/pull/1/merge")],
    ["a workspace", {}],
  ])("in %s gives a login only to what asks Déjà vu", (_, event) => {
    const { status, commands } = runCi(event);
    expect(status).toBe(0);
    const asks = [...SUITES.map(check), ...SUITES.map((suite) => runs(suite))];
    for (const { command, logins } of commands) {
      expect(logins, command).toEqual(
        asks.includes(command) ? Object.keys(LOGINS) : [],
      );
    }
    expect(commands.map(({ command }) => command)).toEqual(
      expect.arrayContaining([...asks, INSTALL]),
    );
  });

  it.each(SUITES)(
    "stops before it installs anything when a test of %s already failed on this commit",
    (failed) => {
      const { status, commands } = runCi(
        github("pull_request", "refs/pull/1/merge"),
        `case "$*" in *${failed}) echo failed; exit 1;; *) echo passed;; esac`,
      );
      expect(status).toBe(1);
      expect(commands.map(({ command }) => command)).toEqual(
        SUITES.slice(0, SUITES.indexOf(failed) + 1).map(check),
      );
    },
  );

  it("installs and builds nothing for browser tests that all passed on this commit", () => {
    const { status, commands } = runCi(
      github("pull_request", "refs/pull/1/merge"),
      "echo passed",
      { part: "e2e" },
    );
    expect(status).toBe(0);
    expect(commands.map(({ command }) => command)).toEqual([check("e2e")]);
  });

  it.each([
    ["something has to run", "echo run"],
    ["Déjà vu gives no answer", "exit 0"],
    ["Déjà vu says something else", "echo passed; echo run"],
  ])("builds the app before the browser tests when %s", (_, answer) => {
    const { status, commands } = runCi(
      github("pull_request", "refs/pull/1/merge"),
      answer,
      { part: "e2e" },
    );
    expect(status).toBe(0);
    const names = commands.map(({ command }) => command);
    expect(names.filter((name) => !name.startsWith("git "))).toEqual([
      check("e2e"),
      INSTALL,
      "pnpm build",
      runs("e2e"),
    ]);
  });

  it("doesn't test a build of other code: the commit changed during the build", () => {
    const { status, commands } = runCi({}, "echo run", {
      part: "e2e",
      pnpmEnd: `[ "$*" != build ] || echo changed > "${folder}/code"`,
    });
    expect(status).toBe(1);
    const names = commands.map(({ command }) => command);
    expect(names).toContain("pnpm build");
    expect(names).not.toContain(runs("e2e"));
  });
});
