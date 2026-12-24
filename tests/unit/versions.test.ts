import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { POSTGRES_IMAGE } from "../support/postgres";
import { DEV_S3 } from "../support/s3";

/**
 * Agents and CI run the same versions. Where one can't be written in a single
 * place, this compares the copies.
 */

const read = (file: string) =>
  readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8");

/** Every match of the pattern's group, so that a copy that is missed fails. */
const all = (file: string, pattern: RegExp) =>
  [...read(file).matchAll(pattern)].map((match) => match[1]);

const devImage = (argument: string) =>
  all(
    "dev-image/Dockerfile",
    new RegExp(`^ARG ${argument}="?([^"\\n]+)`, "gm"),
  );

describe("the dev image", () => {
  it("has the production image's Node", () => {
    const production = all("Dockerfile", /^ARG NODE_VERSION=(.+)$/gm);
    expect(production).toHaveLength(1);
    expect(devImage("NODE_VERSION")).toEqual(production);
  });

  it("has the Node that dejavu.json names, or no test result is saved", () => {
    const languages = all("dejavu.json", /"language": "node@([^"]+)"/g);
    expect(languages.length).toBeGreaterThan(0);
    expect(new Set(languages)).toEqual(new Set(devImage("NODE_VERSION")));
  });

  it("has the pnpm that package.json names", () => {
    const names = all("package.json", /"packageManager": "pnpm@([^"+]+)/g);
    expect(names).toHaveLength(1);
    expect(devImage("PNPM_VERSION")).toEqual(names);
  });

  it("has the browser of the lockfile's Playwright", () => {
    const [playwright] = all(
      "pnpm-lock.yaml",
      /^ {2}'@playwright\/test@([^']+)':$/gm,
    );
    expect(playwright).toBeDefined();
    expect(devImage("PLAYWRIGHT_VERSIONS")[0]?.split(" ")).toContain(
      playwright,
    );
  });

  it("starts from an ADM release pinned by digest", () => {
    expect(read("dev-image/Dockerfile")).toMatch(
      /^FROM \S+\/adm-code:sha-[0-9a-f]{12}@sha256:[0-9a-f]{64}$/m,
    );
  });
});

describe("dejavu.json", () => {
  it("has the commands of package.json, or no test result is saved", () => {
    const { suites } = JSON.parse(read("dejavu.json")) as {
      suites: Record<string, { command: string[] }>;
    };
    const { scripts } = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(Object.keys(suites)).toEqual(["unit", "integration", "e2e"]);
    for (const [suite, { command }] of Object.entries(suites)) {
      // The browser tests use a build that can be of older code. Only
      // `pnpm run ci`, which has just made it, may save their results.
      const dejavu =
        suite === "e2e" ? "" : `scripts/dejavu run --suite ${suite} -- `;
      expect(scripts[`test:${suite}`]).toBe(dejavu + command.join(" "));
    }
  });
});

describe("Postgres and S3", () => {
  const services = [
    {
      name: "Postgres",
      image: POSTGRES_IMAGE,
      pattern: /image: (postgres:.+)$/gm,
    },
    {
      name: "versitygw",
      image: DEV_S3.image,
      pattern: /image: (versity\/.+)$/gm,
    },
  ];

  it.each(services)(
    "$name is the same in the tests, docker-compose and CI",
    ({ image, pattern }) => {
      expect(image).toMatch(/:[\w.-]+@sha256:[0-9a-f]{64}$/);
      expect(all("docker-compose.yml", pattern)).toEqual([image]);
      const ci = all(".github/workflows/ci.yml", pattern);
      expect(ci.length).toBeGreaterThan(0);
      expect(new Set(ci)).toEqual(new Set([image]));
    },
  );

  it("versitygw is the version the Kubernetes storage runs", () => {
    const [deployed] = all(
      "deploy/k8s/storage/kustomization.yaml",
      /name: versity\/versitygw\n\s+newTag: (\S+)/g,
    );
    expect(DEV_S3.image.split("@")[0]).toBe(
      `versity/versitygw:${deployed ?? ""}`,
    );
  });
});
