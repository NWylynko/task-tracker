import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** What release.yml decides and writes, run on a real repository. */

const root = path.resolve(import.meta.dirname, "../..");
let repo: string;
let outside: string;

function git(...args: string[]) {
  const { status, stdout, stderr } = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (status !== 0) throw new Error(stderr);
  return stdout.trim();
}

function commit(subject: string, files: Record<string, string> = {}) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), content);
  }
  git("add", "--all");
  git("commit", "--quiet", "--allow-empty", "--message", subject);
  return git("rev-parse", "HEAD");
}

/** A `date` whose clock stands still at `now`, in UTC. It still calculates. */
function clockAt(now: string) {
  const bin = path.join(outside, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, "date"),
    `#!/bin/sh
export PATH="\${PATH#*:}"
case " $* " in *" -d "*) exec date "$@" ;; esac
exec date -d '${now} UTC' "$@"
`,
    { mode: 0o755 },
  );
  return { PATH: `${bin}:${process.env.PATH ?? ""}` };
}

function pick(overrides: Record<string, string> = {}) {
  const output = path.join(outside, "output");
  const summary = path.join(outside, "summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const { status } = spawnSync(path.join(root, "scripts/release-pick"), {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_SHA: git("rev-parse", "HEAD"),
      GITHUB_REPOSITORY: "acme/tracker",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      REASON: "",
      PLANNED_WINDOW: "", // What GitHub gives a scheduled run.
      ...overrides,
    },
  });
  const outputs = readFileSync(output, "utf8");
  return {
    status,
    summary: readFileSync(summary, "utf8"),
    name: /^name=(.*)$/m.exec(outputs)?.[1],
    previous: /^previous=(.*)$/m.exec(outputs)?.[1],
    notes: /^notes<<(\S+)\n([\s\S]*)\n\1$/m.exec(outputs)?.[2] ?? "",
  };
}

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "release-repo-"));
  outside = mkdtempSync(path.join(tmpdir(), "release-run-"));
  git("init", "--quiet", "--initial-branch=main");
  commit("The first version (TT-1) (#1)", {
    "drizzle/0000_init.sql": "select 1;\n",
    "deploy/k8s/service.yaml": "port: 80\n",
    ".env.example": "PUBLIC_URL=http://localhost\n# S3_REGION=auto\n",
  });
});

afterEach(() => {
  rmSync(repo, { recursive: true });
  rmSync(outside, { recursive: true });
});

/** GitHub gives a run by hand both inputs, also the one left out. */
const BY_HAND = {
  GITHUB_EVENT_NAME: "workflow_dispatch",
  PLANNED_WINDOW: "false",
};
const PLANNED = { ...BY_HAND, PLANNED_WINDOW: "true" };
const SCHEDULED = { GITHUB_EVENT_NAME: "schedule" };

