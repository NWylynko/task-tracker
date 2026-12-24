import { expect, test } from "./fixtures";

test("fails on purpose, to show a recorded failure (TT-69)", async ({
  page,
}) => {
  await page.goto("/");
  expect(await page.title()).toBe("not this");
});
