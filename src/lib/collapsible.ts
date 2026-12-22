import type { Node, Parent, Root, RootContent, Text } from "mdast";

/**
 * Collapsible sections (TT-6), for long detail such as agent notes:
 *
 *     >>> Agent notes
 *     Any markdown, including other sections.
 *     >>>
 *
 * `+++ Title` … `+++` works too: it is what Linear's API returns for the
 * sections its editor creates with `>>>`, so imported tickets keep them.
 */
const OPENER = /^(>>>|\+\+\+)[ \t]+(\S.*)$/;
const CLOSER = /^(>>>|\+\+\+)[ \t]*$/;

/** Sections nested deeper show as plain text: rendering is recursive. */
const MAX_DEPTH = 20;

type Section = { title: string; from: number; to: number };

/** The title: plain text, so a summary never holds a link or an image. */
interface SectionSummary extends Parent {
  type: "sectionSummary";
  children: Text[];
}

interface CollapsibleSection extends Parent {
  type: "collapsibleSection";
  children: RootContent[];
}

declare module "mdast" {
  interface RootContentMap {
    sectionSummary: SectionSummary;
    collapsibleSection: CollapsibleSection;
  }
}

/** Lines inside code and HTML blocks, where a marker is just text. */
function literalLines(tree: Root): Set<number> {
  const lines = new Set<number>();
  const visit = (node: Node) => {
    // Text holds inline HTML, which doesn't make its line literal.
    if (node.type === "paragraph" || node.type === "heading") return;
    if ((node.type === "code" || node.type === "html") && node.position) {
      const { start, end } = node.position;
      for (let line = start.line; line <= end.line; line += 1) lines.add(line);
    }
    if ("children" in node) {
      for (const child of node.children as Node[]) visit(child);
    }
  };
  visit(tree);
  return lines;
}

/**
 * Pairs each closing marker with the nearest open one of its kind. Returns
 * the sections, and the lines of markers to show as plain text: openers that
 * are never closed, and sections nested too deep.
 */
function findSections(lines: string[], literal: Set<number>) {
  const sections: Section[] = [];
  const open: { marker: string; title: string; from: number }[] = [];
  const plain: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (literal.has(index + 1)) continue;
    const opener = OPENER.exec(line);
    if (opener?.[1] && opener[2]) {
      open.push({ marker: opener[1], title: opener[2].trimEnd(), from: index });
      continue;
    }
    const marker = CLOSER.exec(line)?.[1];
    if (!marker) continue;
    const match = open.findLastIndex((entry) => entry.marker === marker);
    const [section, ...inside] = match < 0 ? [] : open.splice(match);
    if (!section) continue;
    sections.push({ title: section.title, from: section.from, to: index });
    for (const entry of inside) plain.push(entry.from);
  }
  for (const entry of open) plain.push(entry.from);

  const shallow: Section[] = [];
  const ends: number[] = [];
  for (const section of sections.sort((a, b) => a.from - b.from)) {
    while ((ends.at(-1) ?? Infinity) < section.from) ends.pop();
    ends.push(section.to);
    if (ends.length > MAX_DEPTH) plain.push(section.from, section.to);
    else shallow.push(section);
  }
  return { sections: shallow, plain };
}

function textOf(node: RootContent): string | null {
  if (node.type !== "paragraph") return null;
  const [only, ...rest] = node.children;
  return only?.type === "text" && rest.length === 0 ? only.value : null;
}

/**
 * Renders collapsible sections as native `<details>`, closed by default. It
 * swaps each marker for a paragraph of its own, parses that, and folds the
 * blocks between the paragraphs: the content is parsed as ordinary markdown
 * and raw HTML stays off. An unclosed section shows as plain text.
 *
 * Use it before plugins that change the tree, since it can parse it again.
 */
export function remarkCollapsible(this: { parse(source: string): unknown }) {
  const parse = (source: string) => this.parse(source) as Root;

  return (tree: Root, file: { toString(): string }): Root => {
    const source = file.toString();
    if (!/^(?:>>>|\+\+\+)[ \t]+\S/m.test(source)) return tree;
    const lines = source.split(/\r?\n/);
    const { sections, plain } = findSections(lines, literalLines(tree));
    if (sections.length + plain.length === 0) return tree;

    let token = "collapsible";
    while (source.includes(token)) token += "x";
    // Otherwise markdown reads ">>> Title" as a quote in a quote in a quote.
    for (const index of plain) lines[index] = `\\${lines[index] ?? ""}`;
    for (const [id, section] of sections.entries()) {
      lines[section.from] = `\n${token}open${id}\n`;
      lines[section.to] = `\n${token}close${id}\n`;
    }

    const root: Root = { type: "root", children: [] };
    const stack: { id: number; children: RootContent[] }[] = [];
    let folded = 0;
    for (const node of parse(lines.join("\n")).children) {
      const marker = textOf(node);
      const into = stack.at(-1)?.children ?? root.children;
      if (marker?.startsWith(`${token}open`)) {
        const id = Number(marker.slice(token.length + "open".length));
        const children: RootContent[] = [
          {
            type: "sectionSummary",
            children: [{ type: "text", value: sections[id]?.title ?? "" }],
            data: { hName: "summary" },
          },
        ];
        into.push({
          type: "collapsibleSection",
          children,
          data: { hName: "details" },
        });
        stack.push({ id, children });
      } else if (marker?.startsWith(`${token}close`)) {
        const id = Number(marker.slice(token.length + "close".length));
        if (stack.pop()?.id !== id) return tree;
        folded += 1;
      } else {
        into.push(node);
      }
    }
    // A marker ended up somewhere unexpected: show the source as it was.
    return folded === sections.length && stack.length === 0 ? root : tree;
  };
}
