import { describe, expect, it } from "vitest";
import { KeptPages } from "@/lib/kept-pages";
import type { TrackerEvent } from "@/server/domain/events";

const PAGE = "http://tracker.test/APP-1";
const progress = (projectKey: string): TrackerEvent => ({
  type: "item",
  projectKey,
  itemKey: `${projectKey}-1`,
  change: "progress",
});

describe("a page kept for Back and Forward (TT-79)", () => {
  it("is outdated after a change that affects it, until the next refresh", () => {
    const kept = new KeptPages();
    expect(kept.isOutdated(PAGE)).toBe(false);
    kept.changed(progress("OTHER"));
    expect(kept.isOutdated(PAGE)).toBe(false);
    kept.changed(progress("APP"));
    kept.changed(progress("OTHER"));
    expect(kept.isOutdated(PAGE)).toBe(true);
    kept.refreshed();
    expect(kept.isOutdated(PAGE)).toBe(false);
  });

  it("isn't outdated by a change from before a link opened it", () => {
    const kept = new KeptPages();
    kept.changed(progress("APP"));
    kept.open(PAGE, kept.now());
    expect(kept.isOutdated(PAGE)).toBe(false);
    expect(kept.isOutdated(`${PAGE}?other=1`)).toBe(true);
    kept.changed(progress("APP"));
    expect(kept.isOutdated(PAGE)).toBe(true);
  });

  it("is outdated by a change from while the link was opening it", () => {
    const kept = new KeptPages();
    const since = kept.now();
    kept.changed(progress("APP"));
    kept.open(PAGE, since);
    expect(kept.isOutdated(PAGE)).toBe(true);
  });
});
