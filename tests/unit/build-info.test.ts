import { describe, expect, it } from "vitest";
import { buildInfo, commitUrl, healthPayload } from "@/lib/build-info";

const SHA = "7cd7143a1b2c3d4e5f60718293a4b5c6d7e8f901";
const BUILT = "2026-12-14T22:00:00.000Z";

describe("healthPayload", () => {
  it("reports the short commit and build time of an image build", () => {
    expect(healthPayload(buildInfo(SHA, BUILT))).toEqual({
      status: "ok",
      version: "7cd7143",
      builtAt: BUILT,
    });
  });

  it("reports dev when built without a commit", () => {
    expect(healthPayload(buildInfo("", BUILT))).toEqual({
      status: "ok",
      version: "dev",
      builtAt: BUILT,
    });
    expect(buildInfo(undefined, undefined)).toEqual({
      sha: null,
      version: "dev",
      builtAt: null,
    });
  });

  it("ignores values that aren't a commit or a date", () => {
    expect(buildInfo("main; rm -rf /", "yesterday")).toEqual({
      sha: null,
      version: "dev",
      builtAt: null,
    });
  });

  it("normalises the commit", () => {
    expect(buildInfo(` ${SHA.toUpperCase()}\n`, BUILT).sha).toBe(SHA);
  });
});

describe("commitUrl", () => {
  it("links to the commit on GitHub", () => {
    expect(commitUrl(buildInfo(SHA, BUILT))).toBe(
      `https://github.com/NWylynko/task-tracker/commit/${SHA}`,
    );
  });

  it("has no link for a dev build", () => {
    expect(commitUrl(buildInfo(undefined, BUILT))).toBeNull();
  });
});
