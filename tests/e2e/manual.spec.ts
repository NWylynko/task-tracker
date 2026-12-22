import { createProject, expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/** TT-35: steps only the owner can do, filed by agents. */

test("agents file manual tasks and the owner does them from one page", async ({
  page,
  browser,
}) => {
  const first = uniqueKey("M");
  const second = uniqueKey("N");
  const agent = await signInAgent(
    browser,
    page,
    `manual-${first.toLowerCase()}`,
  );
  for (const key of [first, second]) {
    await callTool(agent, "manage_project", {
      action: "create",
      key,
      name: `Manual ${key}`,
    });
  }
  const create = async (project: string, title: string, owner = false) =>
    String(
      (
        await callTool(agent, "create_item", {
          project,
          title,
          type: "improvement",
          status: "todo",
          ...(owner ? { owner } : {}),
        })
      ).key,
    );
  const uploads = await create(first, "Store uploads in a bucket");
  const emails = await create(second, "Send emails from our own domain");
  const secret = await create(first, "Set S3_BUCKET in production", true);
  const dns = await create(second, "Add the DNS records", true);
  await callTool(agent, "link_items", {
    from: secret,
    to: uploads,
    kind: "blocks",
  });
  await callTool(agent, "link_items", {
    from: dns,
    to: emails,
    kind: "related",
  });
  const ready = async (project: string) =>
    (
      (await callTool(agent, "find_work", { project })).items as {
        key: string;
      }[]
    ).map((item) => item.key);
  // Never the owner's tickets, nor what one of them blocks.
  expect(await ready(first)).toEqual([]);
  expect(await ready(second)).toEqual([emails]);
  await expect(
    callTool(agent, "claim_item", { key: dns, agent: "eager" }),
  ).rejects.toThrow(`${dns} is Owner's; ask them before working on it.`);

  // The ticket behind it goes live; the manual step stays on the page.
  await callTool(agent, "move_item", { key: emails, to: "live" });
  await page.goto("/");
  const link = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Manual", exact: true });
  await link.click();
  await expect(page).toHaveURL(/\/manual$/);
  await expect(link).toHaveAttribute("data-active", "true");
  const list = page.getByRole("list", { name: "Manual tasks" });
  const row = (key: string) =>
    list
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: `Done: ${key}` }) });
  await expect(row(secret)).toContainText(`Manual ${first}`);
  await expect(row(secret)).toContainText(`Blocks ${uploads}`);
  await expect(row(dns)).toContainText(`Manual ${second}`);
  await expect(row(dns)).toContainText(`For ${emails}`);
  // Blocking tasks come first.
  const order = await list
    .getByRole("button", { name: /^Done: / })
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")),
    );
  expect(order.indexOf(`Done: ${secret}`)).toBeLessThan(
    order.indexOf(`Done: ${dns}`),
  );

  await page.getByRole("button", { name: `Done: ${secret}` }).click();
  await expect(page.getByText(`${secret} is done`)).toBeVisible();
  await expect(row(secret)).toHaveCount(0);
  await expect(row(dns)).toBeVisible();
  expect(await ready(first)).toEqual([uploads]);

  // On a phone everything fits, and the source's link opens it.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row(dns)).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await expect(
    page.getByRole("button", { name: `Done: ${dns}` }),
  ).toBeInViewport();
  await row(dns).getByRole("link", { name: emails, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${emails}$`));
  await agent.close();
});

test("the owner takes a ticket and hands it back", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("H");
  const agent = await signInAgent(browser, page, `hand-${key.toLowerCase()}`);
  await callTool(agent, "manage_project", {
    action: "create",
    key,
    name: `Hand over ${key}`,
  });
  const titles = ["Renew the domain", "Tidy the footer"];
  const [mine] = await Promise.all(
    titles.map(async (title) =>
      String(
        (
          await callTool(agent, "create_item", {
            project: key,
            title,
            type: "improvement",
            status: "todo",
          })
        ).key,
      ),
    ),
  );
  if (!mine) throw new Error("no ticket");
  await agent.close();

  await page.goto(`/${mine}`);
  const box = page.getByRole("checkbox", { name: "Owner's to do" });
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  await expect(
    page.getByText("Owner's to do by hand, so agents leave it alone."),
  ).toBeVisible();
  const history = page.getByRole("list", { name: "History" });
  await expect(history).toContainText("marked it as the owner's to do by hand");

  // The project view can show only the owner's, or only the agents'.
  await page.goto(`/projects/${key}`);
  const row = (title: string) => page.getByRole("link", { name: title });
  await expect(row("Renew the domain")).toBeVisible();
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("menuitemradio", { name: "Owner's" }).click();
  await expect(page).toHaveURL(/for=owner/);
  await expect(row("Tidy the footer")).toBeHidden();
  await expect(row("Renew the domain")).toBeVisible();
  await page.goto(`/projects/${key}?for=agents`);
  await expect(row("Tidy the footer")).toBeVisible();
  await expect(row("Renew the domain")).toBeHidden();

  await page.goto(`/${mine}`);
  await box.click();
  await expect(box).not.toBeChecked();
  await expect(history).toContainText("handed it back to the agents");
});

test("the new-item dialog marks a ticket as the owner's (TT-38)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const key = uniqueKey("D");
  await createProject(page, key);
  await page.getByRole("button", { name: "New item" }).click();
  const dialog = page.getByRole("dialog");
  const box = dialog.getByRole("checkbox", { name: "Owner's to do" });
  await expect(box).not.toBeChecked();
  await dialog.getByLabel("Title").fill("Pay the domain invoice");
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  await box.scrollIntoViewIfNeeded();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Pay the domain invoice" }),
  });
  await expect(row).toContainText("Owner");

  // A sub-item can be the owner's too, and the choice isn't remembered.
  await page.goto(`/${key}-1`);
  await expect(
    page.getByRole("checkbox", { name: "Owner's to do" }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Add sub-item" }).click();
  await expect(box).not.toBeChecked();
  await dialog.getByLabel("Title").fill("Find the card");
  await box.click();
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();

  await page.goto("/manual");
  for (const item of [`${key}-1`, `${key}-2`]) {
    await expect(
      page.getByRole("button", { name: `Done: ${item}` }),
    ).toBeVisible();
  }
});
