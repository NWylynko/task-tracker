import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { markdownComponents } from "@/components/markdown-components";
import type { AttachmentKind } from "@/lib/attachment-types";
import {
  attachmentIdOf,
  attachmentIdsIn,
  kindFromName,
  remarkAttachments,
} from "@/lib/markdown";

const IMAGE_ID = "01a276d9-0000-7000-8000-000000000001";
const VIDEO_ID = "01a276d9-0000-7000-8000-000000000002";
const kinds = new Map<string, AttachmentKind>([
  [IMAGE_ID, "image"],
  [VIDEO_ID, "video"],
]);

function render(source: string) {
  return renderToStaticMarkup(
    createElement(
      Markdown,
      {
        remarkPlugins: [
          remarkGfm,
          [
            remarkAttachments,
            {
              kindOf: (id: string, alt: string) =>
                kinds.get(id) ?? kindFromName(alt),
            },
          ],
        ],
        components: markdownComponents,
      },
      source,
    ),
  );
}

describe("attachment markdown", () => {
  it("finds attachment ids", () => {
    expect(attachmentIdOf(`/attachments/${IMAGE_ID}`)).toBe(IMAGE_ID);
    expect(attachmentIdOf(`/attachments/${IMAGE_ID}/x`)).toBeNull();
    expect(
      attachmentIdOf(`https://evil.test/attachments/${IMAGE_ID}`),
    ).toBeNull();
    expect(
      attachmentIdsIn(
        `![a](/attachments/${IMAGE_ID}) ![b](/attachments/${VIDEO_ID.toUpperCase()})`,
      ),
    ).toEqual([IMAGE_ID, VIDEO_ID]);
  });

  it("renders stored images lazily, linked to the full size", () => {
    const html = render(`![shot.png](/attachments/${IMAGE_ID})`);
    expect(html).toContain(
      `<a href="/attachments/${IMAGE_ID}" target="_blank"`,
    );
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('alt="shot.png"');
    expect(html).not.toContain("data-attachment");
  });

  it("renders stored videos as <video controls>, whatever the alt text", () => {
    const html = render(`![my clip](/attachments/${VIDEO_ID})`);
    expect(html).toMatch(
      /<video[^>]*src="\/attachments\/01a276d9-0000-7000-8000-000000000002"/,
    );
    expect(html).toContain("controls");
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('aria-label="my clip"');
  });

  it("leaves external images alone and never makes them video", () => {
    const html = render("![clip.mp4](https://example.com/clip.mp4)");
    expect(html).toContain(
      '<p><img src="https://example.com/clip.mp4" alt="clip.mp4"/></p>',
    );
    expect(html).not.toContain("<video");
  });

  it("does not render raw HTML video tags", () => {
    const html = render(`<video src="/attachments/${VIDEO_ID}"></video>`);
    expect(html).not.toContain("<video");
  });

  it("guesses from the name in the preview", () => {
    expect(kindFromName("a.webm")).toBe("video");
    expect(kindFromName("a.MP4 ")).toBe("video");
    expect(kindFromName("a.png")).toBe("image");
  });
});
