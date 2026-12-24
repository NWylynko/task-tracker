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

const ci = workflows.find(({ name }) => name === "ci.yml")?.source ?? "";
const ONLY_ON_MAIN =
  "    if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n";

describe.each(workflows)("$name", ({ source }) => {
  it("pins every action to a commit, with its tag in a comment", () => {
    for (const line of source.split("\n")) {
      if (!/^\s*(- )?uses:/.test(line)) continue;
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

  it("gives write access only to jobs that run on main alone", () => {
    expect(source).not.toMatch(/write-all/);
    for (const [job, block] of jobsOf(source)) {
      if (/^\s+[\w-]+: write$/m.test(block)) {
        expect(block, job).toContain(ONLY_ON_MAIN);
      }
    }
  });
});

describe("ci.yml", () => {
  it("publishes and promotes only on main, after the secret scan", () => {
    const jobs = jobsOf(ci);
    expect(jobs.get("publish")).toContain("push=true");
    expect(jobs.get("publish")).toContain(ONLY_ON_MAIN);
    expect(jobs.get("promote")).toContain(ONLY_ON_MAIN);
    expect(jobs.get("promote")).toMatch(/needs: \[.*secrets.*publish.*\]/);
    expect(jobs.get("image")).not.toMatch(/push=|login-action|secrets\./);
  });

  it("tests in the published dev image, one build of it, installing no tools", () => {
    const jobs = jobsOf(ci);
    const images = ["verify", "e2e"].map((name) => {
      const job = jobs.get(name) ?? "";
      expect(job, name).toContain(`- run: pnpm run ci ${name}\n`);
      expect(job, name).not.toMatch(
        /setup-|corepack|playwright install|apt-get/,
      );
      return /^ {4}container:\n {6}image: (.+)$/m.exec(job)?.[1];
    });
    expect(images[0]).toMatch(
      /^ghcr\.io\/nwylynko\/task-tracker-dev:sha-[0-9a-f]{12}@sha256:[0-9a-f]{64}$/,
    );
    expect(images[1]).toBe(images[0]);
  });

  it("scans for secrets on every run", () => {
    const secrets = jobsOf(ci).get("secrets") ?? "";
    expect(secrets).toContain("gitleaks/gitleaks:");
    expect(secrets).toContain("--ignore-gitleaks-allow");
    expect(secrets).toContain("--exit-code 1");
    expect(secrets).not.toMatch(/^ {4}if:|continue-on-error/m);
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
