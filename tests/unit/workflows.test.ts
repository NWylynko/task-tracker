import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** The CI rules in AGENTS.md, so a change that breaks one fails a check. */

const directory = path.resolve(import.meta.dirname, "../../.github/workflows");
const workflows = readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({
    name,
    source: readFileSync(path.join(directory, name), "utf8"),
  }));

/** Each job's block of YAML, by its id. */
function jobsOf(source: string): Map<string, string> {
  const [, body = ""] = source.split(/^jobs:\n/m);
  const parts = body.split(/^ {2}([\w-]+):\n/m).slice(1);
  const jobs = new Map<string, string>();
  for (let index = 0; index < parts.length; index += 2) {
    jobs.set(parts[index] ?? "", parts[index + 1] ?? "");
  }
  return jobs;
}

/** The image ADM starts agents from. Read in the tests, so a missing file fails them. */
const devImageFile = () =>
  readFileSync(path.resolve(import.meta.dirname, "../../.dev-image"), "utf8");

const ci = workflows.find(({ name }) => name === "ci.yml")?.source ?? "";
const ONLY_ON_MAIN =
  "    if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n";
/** A release: main, on the schedule or by hand, and only if there is one to make. */
const ONLY_A_RELEASE =
  "    if: github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && needs.pick.outputs.name != ''\n";
/** ci.yml's image: a push to main, or a release, which runs ci.yml. */
const MAIN_OR_A_RELEASE =
  "    if: github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')\n";

/**
 * The only jobs with GitHub's `id-token: write`, and all that each may do. It
 * proves to Déjà vu which repository asks, and can't write anything on GitHub.
 */
const DEJAVU_LOGIN = new Map([
  ["ci.yml verify", ["contents: read", "id-token: write"]],
  ["ci.yml e2e", ["contents: read", "id-token: write"]],
  [
    "release.yml tests",
    ["contents: read", "packages: write", "id-token: write"],
  ],
  ["deleted-branches.yml report", ["id-token: write"]],
]);

