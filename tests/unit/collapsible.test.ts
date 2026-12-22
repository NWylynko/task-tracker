import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { remarkCollapsible } from "@/lib/collapsible";
import { remarkItemKeys } from "@/lib/markdown";

function render(...lines: string[]) {
  return renderToStaticMarkup(
    createElement(
      Markdown,
      { remarkPlugins: [remarkGfm, remarkCollapsible, remarkItemKeys] },
      lines.join("\n"),
    ),
  ).replaceAll("\n", "");
}

describe("collapsible sections", () => {
  it("render as closed <details> with the markdown inside", () => {
    expect(
      render(
        "Before",
        ">>> Agent notes",
        "Some **bold** text.",
        "- one",
        "- two",
        ">>>",
        "After",
      ),
    ).toBe(
      "<p>Before</p><details><summary>Agent notes</summary>" +
        "<p>Some <strong>bold</strong> text.</p><ul><li>one</li><li>two</li></ul>" +
        "</details><p>After</p>",
    );
  });

  it("accept +++, which Linear's API returns", () => {
    expect(render("+++ Notes", "", "Text", "", "+++")).toBe(
      "<details><summary>Notes</summary><p>Text</p></details>",
    );
  });

  it("nest, and hold fenced code that contains markers", () => {
    const html = render(
      ">>> Outer",
      "## Heading",
      ">>> Inner",
      "```py",
      ">>> print(1)",
      ">>>",
      "```",
      ">>>",
      "Tail",
      ">>>",
    );
    expect(html).toMatch(
      /^<details><summary>Outer<\/summary><h2>Heading<\/h2><details><summary>Inner<\/summary><pre>.*<\/pre><\/details><p>Tail<\/p><\/details>$/,
    );
    expect(html).toContain("&gt;&gt;&gt; print(1)&gt;&gt;&gt;");
  });

  it("show an unclosed section as plain text", () => {
    expect(render(">>> Notes", "", "Some **bold** text.")).toBe(
      "<p>&gt;&gt;&gt; Notes</p><p>Some <strong>bold</strong> text.</p>",
    );
    expect(render("+++ Notes", "", "Text")).toBe("<p>+++ Notes</p><p>Text</p>");
    // Only the closed one folds.
    expect(render(">>> Open", "", ">>> Closed", "Text", ">>>")).toBe(
      "<p>&gt;&gt;&gt; Open</p><details><summary>Closed</summary><p>Text</p></details>",
    );
  });

  it("never render raw HTML, in the title or the content", () => {
    const html = render(
      ">>> <img src=x onerror=alert(1)> TT-6",
      "<script>alert(1)</script>",
      "",
      "[x](javascript:alert(1))",
      ">>>",
      "<details><summary>raw</summary></details>",
    );
    expect(html).toContain(
      "<summary>&lt;img src=x onerror=alert(1)&gt; TT-6</summary>",
    );
    expect(html).not.toMatch(/<(img|script)/);
    expect(html).not.toContain("javascript:");
    expect(html.match(/<details>/g)).toHaveLength(1);
  });

  it("stop folding at 20 levels, so deep nesting can't break the page", () => {
    const deep = 10_000;
    const html = render(
      ...Array.from({ length: deep }, () => ">>> Level"),
      "Text",
      ...Array.from({ length: deep }, () => ">>>"),
    );
    expect(html.match(/<details>/g)).toHaveLength(20);
    expect(html.match(/<\/details>/g)).toHaveLength(20);
    expect(html).toContain("Text");
  });

  it("read a title with a long run of spaces quickly", () => {
    const started = performance.now();
    render(`>>> a${" ".repeat(100_000)}b`, "Text", ">>>");
    // Backtracking over the spaces took over 5 seconds.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("leave quotes, headings and stray markers alone", () => {
    expect(render("> quoted")).toBe("<blockquote><p>quoted</p></blockquote>");
    expect(render("## Agent notes", "Text")).toBe(
      "<h2>Agent notes</h2><p>Text</p>",
    );
    expect(render("a", "", "+++")).toBe("<p>a</p><p>+++</p>");
  });
});
