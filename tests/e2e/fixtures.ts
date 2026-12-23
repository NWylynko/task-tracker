import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { E2E_PORT, OWNER_EMAIL, STUB_URL } from "./support/settings";

export async function accessToken(
  options: { email?: string; service?: string; expired?: boolean } = {},
) {
  const url = new URL("/token", STUB_URL);
  url.searchParams.set("email", options.email ?? OWNER_EMAIL);
  if (options.service) url.searchParams.set("service", options.service);
  if (options.expired) url.searchParams.set("expired", "1");
  const response = await fetch(url);
  return response.text();
}

/** A project key no other test uses, so tests can run in parallel. */
export function uniqueKey(prefix = "E") {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let key = prefix;
  for (let index = 0; index < 5; index += 1)
    key += letters.charAt(Math.floor(Math.random() * letters.length));
  return key;
}

/** Signs a browser context in as the owner, as Cloudflare Access would. */
export async function signInOwner(context: BrowserContext) {
  await context.addCookies([
    {
      name: "CF_Authorization",
      value: await accessToken(),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

/**
 * Loading a page also waits until all of it is in place. React streams the
 * slower parts into hidden `S:` elements and swaps them in on a timer, up to
 * about two seconds later. If it has rendered such a part itself by then,
 * which happens at phone width, both copies exist for that long and a locator
 * finds two of everything.
 */
function settleStreamedParts(page: Page) {
  const settled = () =>
    expect(
      page.locator('[hidden][id^="S:"]'),
      "streamed parts still hidden",
    ).toHaveCount(0);
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await settled();
    return response;
  };
  const reload = page.reload.bind(page);
  page.reload = async (options) => {
    const response = await reload(options);
    await settled();
    return response;
  };
  return page;
}

/**
 * Every page starts signed in, as Cloudflare Access would leave it, and any
 * Content Security Policy violation or Permissions-Policy error fails the test.
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    const violations: string[] = [];
    context.on("console", (message) => {
      if (/Content Security Policy|Permissions-Policy/i.test(message.text())) {
        violations.push(message.text());
      }
    });
    await signInOwner(context);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => settleStreamedParts(await newPage());
    await use(context);
    expect(violations, "browser policy errors").toEqual([]);
  },
});

export { expect };

/** Creates a project through the UI and lands on its board. */
export async function createProject(
  page: Page,
  key: string,
  name = `Project ${key}`,
) {
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Key").fill(key);
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`));
  await expect(
    page.getByRole("heading", { name: new RegExp(name) }),
  ).toBeVisible();
}

/** Creates an item from the board's "New item" dialog; returns its key. */
export async function createItem(
  page: Page,
  title: string,
  options: {
    start?: "Backlog (raw issue)" | "Triaged (ready ticket)" | "Todo";
    description?: string;
  } = {},
) {
  await page.getByRole("button", { name: "New item" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill(title);
  if (options.description)
    await dialog.getByLabel("Description").fill(options.description);
  if (options.start) {
    // The dialog remembers the last choice, so find the picker by its field.
    await dialog
      .getByRole("group")
      .filter({ hasText: "Start in" })
      .getByRole("combobox")
      .click();
    await page.getByRole("option", { name: options.start }).click();
  }
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("link", { name: title });
  await expect(row).toBeVisible();
  const href = await row.getAttribute("href");
  if (!href) throw new Error("item link has no href");
  return href.slice(1);
}

export const PORT = E2E_PORT;
