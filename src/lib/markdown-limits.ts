import type { Root } from "hast";

/**
 * Some short texts take markdown minutes to parse, or nest deeper than the
 * call stack (TT-39). Those show as plain text instead. The limits are far
 * above anything written on purpose.
 */

/** Quotes and lists inside each other, on one line. */
const MAX_NESTING = 50;
/** `*`, `_`, `~`, `[` and `]` runs in one paragraph: matching them is quadratic. */
const MAX_DELIMITERS = 2_000;
/** `>>>` and `+++` lines. */
const MAX_SECTION_MARKERS = 1_000;
/** Lines that start a list item: a list's length is quadratic too. */
const MAX_LIST_ITEMS = 10_000;
/** A table's short rows are filled up to its width. */
const MAX_TABLE_CELLS = 50_000;
/** Elements and texts in the result, and how deep they go. */
const MAX_NODES = 60_000;
const MAX_DEPTH = 200;

export class MarkdownTooComplexError extends Error {
  override name = "MarkdownTooComplexError";
}

const CONTAINERS = /^(?:[ \t]*(?:>|[-+*](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)))*/;
const CONTAINER = />|[-+*]|\d+[.)]/g;
const NEW_BLOCK = /^[ \t>]*(?:$|[|#]|[-+*][ \t]|\d{1,9}[.)][ \t])/;
const LIST_ITEM = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
const DELIMITERS = /\*+|_+|~+|[[\]]/g;
const SECTION_MARKER = /^(?:>>>|\+\+\+)(?:[ \t]|$)/;
/**
 * Whether a line could be the one under a table's header. Loose on purpose:
 * a pattern for the exact form backtracks for seconds on a short line.
 */
const isTableRule = (line: string) =>
  line.includes("|") && line.includes("-") && /^[ \t>|:-]+$/.test(line);
const FENCE = /^([ \t]*)(`{3,}|~{3,})/;

const countOf = (pattern: RegExp, text: string) =>
  text.match(pattern)?.length ?? 0;

/**
 * A quick look at the text for what is known to be slow or to nest too deep.
 * Not complete: the server also limits the time (see markdown.tsx). Keep each
 * pattern here linear, since the browser's preview has no such limit.
 */
export function checkMarkdownSource(source: string): void {
  let delimiters = 0;
  let markers = 0;
  let listItems = 0;
  let cells = 0;
  let columns = 0;
  let fence: { indent: number; mark: string } | null = null;
  for (const line of source.split(/\r?\n|\r/)) {
    if (fence) {
      // Code: nothing in it is markup. It also ends with the list it is in.
      const close = FENCE.exec(line)?.[2];
      const outdented =
        line.trim() !== "" && line.search(/\S/) < Math.min(fence.indent, 1);
      if (close?.startsWith(fence.mark)) fence = null;
      if (fence && !outdented) continue;
      fence = null;
    } else {
      const open = FENCE.exec(line);
      if (open?.[2]) fence = { indent: open[1]?.length ?? 0, mark: open[2] };
    }

    const containers = CONTAINERS.exec(line)?.[0] ?? "";
    if (countOf(CONTAINER, containers) > MAX_NESTING)
      throw new MarkdownTooComplexError("quotes or lists nest too deep");

    if (SECTION_MARKER.test(line)) markers += 1;
    if (markers > MAX_SECTION_MARKERS)
      throw new MarkdownTooComplexError("too many collapsible sections");

    if (LIST_ITEM.test(line)) listItems += 1;
    if (listItems > MAX_LIST_ITEMS)
      throw new MarkdownTooComplexError("too many list items");

    if (NEW_BLOCK.test(line)) delimiters = 0;
    delimiters += countOf(DELIMITERS, line);
    if (delimiters > MAX_DELIMITERS)
      throw new MarkdownTooComplexError("too many delimiters in a paragraph");

    if (line.trim() === "") columns = 0;
    else if (isTableRule(line)) columns = countOf(/\|/g, line);
    cells += columns;
    if (cells > MAX_TABLE_CELLS)
      throw new MarkdownTooComplexError("too many table cells");
  }
}

/** Refuses a tree that rendering (which is recursive) couldn't take. */
export function rehypeLimits() {
  return (tree: Root): void => {
    const pending: { node: Root | Root["children"][number]; depth: number }[] =
      [{ node: tree, depth: 0 }];
    let nodes = 0;
    for (let next = pending.pop(); next; next = pending.pop()) {
      nodes += 1;
      if (nodes > MAX_NODES || next.depth > MAX_DEPTH)
        throw new MarkdownTooComplexError("too many or too deep elements");
      if ("children" in next.node) {
        for (const node of next.node.children)
          pending.push({ node, depth: next.depth + 1 });
      }
    }
  };
}
