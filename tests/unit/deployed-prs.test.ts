import { describe, expect, it } from "vitest";
import { OWN_REPO, isDeployed, pullsInBuild } from "@/server/deployed-prs";

const pull = (number: number, sha: string | null, merged = true) => ({
  number,
  merged_at: merged ? "2026-12-22T00:00:00Z" : null,
  merge_commit_sha: sha,
});

describe("which PRs are deployed (TT-7)", () => {
  it("are the merged ones whose merge commit is in the running build", async () => {
    const asked: string[] = [];
    const deployed = await pullsInBuild("abc1234", (path) => {
      asked.push(path);
      return Promise.resolve(
        path.startsWith("commits")
          ? [{ sha: "c2" }, { sha: "c1" }]
          : [pull(4, "c3"), pull(3, "c2"), pull(2, "c1", false), pull(1, "c1")],
      );
    });
    expect([...deployed].sort()).toEqual([1, 3]);
    expect(asked[0]).toContain("sha=abc1234");
  });

  it("refuses an answer it doesn't understand", async () => {
    await expect(
      pullsInBuild("abc1234", () => Promise.resolve({ message: "no" })),
    ).rejects.toThrow();
  });

  it("flag a ticket only when all its merged PRs are", () => {
    const record = (prNumber: number | null, state = "merged") => ({
      repo: OWN_REPO.toUpperCase(),
      prNumber,
      state,
    });
    const deployed = new Set([1, 3]);
    expect(isDeployed([record(1), record(3)], deployed)).toBe(true);
    expect(isDeployed([record(1), record(9, "closed")], deployed)).toBe(true);
    expect(isDeployed([record(1), record(4)], deployed)).toBe(false);
    expect(isDeployed([record(null)], deployed)).toBe(false);
    expect(isDeployed([], deployed)).toBe(false);
    // Another repository's PR 1 is not this tracker's.
    expect(isDeployed([{ ...record(1), repo: "acme/web" }], deployed)).toBe(
      false,
    );
  });
});