describe("a release", () => {
  it("lists what changed since the last one, for whoever deploys it", () => {
    const last = git("rev-parse", "HEAD");
    git("tag", "release-2026-01-01-0515");
    commit("Tickets have colours (TT-7, TT-8) (#2)", {
      "drizzle/0001_colours.sql":
        "-- Previous version: still runs\nselect 1;\n",
      "drizzle/0002_no_names.sql":
        "-- Previous version: breaks, because it reads the names\nselect 1;\n",
      "drizzle/0003_unsaid.sql": "select 1;\n",
    });
    const head = commit("Storage has a region (TT-8) (#3)", {
      "deploy/k8s/service.yaml": "port: 8080\n",
      "deploy/k8s/job.yaml": "kind: Job\n",
      "src/server/env.ts": "export {};\n",
      ".env.example": "# S3_REGION=eu\n# About it.\nNEW_SETTING=\n",
    });

    const { status, name, previous, notes } = pick();
    expect(status).toBe(0);
    expect(name).toMatch(/^release-\d{4}-\d{2}-\d{2}-\d{4}$/);
    expect(previous).toBe("release-2026-01-01-0515");
    expect(notes).toBe(`**Commit:** \`${head}\`
**Follows:** \`release-2026-01-01-0515\` (\`${last}\`), [what changed](https://github.com/acme/tracker/compare/${last}...${head})

### Tickets
TT-7, TT-8

### Commits
- Storage has a region (TT-8) (#3)
- Tickets have colours (TT-7, TT-8) (#2)

### Migrations
- \`0001_colours.sql\`: on the changed database, the version before it still runs
- \`0002_no_names.sql\`: on the changed database, the version before it breaks, because it reads the names
- \`0003_unsaid.sql\`: **not stated** whether the version before it runs on the changed database

### Settings
- new: \`NEW_SETTING\`
- removed: \`PUBLIC_URL\`
- changed: \`S3_REGION\`
- \`src/server/env.ts\` changed: check what it accepts and its defaults

### Files in deploy/k8s
- new: \`deploy/k8s/job.yaml\`
- changed: \`deploy/k8s/service.yaml\``);
  });

  it("says so when there is no migration, setting, file or ticket", () => {
    git("tag", "release-2026-01-01-0515");
    commit("A typo");
    const { notes } = pick();
    expect(notes).toContain("### Tickets\nNone\n");
    expect(notes).toContain("### Migrations\nNo migrations\n");
    expect(notes).toContain("### Settings\nNone\n");
    expect(notes).toMatch(/### Files in deploy\/k8s\nNone$/);
  });

  it("comes after the newest release, and the first one lists everything", () => {
    const first = pick();
    expect(first.previous).toBe("");
    expect(first.notes).toContain("**Follows:** nothing, it is the first");
    expect(first.notes).toContain("- `0000_init.sql`:");
    expect(first.notes).toContain("- The first version (TT-1) (#1)");

    git("tag", "release-2026-01-02-0515");
    commit("Between");
    git("tag", "release-2026-01-10-0515");
    commit("After");
    const next = pick();
    expect(next.previous).toBe("release-2026-01-10-0515");
    expect(next.notes).toContain("### Commits\n- After\n");
  });

  it("is skipped when nothing changed, also when it is urgent", () => {
    git("tag", "release-2026-01-01-0515");
    for (const run of [pick(), pick({ ...BY_HAND, REASON: "It is down" })]) {
      expect(run.status).toBe(0);
      expect(run.name).toBeUndefined();
      expect(run.summary).toContain("Nothing to release");
    }
  });

  it("by hand is a planned window or urgent, never neither or both", () => {
    const urgent = pick({ ...BY_HAND, REASON: "Agents can't sign in" });
    expect(urgent.notes).toContain("**Urgent:** Agents can't sign in\n");

    for (const inputs of [
      { REASON: "" },
      { REASON: "  " },
      { REASON: "Agents can't sign in", PLANNED_WINDOW: "true" },
    ]) {
      const refused = pick({ ...BY_HAND, ...inputs });
      expect(refused.status).toBe(1);
      expect(refused.name).toBeUndefined();
      expect(refused.summary).toContain("either planned-window or a reason");
    }
  });

  it("is refused for another branch, and for a commit before the last one", () => {
    const branch = pick({ GITHUB_REF: "refs/heads/agent/x" });
    expect(branch.status).toBe(1);
    expect(branch.name).toBeUndefined();

    const old = git("rev-parse", "HEAD");
    commit("Newer");
    git("tag", "release-2026-01-01-0515");
    const rerun = pick({ GITHUB_SHA: old });
    expect(rerun.status).toBe(1);
    expect(rerun.name).toBeUndefined();
  });
});

/** The windows of one day, from the cron line in release.yml. */
function scheduledWindows() {
  const workflow = readFileSync(
    path.join(root, ".github/workflows/release.yml"),
    "utf8",
  );
  const cron = /- cron: "(\d+) ([\d,]+) \* \* \*"/.exec(workflow);
  if (!cron) throw new Error("release.yml has no cron line of daily times");
  const [, minute, hours = ""] = cron;
  const starts = hours
    .split(",")
    .map((hour) => Date.UTC(2026, 0, 2, Number(hour), Number(minute)));
  const text = (time: number) =>
    new Date(time).toISOString().slice(0, 16).replace("T", " ");
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? (starts[0] ?? 0) + 24 * 60 * 60 * 1000;
    return {
      start: text(start),
      end: text(end),
      lastMinute: text(end - 60_000),
    };
  });
}