/** What a job may do, without comments. */
function permissionsOf(block: string): string[] {
  const [, list = ""] =
    /^ {4}permissions:\n((?: {6,}.*\n|\s*#.*\n)*)/m.exec(block) ?? [];
  return list
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean);
}

describe.each(workflows)("$name", ({ name, source }) => {
  it("pins every action to a commit, with its tag in a comment", () => {
    for (const line of source.split("\n")) {
      if (!/^\s*(- )?uses:/.test(line)) continue;
      // This repository's own workflow, which runs at the same commit.
      if (line === "    uses: ./.github/workflows/ci.yml") continue;
      expect(line).toMatch(/uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it("grants nothing by default, and each job declares its permissions", () => {
    expect(source).toMatch(/^permissions: \{\}$/m);
    const jobs = jobsOf(source);
    expect(jobs.size).toBeGreaterThan(0);
    for (const [job, block] of jobs) {
      expect(block, job).toMatch(/^ {4}permissions:\n/m);
    }
  });

  it("gives write access only to jobs that run on main alone, and Déjà vu's login", () => {
    expect(source).not.toMatch(/write-all/);
    for (const [job, block] of jobsOf(source)) {
      const granted = permissionsOf(block);
      const login = DEJAVU_LOGIN.get(`${name} ${job}`);
      if (login) expect(granted, job).toEqual(login);
      else expect(granted, job).not.toContain("id-token: write");
      const rest = block.replace(/^ {6}id-token: write( #.*)?$/m, "");
      if (/: *["']?write\b/.test(rest)) {
        const [condition] = /^ {4}if:.*\n/m.exec(block) ?? [];
        expect(
          [ONLY_ON_MAIN, ONLY_A_RELEASE, MAIN_OR_A_RELEASE],
          job,
        ).toContain(condition);
      }
    }
  });
});

describe(".dev-image", () => {
  it("is one line: the published dev image with its full digest", () => {
    expect(devImageFile()).toMatch(
      /^ghcr\.io\/nwylynko\/task-tracker-dev:sha-[0-9a-f]{12}@sha256:[0-9a-f]{64}\n$/,
    );
  });

  it("names the image of every job that runs in a dev image, and its DEV_IMAGE", () => {
    const image = devImageFile().trimEnd();
    for (const { name, source } of workflows) {
      for (const [job, block] of jobsOf(source)) {
        const named = [
          ...block.matchAll(
            /^ *(image|container|DEV_IMAGE): *["']?([^\s"']*task-tracker-dev[^\s"']*)/gm,
          ),
        ];
        for (const [, , used] of named) {
          expect(used, `${name} ${job}`).toBe(image);
        }
        if (!named.some(([, key]) => key !== "DEV_IMAGE")) continue;
        // Without it scripts/dejavu runs every test and saves nothing.
        const [, env = ""] = /^ {4}env:\n((?: {6}.*\n)*)/m.exec(block) ?? [];
        expect(env, `${name} ${job}`).toContain(`      DEV_IMAGE: ${image}\n`);
        expect(block.match(/\bDEV_IMAGE\b/g), `${name} ${job}`).toHaveLength(1);
      }
    }
  });
});

describe("ci.yml", () => {
  it("publishes and promotes only on main, after the secret scan", () => {
    const jobs = jobsOf(ci);
    expect(jobs.get("publish")).toContain("push=true");
    expect(jobs.get("publish")).toContain(MAIN_OR_A_RELEASE);
    expect(jobs.get("promote")).toContain(ONLY_ON_MAIN);
    expect(jobs.get("promote")).toMatch(/needs: \[.*secrets.*publish.*\]/);
    expect(jobs.get("image")).not.toMatch(/push=|login-action|secrets\./);
  });

  it("tags a merge by its commit only, with nothing production uses", () => {
    expect(ci.match(/-t "\$IMAGE[^\n]*/g)).toEqual([
      '-t "$IMAGE:sha-${GITHUB_SHA::7}" \\',
    ]);
    expect(ci).not.toMatch(/:latest|release-/);
  });

  it("tests in the image that .dev-image names, installing no tools", () => {
    const jobs = jobsOf(ci);
    const image = devImageFile().trimEnd();
    for (const name of ["verify", "e2e"]) {
      const job = jobs.get(name) ?? "";
      expect(job, name).toContain(`- run: pnpm run ci ${name}\n`);
      expect(job, name).not.toMatch(
        /setup-|corepack|playwright install|apt-get/,
      );
      expect(job, name).toContain(`    container:\n      image: ${image}\n`);
    }
  });

  it("tests a pull request's own commit, as its agent did", () => {
    for (const name of ["verify", "e2e"]) {
      expect(jobsOf(ci).get(name), name).toContain(
        "          ref: ${{ github.event.pull_request.head.sha || github.sha }}\n",
      );
    }
  });

  it.each(["verify", "e2e"])(
    "shows Déjà vu's login only to the step that runs the tests: %s",
    (name) => {
      const [, list = ""] = (jobsOf(ci).get(name) ?? "").split(
        /^ {4}steps:\n/m,
      );
      const steps = list.split(/^ {6}- /m).slice(1);
      const commands = steps.filter((step) => /^(?: {8})?run: /m.test(step));
      expect(commands).toHaveLength(2);
      for (const step of commands) {
        if (step.startsWith(`run: pnpm run ci ${name}\n`)) continue;
        expect(step).toContain(
          "shell: env -u ACTIONS_ID_TOKEN_REQUEST_URL -u ACTIONS_ID_TOKEN_REQUEST_TOKEN bash -e {0}\n",
        );
      }
    },
  );

  it("scans for secrets on every run", () => {
    const secrets = jobsOf(ci).get("secrets") ?? "";
    expect(secrets).toContain("gitleaks/gitleaks:");
    expect(secrets).toContain("--ignore-gitleaks-allow");
    expect(secrets).toContain("--exit-code 1");
    expect(secrets).not.toMatch(/^ {4}if:|continue-on-error/m);
  });
});

describe("release.yml", () => {
  const source =
    workflows.find(({ name }) => name === "release.yml")?.source ?? "";
  const jobs = jobsOf(source);

  it("starts four times a day, never when Clubhouse does, or by hand", () => {
    const [, triggers = ""] = /^on:\n([\s\S]*?)^\S/m.exec(source) ?? [];
    expect(triggers.match(/^ {2}\w+:/gm)).toEqual([
      "  schedule:",
      "  workflow_dispatch:",
    ]);
    expect(triggers).toContain('- cron: "15 5,11,17,23 * * *"\n');
    // Neither is required: scripts/release-pick wants exactly one of them.
    expect(triggers.match(/^ {6}[\w-]+:/gm)).toEqual([
      "      planned-window:",
      "      reason:",
    ]);
    expect(triggers).toMatch(
      /planned-window:\n(?: {8}.*\n)* {8}type: boolean\n {8}default: false\n/,
    );
    const pick = jobs.get("pick") ?? "";
    expect(pick).toContain("PLANNED_WINDOW: ${{ inputs.planned-window }}\n");
    expect(pick).toContain("REASON: ${{ inputs.reason }}\n");
  });

  it("releases only after every check in ci.yml and a start of the image", () => {
    const tests = jobs.get("tests") ?? "";
    expect(tests).toContain(ONLY_A_RELEASE);
    expect(tests).toContain("    uses: ./.github/workflows/ci.yml\n");
    expect(jobs.get("image-starts")).toContain(
      "${{ needs.tests.outputs.digest }}",
    );
    const release = jobs.get("release") ?? "";
    expect(release).toContain("    needs: [pick, tests, image-starts]\n");
    expect(release).toContain(ONLY_A_RELEASE);
    expect(source).not.toMatch(
      /continue-on-error|always\(\)|cancelled\(\)|failure\(\)/,
    );
  });

  it("starts: it grants every permission that a job in ci.yml asks for", () => {
    // GitHub doesn't start a run whose called workflow asks for more.
    const asked = (block: string): string[] =>
      /^ {4}permissions:\n((?: {6}.*\n)+)/m
        .exec(block)?.[1]
        ?.match(/[\w-]+: (?:read|write)/g) ?? [];
    const granted = asked(jobs.get("tests") ?? "");
    for (const [job, block] of jobsOf(ci)) {
      expect(asked(block).length, job).toBeGreaterThan(0);
      for (const permission of asked(block)) {
        const enough = [permission, permission.replace("read", "write")];
        expect(
          enough.some((one) => granted.includes(one)),
          `${job} asks for ${permission}`,
        ).toBe(true);
      }
    }
  });

  it("can't ask ci.yml to leave anything out", () => {
    expect(jobs.get("tests")).not.toMatch(/^ {4}(with|secrets):/m);
    expect(ci).toMatch(/^ {2}workflow_call:\n {4}outputs:\n/m);
    expect(ci).not.toMatch(/inputs\./);
  });

  it("tags the tested digest, without building or running repository code", () => {
    const release = jobs.get("release") ?? "";
    expect(release).toContain("DIGEST: ${{ needs.tests.outputs.digest }}\n");
    expect(release).not.toMatch(/actions\/checkout|build-push-action/);
    for (const [job, block] of jobs) {
      if (job === "release") continue;
      expect(block, job).not.toMatch(/imagetools|gh release|contents: write/);
    }
  });
});

describe("dev-image.yml", () => {
  const source =
    workflows.find(({ name }) => name === "dev-image.yml")?.source ?? "";

  it("publishes only on main, and only the image that passed", () => {
    const jobs = jobsOf(source);
    const build = jobs.get("dev-image") ?? "";
    expect(build).toContain("dev-image/smoke-test ");
    expect(build).not.toMatch(/push=|login|secrets\.|github\.token/);
    expect(build).not.toContain("continue-on-error");
    const publish = jobs.get("publish-dev-image") ?? "";
    expect(publish).toContain("    needs: dev-image\n");
    expect(publish).toContain(ONLY_ON_MAIN);
    expect(publish).not.toContain("actions/checkout");
  });
});

describe("workflow-guard.yml", () => {
  it("is the only pull_request_target workflow, and never runs PR code", () => {
    const targets = workflows.filter(({ source }) =>
      /^ {2}pull_request_target:/m.test(source),
    );
    expect(targets.map(({ name }) => name)).toEqual(["workflow-guard.yml"]);
    for (const { source } of targets) expect(source).not.toMatch(/uses:/);
  });
});

describe("deleted-branches.yml", () => {
  const source =
    workflows.find(({ name }) => name === "deleted-branches.yml")?.source ?? "";

  it("runs for deleted branches alone, and none of the repository's code", () => {
    expect(source).toMatch(/^on: delete$/m);
    expect([...jobsOf(source).keys()]).toEqual(["report"]);
    const uses = [...source.matchAll(/uses: ([^@]+)@/g)].map(
      ([, name]) => name,
    );
    expect(uses).toEqual(["NWylynko/deja-vu/deleted-branch"]);
    expect(source).not.toMatch(/\brun:/);
  });
});
