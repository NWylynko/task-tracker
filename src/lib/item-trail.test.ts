import { describe, expect, it } from "vitest";
import { parseTrails, trailNeighbours } from "./item-trail";

describe("item trails (TT-26)", () => {
  it("steps through the list and stops at either end", () => {
    const trails = [["A-1", "A-3", "A-2"]];
    expect(trailNeighbours(trails, "A-1")).toEqual({
      previous: null,
      next: "A-3",
    });
    expect(trailNeighbours(trails, "A-3")).toEqual({
      previous: "A-1",
      next: "A-2",
    });
    expect(trailNeighbours(trails, "A-2")).toEqual({
      previous: "A-3",
      next: null,
    });
  });

  it("uses the newest list that holds the ticket", () => {
    const trails = [["A-9"], ["A-1", "B-1"], ["A-1", "A-2"]];
    expect(trailNeighbours(trails, "A-1")?.next).toBe("B-1");
    expect(trailNeighbours(trails, "A-2")?.previous).toBe("A-1");
    expect(trailNeighbours(trails, "A-7")).toBeNull();
  });

  it("ignores anything unexpected in storage", () => {
    for (const raw of ["", "nonsense", "{}", "null", '["A-1"]', "[[1]]"]) {
      expect(parseTrails(raw)).toEqual([]);
    }
    expect(parseTrails('[["A-1"],7]')).toEqual([["A-1"]]);
  });
});
