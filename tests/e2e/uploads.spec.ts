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
  // Transient toasts are left out: accessibility.spec.ts checks one that
  // stays on screen.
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

for (const width of [1280, 390]) {
  test(`a picture goes in at the cursor at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openNewItem(page, "Pictures between the lines");
    const activity = page.getByRole("region", { name: "Activity" });
    const box = commentBox(page);
    const png = (name: string) => ({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG),
    });
    /** Picks files as a person does: the Attach button takes the focus. */
    const attach = async (...names: string[]) => {
      const chooser = page.waitForEvent("filechooser");
      await activity.getByRole("button", { name: "Attach" }).last().click();
      await (await chooser).setFiles(names.map(png));
    };
    const transfer = (name: string) =>
      page.evaluateHandle(
        (file) => {
          const data = new DataTransfer();
          data.items.add(
            new File([new Uint8Array(file.bytes)], file.name, {
              type: "image/png",
            }),
          );
          return data;
        },
        { name, bytes: Array.from(TINY_PNG) },
      );
    /** The text with each stored picture shortened to [its name]. */
    const expectText = (textbox: typeof box, text: string) =>
      expect
        .poll(async () =>
          (await textbox.inputValue()).replace(
            /!\[([^\]]*)\]\(\/attachments\/[0-9a-f-]{36}\)/g,
            "[$1]",
          ),
        )
        .toBe(text);

    /** Keeps the files' bytes back, so uploads stay in flight. */
    const holdUploads = async () => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/api/uploads/*", async (route) => {
        if (route.request().method() === "PUT") await held;
        await route.fallback();
      });
      return release;
    };

    // Never focused: the end.
    await attach("first.png");
    await expectText(box, "[first.png]\n");

    // Picked, two at once, with the cursor between two lines.
    await box.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("one\ntwo");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await attach("a.png", "b.png");
    await expectText(box, "one\n[a.png]\n[b.png]\ntwo");

    // Pasted after a look at the preview, coming back by keyboard.
    await box.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("one\ntwo");
    await activity.getByRole("tab", { name: "Preview" }).last().click();
    await activity.getByRole("tab", { name: "Write" }).last().click();
    await box.focus();
    await box.evaluate(
      (textarea, data) => {
        textarea.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
        );
      },
      await transfer("pasted.png"),
    );
    await expectText(box, "one\ntwo\n[pasted.png]\n");

    // Dropped; what is typed during the upload stays where it was typed.
    let release = await holdUploads();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("one\ntwo");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    const dataTransfer = await transfer("dropped.png");
    await box.dispatchEvent("dragover", { dataTransfer });
    await box.dispatchEvent("drop", { dataTransfer });
    await expect(box).toHaveValue(/Uploading dropped\.png/);
    await page.keyboard.type("mid");
    release();
    await expectText(box, "one\n[dropped.png]\nmidtwo");
    await page.keyboard.type("dle ");
    await expectText(box, "one\n[dropped.png]\nmiddle two");

    // The cursor right behind a picture stays there when its upload finishes.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    release = await holdUploads();
    await attach("last.png");
    await box.focus();
    await page.keyboard.press("ArrowLeft");
    release();
    await expectText(box, "[last.png]\n");
    await page.keyboard.type(" caption");
    await expectText(box, "[last.png] caption\n");

    // Emptying the box after a picture leaves it empty.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    await expect(box).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "Comment", exact: true }),
    ).toBeDisabled();

    // Editing a comment starts at its end, so a picture doesn't go above it.
    await page.keyboard.type("Posted text");
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    const comment = page.getByTestId("comment");
    await comment.getByRole("button", { name: "Comment actions" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const edit = page.getByRole("textbox", { name: "Edit comment" });
    await expect(edit).toBeFocused();
    const chooser = page.waitForEvent("filechooser");
    await comment.getByRole("button", { name: "Attach" }).click();
    await (await chooser).setFiles([png("edited.png")]);
    await expectText(edit, "Posted text\n[edited.png]\n");
  });
}

declare global {
  interface Window {
    /** Set by `pausableReact`. */
    reactPause: { armed: boolean; resume?: () => Promise<void> };
  }
}

/**
 * Lets a test stop React halfway through its next render (`armed`). React asks
 * the clock whether to give the browser a turn, then posts itself a message to
 * go on: the clock runs fast until it does, and the message is kept until
 * `resume`, which waits until React has nothing left to do.
 */
async function pausableReact(page: Page) {
  await page.addInitScript(() => {
    const pause: Window["reactPause"] = { armed: false };
    window.reactPause = pause;
    let skipped = 0;
    let posts = 0;
    const now = performance.now.bind(performance);
    performance.now = () => {
      if (pause.armed) skipped += 1;
      return now() + skipped;
    };
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const post = MessagePort.prototype.postMessage;
    const turn = new MessageChannel();
    const nextTurn = () =>
      new Promise<void>((resolve) => {
        turn.port1.onmessage = () => {
          resolve();
        };
        post.call(turn.port2, null);
      });
    MessagePort.prototype.postMessage = function (
      this: MessagePort,
      message: unknown,
    ) {
      posts += 1;
      // Posted while handling the last one: React isn't finished.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if (pause.armed && window.event?.type === "message") {
        pause.armed = false;
        pause.resume = async () => {
          post.call(this, message);
          let before: number;
          do {
            before = posts;
            await nextTurn();
          } while (posts > before);
        };
        return;
      }
      post.call(this, message);
    };
  });
}

test("text typed after an upload stays at the cursor when a live update renders meanwhile", async ({
  page,
  context,
}) => {
  await pausableReact(page);
  const itemKey = await openNewItem(page, "Upload during a live update");
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );
  const box = commentBox(page);
  await box.click();
  await page.keyboard.type("one\ntwo");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");

  let finishUpload = () => {};
  const held = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  await page.route("**/api/uploads/*", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.fallback();
  });
  await pick(page, [
    { name: "shot.png", mimeType: "image/png", buffer: Buffer.from(TINY_PNG) },
  ]);
  await expect(box).toHaveValue(/Uploading shot\.png/);
  await box.focus();
  await page.keyboard.type("mid");

  // A comment made elsewhere refreshes the page; the upload finishes while
  // React is still rendering that.
  await page.route(`**/${itemKey}?*`, async (route) => {
    const headers = route.request().headers();
    if (!headers.rsc || headers["next-router-prefetch"]) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    await page.evaluate(() => {
      window.reactPause.armed = true;
    });
    await route.fulfill({ response });
  });
  const elsewhere = await context.newPage();
  await elsewhere.goto(`/${itemKey}`);
  await commentBox(elsewhere).fill("From another tab");
  await elsewhere.getByRole("button", { name: "Comment", exact: true }).click();
  await page.waitForFunction(() => window.reactPause.resume !== undefined);
  await page.unroute(`**/${itemKey}?*`);
  finishUpload();
  await expect(box).toHaveValue(/!\[shot\.png\]\(\/attachments\/.*\)\nmidtwo$/);
  await page.evaluate(() => window.reactPause.resume?.());

  await page.keyboard.type("dle ");
  await expect(box).toHaveValue(
    /^one\n!\[shot\.png\]\(\/attachments\/[0-9a-f-]{36}\)\nmiddle two$/,
  );
});
