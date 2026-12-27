import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { Page } from "@playwright/test";
import postgres from "postgres";
import { runMigrations } from "../../scripts/migrate";
import { installFakeClock } from "../support/fake-clock";
import { accessToken, expect, test } from "./fixtures";
import { appEnv } from "./support/app-env";
import { callActionAt } from "./support/server-actions";
import { DATABASE_URL, READY_PORT, READY_URL } from "./support/settings";

/**
 * TT-93: the Manual page and its badge hold only what the owner can do now.
 * The app is a server of this file's own, on a database of its own: the badge
 * counts every project, and the test sets the clock.
 */

// One after the other: they share that server.
test.describe.configure({ mode: "default" });

let app: ChildProcess;
let clock: Awaited<ReturnType<typeof installFakeClock>>;

test.beforeAll(async () => {
  const url = new URL(DATABASE_URL);
  url.pathname = "/tracker_e2e_ready";
  const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await admin`drop database if exists tracker_e2e_ready with (force)`;
  await admin`create database tracker_e2e_ready`;
  await admin.end();
  await runMigrations(
    url.href,
    path.resolve(import.meta.dirname, "../../drizzle"),
  );
  clock = await installFakeClock(url.href);
  await clock.set("2026-12-27T12:00:00-05:00");
  app = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      ...appEnv,
      DATABASE_URL: url.href,
      PORT: String(READY_PORT),
      PUBLIC_URL: READY_URL,
    },
    stdio: "inherit",
  });
  await expect
    .poll(() =>
      fetch(`${READY_URL}/readyz`).then(
        (response) => response.status,
        () => "refused",
      ),
    )
    .toBe(200);
});

test.afterAll(async () => {
  app.kill("SIGKILL");
  await clock.close();
});

/** The owner does something in another window. */
async function act(page: Page, action: string, input: Record<string, unknown>) {
  const answer = await callActionAt(
    page.request,
    `${READY_URL}/settings`,
    await accessToken(),
    action,
    input,
  );
  expect(answer).toContain('"ok":true');
}

/** A project with these tickets: KEY-1, KEY-2 and so on. */
async function project(
  page: Page,
  key: string,
  tickets: Record<string, unknown>[],
) {
  await act(page, "createProjectAction", { key, name: `Project ${key}` });
  for (const ticket of tickets)
    await act(page, "createItemAction", {
      project: key,
      type: "improvement",
      status: "todo",
      owner: true,
      ...ticket,
    });
}

const live = (page: Page) =>
  expect(page.getByTestId("live-status")).toHaveAttribute("data-state", "live");
const keysIn = (page: Page, list: string) =>
  page
    .getByRole("list", { name: list, exact: true })
    .getByRole("button", { name: /^Done: / })
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")?.slice(6)),
    );
