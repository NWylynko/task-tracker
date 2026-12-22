import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { TINY_PNG } from "./support/attachments";

const TINY_WEBM = readFileSync(
  path.join(import.meta.dirname, "fixtures", "tiny.webm"),
);

/** Pastes a PNG into a textarea, as a screenshot from the clipboard. */
async function pasteImage(
  box: Locator,
  name: string,
  bytes: Uint8Array = TINY_PNG,
) {
  await box.focus();
  await box.evaluate(
    (textarea, file) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(file.bytes)], file.name, {
          type: "image/png",
        }),
      );
      textarea.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
      );
    },
    { name, bytes: Array.from(bytes) },
  );
}

async function openDialog(page: Page, button = "New item") {
  await page.getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog");
  return { dialog, description: dialog.getByLabel("Description") };
}

async function expectLoaded(image: Locator) {
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBeGreaterThan(0);
}

test("an image pasted while creating an item ends up on that item", async ({
  page,
}) => {
  await createProject(page, uniqueKey("CU"));
  // Full size: its preview is taller than the window can fit.
  const screenshot = await page.screenshot();
  const { dialog, description } = await openDialog(page);
  await dialog.getByLabel("Title").fill("Broken button");
  await description.fill("It looks like this:");
  await pasteImage(description, "pasted.png", screenshot);
  await expect(description).toHaveValue(
    /^It looks like this:\n!\[pasted\.png\]\(\/attachments\/[0-9a-f-]{36}\)\n$/,
  );

  // Shown before the item exists, and the dialog stays accessible.
  await dialog.getByRole("tab", { name: "Preview" }).click();
  await expectLoaded(dialog.getByRole("img", { name: "pasted.png" }));
  const audit = await new AxeBuilder({ page })
    .include("[role=dialog]")
    .analyze();
  expect(audit.violations.map((violation) => violation.id)).toEqual([]);

  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "Broken button" }).click();
  await expectLoaded(
    page
      .getByTestId("attachment-image")
      .getByRole("img", { name: "pasted.png" }),
  );
  await expect(page.getByTestId("attachments")).toContainText("pasted.png");
});

test("files can be dropped and picked while creating a sub-item, and don't land on its parent", async ({
  page,
}) => {
  await createProject(page, uniqueKey("CU"));
  const parent = await createItem(page, "Parent ticket");
  await page.goto(`/${parent}`);
  const { dialog, description } = await openDialog(page, "Add sub-item");
  await dialog.getByLabel("Title").fill("Child ticket");

  const data = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array(bytes)], "clip.webm", { type: "video/webm" }),
    );
    return transfer;
  }, Array.from(TINY_WEBM));
  await description.dispatchEvent("dragover", { dataTransfer: data });
  await description.dispatchEvent("drop", { dataTransfer: data });
  await expect(description).toHaveValue(/!\[clip\.webm\]\(\/attachments\//);
  await dialog.getByTestId("attach-input").setInputFiles({
    name: "picked.png",
    mimeType: "image/png",
    buffer: Buffer.from(TINY_PNG),
  });
  await expect(description).toHaveValue(/!\[picked\.png\]\(\/attachments\//);

  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const child = page.getByRole("link", { name: /Child ticket/ });
  await expect(child).toBeVisible();
  await expect(page.getByTestId("attachments")).toBeHidden();
  await child.click();
  await expect(page.getByTestId("attachments")).toContainText("clip.webm");
  await expect(page.getByTestId("attachments")).toContainText("picked.png");
  await expect(page.getByTestId("attachment-video")).toBeVisible();
});

test("Create waits for an upload; canceling abandons it", async ({ page }) => {
  await createProject(page, uniqueKey("CU"));
  // Hold the file's bytes back, so the upload stays in flight.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/uploads/*", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue().catch(() => undefined);
  });

  const { dialog, description } = await openDialog(page);
  await dialog.getByLabel("Title").fill("Not yet");
  await pasteImage(description, "slow.png");
  await expect(description).toHaveValue(/Uploading slow\.png/);
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  await description.press("ControlOrMeta+Enter");
  await expect(dialog).toBeVisible();

  const abandoned = page.waitForRequest(
    (request) =>
      request.method() === "DELETE" && request.url().includes("/api/uploads/"),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await abandoned;
  release();

  // The draft is still there without the abandoned file, and can be created.
  const again = await openDialog(page);
  await expect(again.dialog.getByLabel("Title")).toHaveValue("Not yet");
  await expect(again.description).toHaveValue("");
  await again.dialog.getByRole("button", { name: "Create" }).click();
  await expect(again.dialog).toBeHidden();
  await page.getByRole("link", { name: "Not yet" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("attachments")).toBeHidden();
});
