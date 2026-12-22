"use client";

import type { ComponentProps } from "react";
import { rememberTrail } from "@/lib/item-trail";

const ITEM_HREF = /^\/([A-Z][A-Z0-9]{1,9}-\d{1,9})$/;

function itemKey(link: Element | null): string | null {
  return ITEM_HREF.exec(link?.getAttribute("href") ?? "")?.[1] ?? null;
}

/**
 * A `<ul>` of tickets. Opening one remembers the list, exactly as shown, for
 * the item page's previous/next (TT-26).
 */
export function ItemList(props: Omit<ComponentProps<"ul">, "onClickCapture">) {
  return (
    <ul
      {...props}
      onClickCapture={(event) => {
        const link = (event.target as Element).closest("a");
        if (itemKey(link) === null) return;
        const keys = [...event.currentTarget.querySelectorAll("a")]
          .map(itemKey)
          .filter((key) => key !== null);
        rememberTrail([...new Set(keys)]);
      }}
    />
  );
}
