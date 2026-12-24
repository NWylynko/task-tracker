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
 * Runs the real scripts/ci.ts, with stand-ins for `pnpm` and `scripts/dejavu`
 * that write down each command and which logins it was given.
 */

const CI = path.resolve(import.meta.dirname, "../../scripts/ci.ts");
const LOGINS = {
  DEJAVU_TOKEN: "stand-in",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://login.invalid/?job=1",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "stand-in",
};
const CHECK = "dejavu check --suites unit,integration";
const tests = (option = "") =>
  ["unit", "integration"].map(
    (suite) =>
      `pnpm exec scripts/dejavu run --suite ${suite} ${option}-- vitest run --project ${suite}`,
  );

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

/** Runs `pnpm run ci verify`, and gives each command with the logins it saw. */
function runCi(event: Record<string, string>, dejavuEnd = "echo run") {
  standIn("bin/pnpm", "pnpm");
  standIn("scripts/dejavu", "dejavu", dejavuEnd);
  const { status } = spawnSync(process.execPath, [CI, "verify"], {
    cwd: folder,
    env: {
      NODE_ENV: "test",
      PATH: `${folder}/bin:${process.env.PATH ?? ""}`,
      TEST_DATABASE_URL: "postgres://unused.invalid/unused",
      TEST_S3_ENDPOINT: "http://unused.invalid",
      ...LOGINS,
      ...event,
    },
  });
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
    expect(names).toEqual(expect.arrayContaining(tests("--no-skip ")));
    expect(names).not.toContain(CHECK);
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
    const asks = [CHECK, ...tests()];
    for (const { command, logins } of commands) {
      expect(logins, command).toEqual(
        asks.includes(command) ? Object.keys(LOGINS) : [],
      );
    }
    expect(commands.map(({ command }) => command)).toEqual(
      expect.arrayContaining([...asks, "pnpm install --frozen-lockfile"]),
    );
  });

  it("stops before it installs anything when a test already failed on this commit", () => {
    const { status, commands } = runCi(
      github("pull_request", "refs/pull/1/merge"),
      "echo failed; exit 1",
    );
    expect(status).toBe(1);
    expect(commands.map(({ command }) => command)).toEqual([CHECK]);
  });
});
