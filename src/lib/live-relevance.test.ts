import { describe, expect, it } from "vitest";
import { affectsPage } from "./live-relevance";

const moved = {
  type: "item",
  projectKey: "APP",
  itemKey: "APP-4",
  change: "moved",
} as const;
const otherProject = {
  type: "item",
  projectKey: "WEB",
  itemKey: "WEB-1",
  change: "moved",
} as const;
const elsewhere = { ...otherProject, change: "progress" } as const;
const project = { type: "project", projectKey: "APP" } as const;

describe("affectsPage", () => {
  it("refreshes a board for its own project only", () => {
    expect(affectsPage(moved, "/projects/APP")).toBe(true);
    expect(affectsPage(project, "/projects/APP")).toBe(true);
    expect(affectsPage(elsewhere, "/projects/APP")).toBe(false);
  });

  it("refreshes an item page for changes in its project", () => {
    expect(affectsPage(moved, "/APP-4")).toBe(true);
    expect(affectsPage(moved, "/APP-9")).toBe(true);
    expect(affectsPage(elsewhere, "/APP-4")).toBe(false);
  });

  it("refreshes overviews on project-level changes", () => {
    for (const path of ["/", "/parked", "/canceled"]) {
      expect(affectsPage(project, path)).toBe(true);
      expect(affectsPage(elsewhere, path)).toBe(false);
    }
  });

  it("refreshes the cross-project lists on any change", () => {
    for (const path of ["/inbox", "/manual", "/in-progress"]) {
      expect(affectsPage(elsewhere, path)).toBe(true);
      expect(affectsPage(project, path)).toBe(true);
    }
  });

  it("refreshes every page when the Inbox count may have changed", () => {
    for (const path of ["/", "/projects/APP", "/APP-4", "/settings"]) {
      expect(affectsPage(otherProject, path)).toBe(true);
      expect(affectsPage({ ...otherProject, change: "questions" }, path)).toBe(
        true,
      );
    }
  });

  it("refreshes every page when an owner's ticket may have become ready (TT-93)", () => {
    // A blocker is merged, a `blocks` link comes or goes, a ticket is new.
    for (const change of ["work", "relation", "created"])
      for (const path of ["/", "/projects/APP", "/APP-4", "/settings"])
        expect(affectsPage({ ...otherProject, change }, path)).toBe(true);
  });

  it("refreshes everything when labels change", () => {
    expect(affectsPage({ type: "labels" }, "/APP-4")).toBe(true);
    expect(affectsPage({ type: "labels" }, "/settings")).toBe(true);
  });

  it("ignores pages it doesn't know", () => {
    expect(affectsPage(moved, "/connect")).toBe(false);
  });
});
