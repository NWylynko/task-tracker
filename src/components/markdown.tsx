import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import { MarkdownAsync } from "react-markdown";
import remarkGfm from "remark-gfm";
import { createHighlighter, type Highlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { remarkItemKeys } from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * One highlighter per process. It starts with just the two themes and loads
 * each language's grammar the first time a code block uses it, instead of
 * loading every bundled grammar up front.
 */
let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
  highlighter ??= createHighlighter({
    themes: ["github-light", "github-dark"],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

/**
 * Renders markdown on the server with syntax highlighting. Raw HTML in the
 * source is never rendered (react-markdown escapes it by default).
 */
export async function Markdown({
  source,
  className,
}: {
  source: string;
  className?: string;
}) {
  if (source.trim() === "") return null;
  const shiki = await getHighlighter();
  return (
    <div className={cn("markdown", className)}>
      <MarkdownAsync
        remarkPlugins={[remarkGfm, remarkItemKeys]}
        rehypePlugins={[
          [
            rehypeShikiFromHighlighter,
            shiki,
            {
              themes: { light: "github-light", dark: "github-dark" },
              defaultColor: false,
              lazy: true,
              fallbackLanguage: "text",
              defaultLanguage: "text",
            },
          ],
        ]}
        components={{
          a: ({ href, children, ...props }) => {
            const external =
              typeof href === "string" && /^https?:\/\//.test(href);
            return (
              <a
                href={href}
                {...(external
                  ? { target: "_blank", rel: "noreferrer noopener" }
                  : {})}
                {...props}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </MarkdownAsync>
    </div>
  );
}
