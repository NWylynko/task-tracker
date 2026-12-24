import { expect, it } from "vitest";

it("fails on purpose, to show a recorded failure (TT-68)", () => {
  expect("this commit").toBe("fixed");
});
