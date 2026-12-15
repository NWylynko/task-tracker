import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { TINY_PNG } from "./support/attachments";

const TINY_WEBM = readFileSync(
  path.join(import.meta.dirname, "fixtures", "tiny.webm"),
);
const ATTACHMENT_MARKDOWN = /!\[([^\]]*)\]\(\/attachments\/[0-9a-f-]{36}\)/;

async function openNewItem(page: Page, title: string) {
  const key = uniqueKey("UP");
  await createProject(page, key);
  const itemKey = await createItem(page, title);
  await page.goto(`/${itemKey}`);
  return itemKey;
}

/** A toast (sonner's region), not the editor's screen-reader echo. */
function toast(page: Page, text: string | RegExp) {
  return page.getByRole("region", { name: /Notifications/ }).getByText(text);
}

function commentBox(page: Page) {
  return page.getByRole("textbox", { name: "Comment", exact: true });
}

/** Attaches files through the comment box's Attach button. */
async function pick(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) {
  await page
    .getByRole("region", { name: "Activity" })
    .getByTestId("attach-input")
    .last()
    .setInputFiles(files);
}

test("pasting an image into a comment uploads and renders it", async ({
  page,
}) => {
  await openNewItem(page, "Paste a screenshot");
  const box = commentBox(page);
  await box.fill("Here it is:");
  await box.focus();
  await box.evaluate((textarea, bytes) => {
    const data = new DataTransfer();
    data.items.add(
      new File([new Uint8Array(bytes)], "pasted.png", { type: "image/png" }),
    );
    textarea.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  }, Array.from(TINY_PNG));

  await expect(box).toHaveValue(
    /Here it is:\n!\[pasted\.png\]\(\/attachments\//,
  );
  await expect(box).not.toHaveValue(/Uploading/);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(box).toHaveValue("");

  const image = page
    .getByTestId("comment")
    .getByRole("img", { name: "pasted.png" });
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBe(1);
  // Click opens the full-size file in a new tab.
  const link = page.getByTestId("comment").getByTestId("attachment-image");
  await expect(link).toHaveAttribute("target", "_blank");

  // Listed on the item, and the owner can delete it.
  const list = page.getByTestId("attachments");
  await expect(list).toContainText("pasted.png");
  await expect(list).toContainText("Owner");
  await list.getByRole("button", { name: "Delete pasted.png" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(toast(page, "Attachment deleted")).toBeVisible();
  await expect(list).toBeHidden();
});

test("too-large and wrong files show an error and leave no placeholder", async ({
  page,
}) => {
  await openNewItem(page, "Too big");
  const box = commentBox(page);

  // Refused in the browser, before sending anything.
  await pick(page, [
    {
      name: "huge.png",
      mimeType: "image/png",
      buffer: Buffer.alloc(11 * 1024 * 1024, 1),
    },
  ]);
  await expect(
    toast(page, "huge.png is 11 MB; images can be up to 10 MB."),
  ).toBeVisible();
  await expect(box).toHaveValue("");

  // Refused by the server: says PNG, isn't one.
  await pick(page, [
    {
      name: "fake.png",
      mimeType: "image/png",
      buffer: Buffer.from("<html><script>alert(1)</script></html>"),
    },
  ]);
  await expect(
    toast(page, /Only PNG, JPEG, GIF and WebP images/),
  ).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(page.getByTestId("attachments")).toBeHidden();
});

test("a large file goes up in chunks", async ({ page }) => {
  await openNewItem(page, "Big screenshot");
  // 9 MB with a PNG signature: three chunks through the proxy.
  const buffer = Buffer.alloc(9 * 1024 * 1024, 7);
  Buffer.from(TINY_PNG).copy(buffer, 0, 0, 8);
  await pick(page, [{ name: "big.png", mimeType: "image/png", buffer }]);
  await expect(commentBox(page)).toHaveValue(/!\[big\.png\]\(\/attachments\//, {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByTestId("attachments")).toContainText("9 MB");
});

test("videos play inline; drop works in the description", async ({ page }) => {
  await openNewItem(page, "Screen recording");
  await page.getByRole("button", { name: "Add a description…" }).click();
  const description = page.getByRole("textbox", { name: "Description" });

  const data = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array(bytes)], "clip.webm", { type: "video/webm" }),
    );
    return transfer;
  }, Array.from(TINY_WEBM));
  await description.dispatchEvent("dragover", { dataTransfer: data });
  await description.dispatchEvent("drop", { dataTransfer: data });
  await expect(description).toHaveValue(ATTACHMENT_MARKDOWN);
  await expect(description).toHaveValue(/!\[clip\.webm\]/);

  // The preview already shows it as a video.
  // The description editor comes first; the comment box has its own tabs.
  await page.getByRole("tab", { name: "Preview" }).first().click();
  await expect(page.getByTestId("attachment-video")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Description saved")).toBeVisible();

  const video = page.getByTestId("attachment-video");
  await expect(video).toHaveAttribute("preload", "metadata");
  await expect(video).toHaveAttribute("controls", "");
  const played = await video.evaluate(async (element: HTMLVideoElement) => {
    element.muted = true;
    await element.play();
    await new Promise<void>((resolve) => {
      const check = () => {
        if (element.currentTime > 0) resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
    element.pause();
    return element.currentTime;
  });
  expect(played).toBeGreaterThan(0);

  // Images and videos on the item page pass the accessibility audit.
  await pick(page, [
    { name: "pixel.png", mimeType: "image/png", buffer: Buffer.from(TINY_PNG) },
  ]);
  await expect(commentBox(page)).toHaveValue(ATTACHMENT_MARKDOWN);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByTestId("attachments")).toContainText("pixel.png");
  // Transient toasts are out of scope here (the success toast's green is
  // the toaster's own styling, not this page's).
  const results = await new AxeBuilder({ page })
    .exclude("[data-sonner-toaster]")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
    ),
  ).toEqual([]);
});