describe("a release window", () => {
  function expectNoSecondRelease(run: ReturnType<typeof pick>) {
    expect(run.status).toBe(0);
    expect(run.name).toBeUndefined();
    expect(run.summary).toContain("Nothing to release");
    expect(run.summary).toContain("window");
  }

  it("started by hand releases new work, with a scheduled run's notes", () => {
    git("tag", "release-2026-01-01-2315");
    commit("New work");
    const clock = clockAt("2026-01-02 05:15");
    const planned = pick({ ...PLANNED, ...clock });
    expect(planned.status).toBe(0);
    expect(planned.name).toBe("release-2026-01-02-0515");
    expect(planned.notes).toContain("- New work\n");
    expect(planned.notes).not.toContain("Urgent");
    expect(planned.notes).toBe(pick({ ...SCHEDULED, ...clock }).notes);
  });

  it("releases once, also with a merge between two starts", () => {
    git("tag", "release-2026-01-02-0516");
    const clock = clockAt("2026-01-02 11:14");
    for (const start of [PLANNED, SCHEDULED]) {
      const again = pick({ ...start, ...clock });
      expect(again.status).toBe(0);
      expect(again.name).toBeUndefined();
    }
    commit("Merged in between");
    for (const start of [PLANNED, SCHEDULED]) {
      expectNoSecondRelease(pick({ ...start, ...clock }));
    }
    const next = pick({ ...PLANNED, ...clockAt("2026-01-02 11:15") });
    expect(next.name).toBe("release-2026-01-02-1115");
  });

  it("lasts past midnight, for a schedule that GitHub starts late", () => {
    git("tag", "release-2025-12-31-2314");
    commit("New work");
    const clock = clockAt("2026-01-01 03:03");
    const late = pick({ ...SCHEDULED, ...clock });
    expect(late.name).toBe("release-2026-01-01-0303");

    git("tag", "release-2025-12-31-2315");
    commit("Merged in between");
    expectNoSecondRelease(pick({ ...SCHEDULED, ...clock }));
  });

  it("doesn't hold up an urgent release, which then is the window's one", () => {
    git("tag", "release-2026-01-02-0516");
    commit("An urgent fix");
    const clock = clockAt("2026-01-02 06:00");
    const urgent = pick({ ...BY_HAND, ...clock, REASON: "It is down" });
    expect(urgent.name).toBe("release-2026-01-02-0600");
    expect(urgent.notes).toContain("**Urgent:** It is down\n");

    git("tag", "release-2026-01-02-0600");
    commit("Merged after it");
    expectNoSecondRelease(
      pick({ ...SCHEDULED, ...clockAt("2026-01-02 09:00") }),
    );
  });

  // One release at each start: nothing until the minute before the next one.
  it.each(scheduledWindows())(
    "lasts from $start to $end, as in release.yml's schedule",
    ({ start, end, lastMinute }) => {
      git("tag", `release-${start.replace(" ", "-").replace(":", "")}`);
      commit("Merged after it");
      expectNoSecondRelease(pick({ ...PLANNED, ...clockAt(lastMinute) }));
      const next = pick({ ...PLANNED, ...clockAt(end) });
      expect(next.name).toBe(
        `release-${end.replace(" ", "-").replace(":", "")}`,
      );
    },
  );
});

describe("migrations", () => {
  it("each say whether the version before still runs on the changed database", () => {
    const directory = path.join(root, "drizzle");
    const unsaid = readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      // Up to 0013 they were live before this rule.
      .filter((name) => name > "0014")
      .filter(
        (name) =>
          !/^-- Previous version: (still runs|breaks, because .+)$/m.test(
            readFileSync(path.join(directory, name), "utf8"),
          ),
      );
    expect(unsaid).toEqual([]);
  });
});
