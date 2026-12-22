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
const project = { type: "project", projectKey: "APP" } as const;

describe("affectsPage", () => {
  it("refreshes a board for its own project only", () => {
    expect(affectsPage(moved, "/projects/APP")).toBe(true);
    expect(affectsPage(project, "/projects/APP")).toBe(true);
    expect(affectsPage(otherProject, "/projects/APP")).toBe(false);
  });

  it("refreshes an item page for changes in its project", () => {
    expect(affectsPage(moved, "/APP-4")).toBe(true);
    expect(affectsPage(moved, "/APP-9")).toBe(true);
    expect(affectsPage(otherProject, "/APP-4")).toBe(false);
  });

  it("refreshes overviews on project-level changes", () => {
    for (const path of ["/", "/parked", "/canceled"]) {
      expect(affectsPage(project, path)).toBe(true);
      expect(affectsPage(moved, path)).toBe(false);
    }
  });

  it("refreshes the cross-project lists on any change", () => {
    for (const path of ["/manual", "/in-progress"]) {
      expect(affectsPage(moved, path)).toBe(true);
      expect(affectsPage(project, path)).toBe(true);
    }
  });

  it("refreshes everything when labels change", () => {
    expect(affectsPage({ type: "labels" }, "/APP-4")).toBe(true);
    expect(affectsPage({ type: "labels" }, "/settings")).toBe(true);
  });

  it("ignores pages it doesn't know", () => {
    expect(affectsPage(moved, "/connect")).toBe(false);
  });
});
