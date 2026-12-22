import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/markdown";
import { MarkdownPreview } from "@/components/markdown-preview";
import {
  MarkdownTooComplexError,
  checkMarkdownSource,
} from "@/lib/markdown-limits";
import { withTimeLimit } from "@/server/time-limit";

vi.mock("@/server/db/client", () => ({ db: () => null }));
vi.mock("@/server/domain/attachments", () => ({
  attachmentKinds: () => Promise.resolve(new Map()),
}));
vi.mock("@/server/logger", () => ({ logger: { warn: () => undefined } }));

const LIMIT = 100_000;
const fill = (text: string) =>
  text.repeat(Math.ceil(LIMIT / text.length)).slice(0, LIMIT);
const lines = (count: number, line: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => line(index)).join("\n");

/** Each crashed or stalled the page, or the whole server, before TT-39. */
const EXTREME: Record<string, string> = {
  "4,000 nested quotes": `${"> ".repeat(4_000)}deep`,
  "nothing but >": fill(">"),
  "5,000 lists on one line": `${"- ".repeat(5_000)}deep`,
  "numbered lists on one line": fill("1. "),
  "quotes and lists in turn": fill("> - "),
  "openers, then closers of the other kind": `${">>> a\n".repeat(9_900)}${"+++\n".repeat(9_900)}`,
  "alternating openers, closed in order": `${">>> a\n+++ b\n".repeat(6_000)}${"+++\n>>>\n".repeat(3_000)}`,
  "a wide table with thousands of empty rows": `${"|a".repeat(300)}|\n${"|-".repeat(300)}|\n${"|\n".repeat(48_000)}`,
  "emphasis that never closes": fill("a**b"),
  "half links": fill("[a]("),
  "a list of 50,000 empty items": fill("-\n"),
};

const ORDINARY = `# Notes for TT-1

Some *emphasis*, **bold**, ~~struck~~ and a [link](https://example.com).

> A quote
> > in a quote

1. First
   - nested
     - deeper
2. Second

| a | b |
| - | - |
| 1 | 2 |

>>> Agent notes
- [x] done
>>>

\`\`\`text
${lines(300, () => "a[0][1] = b[2][3]; // ** _ [ ] >>> > > >")}
\`\`\`
`;

async function page(source: string) {
  const stream = await renderToReadableStream(await Markdown({ source }));
  await stream.allReady;
  return new Response(stream).text();
}
const preview = (source: string) =>
  renderToStaticMarkup(createElement(MarkdownPreview, { source }));

describe("extreme markdown (TT-39)", () => {
  it.each(Object.entries(EXTREME))(
    "shows as written: %s",
    async (_, source) => {
      expect(source.length).toBeLessThanOrEqual(LIMIT);
      const start = performance.now();
      for (const html of [await page(source), preview(source)]) {
        expect(html).toContain("markdown-plain");
        expect(html).toContain(source.slice(0, 50).replaceAll(">", "&gt;"));
      }
      // It isn't even tried, so this is far below the page's time limit.
      expect(performance.now() - start).toBeLessThan(2_000);
    },
  );

  it("formats ordinary text, also with code that is full of markers", async () => {
    for (const html of [await page(ORDINARY), preview(ORDINARY)]) {
      expect(html).not.toContain("markdown-plain");
      for (const tag of ["h1", "em", "strong", "del", "blockquote", "table"])
        expect(html).toContain(`<${tag}`);
      expect(html).toContain("<summary>Agent notes</summary>");
      expect(html).toContain('href="/TT-1"');
    }
  });

  it("formats lists 20 deep and a long document", async () => {
    const list = lines(
      20,
      (depth) => `${"  ".repeat(depth)}- level ${String(depth)}`,
    );
    expect(await page(list)).toContain("level 19</li>");
    const long = fill(
      "Some `code`, **bold** and [a link](/x).\n\n- one\n- two\n\n",
    );
    expect(() => {
      checkMarkdownSource(long);
    }).not.toThrow();
  });

  it("checks each line in linear time", async () => {
    // The first took 7 s with a pattern that backtracked, and it is short.
    const table = `| - ${"| ".repeat(26)}x |`;
    const start = performance.now();
    for (const html of [await page(table), preview(table)])
      expect(html).not.toContain("markdown-plain");
    const pieces = [
      "| ",
      "|-",
      ":-",
      "- ",
      "> ",
      "1.",
      " ",
      "\t",
      "`",
      "~",
      "+",
    ];
    for (const a of pieces) {
      for (const b of pieces) {
        for (const line of [
          fill(a) + "x",
          fill(a + b) + "x",
          a + fill(b) + "x",
        ])
          try {
            checkMarkdownSource(line);
          } catch (error) {
            expect(error).toBeInstanceOf(MarkdownTooComplexError);
          }
      }
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 20_000);

  it("escapes HTML in text shown as written", async () => {
    const source = `<img src=x onerror=alert(1)>\n${"> ".repeat(4_000)}`;
    for (const html of [await page(source), preview(source)]) {
      expect(html).toContain("&lt;img src=x");
      expect(html).not.toContain("<img");
    }
  });
});

describe("withTimeLimit", () => {
  it("returns or throws what the work does", () => {
    expect(withTimeLimit(1_000, () => withTimeLimit(1_000, () => 7) + 1)).toBe(
      8,
    );
    expect(() =>
      withTimeLimit(1_000, () => {
        throw new RangeError("mine");
      }),
    ).toThrow("mine");
  });

  it("stops work that never ends", () => {
    expect(() =>
      withTimeLimit(50, () => {
        for (;;);
      }),
    ).toThrow(/timed out/);
    expect(withTimeLimit(50, () => "next")).toBe("next");
  });
});
