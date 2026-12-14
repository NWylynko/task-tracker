import type { Root } from "mdast";
import { findAndReplace } from "mdast-util-find-and-replace";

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
      { ignore: ["link", "linkReference"] },
    );
  };
}