const manualLink = (page: Page) =>
  page
    .getByRole("navigation", { name: "Main" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Manual", exact: true }) });

test("open pages follow as blockers finish and a day starts", async ({
  page,
  context,
}) => {
  test.slow();
  await project(page, "HOME", [
    { title: "Renew the domain" },
    { title: "Build the new site", owner: false },
    { title: "Point the DNS at it" },
    { title: "Cancel the old plan", readyOn: "2027-01-05" },
    { title: "Pay the invoice", readyOn: "2026-12-28" },
    { title: "Look at the backup", waitingFor: "the first backup is checked" },
  ]);
  const block = { from: "HOME-2", to: "HOME-3", kind: "blocks" };
  await act(page, "linkItemsAction", block);

  // A page that shows only the badge follows too.
  const elsewhere = await context.newPage();
  for (const [tab, address] of [
    [page, "/manual"],
    [elsewhere, "/settings"],
  ] as const) {
    await tab.goto(`${READY_URL}${address}`);
    await live(tab);
    await tab.evaluate(() => {
      document.body.dataset.notReloaded = "true";
    });
  }
  const shows = async (ready: string[], later: string[]) => {
    await expect.poll(() => keysIn(page, "Manual tasks")).toEqual(ready);
    await expect.poll(() => keysIn(page, "Later")).toEqual(later);
    for (const tab of [page, elsewhere])
      await expect(manualLink(tab)).toHaveText(`Manual${String(ready.length)}`);
  };
  await shows(["HOME-1"], ["HOME-5", "HOME-4", "HOME-3", "HOME-6"]);
  const later = page.getByRole("list", { name: "Later", exact: true });
  await expect(later).toContainText("From Mon, Dec 28, 2026");
  await expect(later).toContainText("Waits for the first backup is checked");
  await expect(
    later.getByRole("link", { name: "HOME-2", exact: true }),
  ).toHaveAttribute("href", "/HOME-2");

  await act(page, "unlinkItemsAction", block);
  await shows(["HOME-1", "HOME-3"], ["HOME-5", "HOME-4", "HOME-6"]);
  await act(page, "linkItemsAction", block);
  await shows(["HOME-1"], ["HOME-5", "HOME-4", "HOME-3", "HOME-6"]);
  await act(page, "moveItemAction", { key: "HOME-2", to: "live" });
  await shows(["HOME-1", "HOME-3"], ["HOME-5", "HOME-4", "HOME-6"]);
  for (const tab of [page, elsewhere])
    await expect(tab.locator("body")).toHaveAttribute("data-not-reloaded");

  // Midnight in Toronto. Nothing is saved, so no event says so.
  await clock.set("2026-12-27T23:59:45-05:00");
  for (const tab of [page, elsewhere]) {
    await tab.reload();
    await live(tab);
    await tab.evaluate(() => {
      document.body.dataset.notReloaded = "true";
    });
  }
  await shows(["HOME-1", "HOME-3"], ["HOME-5", "HOME-4", "HOME-6"]);
  await expect(later.getByText("Pay the invoice")).toBeHidden({
    timeout: 25_000,
  });
  await shows(["HOME-1", "HOME-3", "HOME-5"], ["HOME-4", "HOME-6"]);
  for (const tab of [page, elsewhere])
    await expect(tab.locator("body")).toHaveAttribute("data-not-reloaded");
});

test("the owner puts a ticket off and takes it back, on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await clock.set("2026-12-27T12:00:00-05:00");
  await project(page, "PHONE", [{ title: "Call the bank" }]);
  await page.goto(`${READY_URL}/PHONE-1`);
  const day = page.getByLabel("Not before", { exact: true });
  const text = page.getByLabel("Waits for", { exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const history = page.getByRole("list", { name: "History" });

  await expect(save).toBeHidden();
  await day.fill("2026-12-29");
  await save.click();
  await expect(history).toContainText("put it off until Tue, Dec 29, 2026");
  await expect(save).toBeHidden();
  await text.fill("the bank's letter");
  await save.click();
  await expect(history).toContainText(
    "noted that it waits for the bank's letter",
  );
  await page.reload();
  await expect(day).toHaveValue("2026-12-29");
  await expect(text).toHaveValue("the bank's letter");
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBeLessThanOrEqual(390);

  await page.goto(`${READY_URL}/manual`);
  await expect.poll(() => keysIn(page, "Later")).toContain("PHONE-1");
  expect(await width()).toBeLessThanOrEqual(390);

  await page.goto(`${READY_URL}/PHONE-1`);
  await page.getByRole("button", { name: "Clear the date" }).click();
  await expect(history).toContainText("removed its date, Tue, Dec 29, 2026");
  await page.getByRole("button", { name: "Clear what it waits for" }).click();
  await expect(history).toContainText("no longer waits for the bank's letter");
  await page.goto(`${READY_URL}/manual`);
  await expect.poll(() => keysIn(page, "Manual tasks")).toContain("PHONE-1");

  // Back with the agents, it has no day.
  await page.goto(`${READY_URL}/PHONE-1`);
  await page.getByRole("checkbox", { name: "Owner's to do" }).click();
  await expect(day).toHaveCount(0);
});
