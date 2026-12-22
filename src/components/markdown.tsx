import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import { MarkdownAsync } from "react-markdown";
import remarkGfm from "remark-gfm";
import { createHighlighter, type Highlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { markdownComponents } from "@/components/markdown-components";
import type { AttachmentKind } from "@/lib/attachment-types";
import { remarkCollapsible } from "@/lib/collapsible";
import {
  attachmentIdsIn,
  kindFromName,
  remarkAttachments,
  remarkItemKeys,
} from "@/lib/markdown";
import { db } from "@/server/db/client";
import { attachmentKinds } from "@/server/domain/attachments";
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
 * `![name](/attachments/<id>)` renders as the stored image or video.
 */
export async function Markdown({
  source,
  className,
}: {
  source: string;
  className?: string;
}) {
  if (source.trim() === "") return null;
  const ids = attachmentIdsIn(source);
  const [shiki, kinds] = await Promise.all([
    getHighlighter(),
    ids.length > 0
      ? attachmentKinds(db(), ids)
      : Promise.resolve(new Map<string, AttachmentKind>()),
  ]);
  // Stored attachments know their type; an unknown id (deleted, or from
  // another tracker) falls back to the name.
  const kindOf = (id: string, alt: string) =>
    kinds.get(id) ?? kindFromName(alt);
  return (
    <div className={cn("markdown", className)}>
      <MarkdownAsync
        remarkPlugins={[
          remarkGfm,
          remarkCollapsible,
          remarkItemKeys,
          [remarkAttachments, { kindOf }],
        ]}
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
        components={markdownComponents}
      >
        {source}
      </MarkdownAsync>
    </div>
  );
}
