import type { Image, Root } from "mdast";
import { findAndReplace } from "mdast-util-find-and-replace";
import type { AttachmentKind } from "@/lib/attachment-types";

/** Ticket keys like APP-42 in plain text become links to the ticket. */
export const ITEM_KEY_PATTERN = /\b([A-Z][A-Z0-9]{1,9}-\d{1,9})\b/g;

export function remarkItemKeys() {
  return (tree: Root) => {
    findAndReplace(
      tree,
      [
        [
          ITEM_KEY_PATTERN,
          (match: string) => ({
            type: "link",
            url: `/${match}`,
            children: [{ type: "text", value: match }],
          }),
        ],
      ],
      { ignore: ["link", "linkReference", "sectionSummary"] },
    );
  };
}

/** `/attachments/<uuid>`: a file stored by the tracker. */
const ATTACHMENT_URL =
  /^\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The attachment id in a markdown image URL, or null. */
export function attachmentIdOf(url: string): string | null {
  return ATTACHMENT_URL.exec(url)?.[1]?.toLowerCase() ?? null;
}

/** Every attachment id mentioned in some markdown (cheap pre-scan). */
export function attachmentIdsIn(source: string): string[] {
  const ids = new Set<string>();
  for (const match of source.matchAll(
    /\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
  )) {
    if (match[1]) ids.add(match[1].toLowerCase());
  }
  return [...ids];
}

/** A guess from the alt text (the filename by default), for the preview. */
export function kindFromName(alt: string): AttachmentKind {
  return /\.(mp4|m4v|webm)$/i.test(alt.trim()) ? "video" : "image";
}

/**
 * Marks images that point at `/attachments/<id>` with `data-attachment`
 * ("image" or "video"), which the `img` override renders as a linked image
 * or a `<video>`. Other images are left alone. Never enables raw HTML.
 */
export function remarkAttachments(options: {
  kindOf: (id: string, alt: string) => AttachmentKind;
}) {
  return (tree: Root) => {
    const visit = (node: Root | Root["children"][number]) => {
      if (node.type === "image") {
        const image: Image = node;
        const id = attachmentIdOf(image.url);
        if (id) {
          image.data = {
            ...image.data,
            hProperties: {
              ...image.data?.hProperties,
              dataAttachment: options.kindOf(id, image.alt ?? ""),
            },
          };
        }
        return;
      }
      if ("children" in node) {
        for (const child of node.children) visit(child);
      }
    };
    visit(tree);
  };
}
