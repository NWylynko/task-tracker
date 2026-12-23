import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import type { Root } from "hast";
import { createHash } from "node:crypto";
import MarkdownSync, { MarkdownAsync } from "react-markdown";
import remarkGfm from "remark-gfm";
import { createHighlighter, type Highlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { markdownComponents } from "@/components/markdown-components";
import { MarkdownPlain } from "@/components/markdown-plain";
import type { AttachmentKind } from "@/lib/attachment-types";
import { CODE_COLOR_REPLACEMENTS, CODE_THEMES } from "@/lib/code-theme";
import { remarkCollapsible } from "@/lib/collapsible";
import {
  attachmentIdsIn,
  kindFromName,
  remarkAttachments,
  remarkItemKeys,
} from "@/lib/markdown";
import { checkMarkdownSource, rehypeLimits } from "@/lib/markdown-limits";
import { db } from "@/server/db/client";
import { attachmentKinds } from "@/server/domain/attachments";
import { logger } from "@/server/logger";
import { withTimeLimit } from "@/server/time-limit";
import { cn } from "@/lib/utils";

/**
 * One highlighter per process. It starts with just the two themes and loads
 * each language's grammar the first time a code block uses it, instead of
 * loading every bundled grammar up front.
 */
let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
  highlighter ??= createHighlighter({
    themes: Object.values(CODE_THEMES),
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

type KindOf = (id: string, alt: string) => AttachmentKind;

/** Parsing blocks every other request, so it gets this long (TT-39). */
const PARSE_MS = 3_000;
/** Texts that failed, so that each page load doesn't try them again. */
const failed = new Map<string, number>();
const FAILED_FOR_MS = 10 * 60_000;
const FAILED_MAX = 500;

/** The HTML tree of some markdown, or null when it is too complex. */
function parseMarkdown(source: string, kindOf: KindOf): Root | null {
  const key = createHash("sha256").update(source).digest("base64");
  const until = failed.get(key);
  if (until !== undefined && Date.now() < until) return null;
  let parsed: Root | null = null;
  // Keeps the finished tree, and leaves nothing to render.
  const capture = () => (tree: Root) => {
    parsed = tree;
    return { type: "root", children: [] } satisfies Root;
  };
  try {
    withTimeLimit(PARSE_MS, () => {
      checkMarkdownSource(source);
      MarkdownSync({
        children: source,
        remarkPlugins: [
          remarkGfm,
          remarkCollapsible,
          remarkItemKeys,
          [remarkAttachments, { kindOf }],
        ],
        rehypePlugins: [rehypeLimits, capture],
      });
    });
    return parsed;
  } catch (error) {
    logger.warn(
      { reason: String(error), length: source.length },
      "markdown shown as plain text",
    );
    const oldest = failed.keys().next();
    if (failed.size >= FAILED_MAX && !oldest.done) failed.delete(oldest.value);
    failed.set(key, Date.now() + FAILED_FOR_MS);
    return null;
  }
}

/**
 * Renders markdown on the server with syntax highlighting. Raw HTML in the
 * source is never rendered (react-markdown escapes it by default).
 * `![name](/attachments/<id>)` renders as the stored image or video. Text
 * that is too complex shows as it was written.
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
  const kindOf: KindOf = (id, alt) => kinds.get(id) ?? kindFromName(alt);
  const tree = parseMarkdown(source, kindOf);
  if (!tree) {
    return (
      <div className={cn("markdown", className)}>
        <MarkdownPlain source={source} />
      </div>
    );
  }
  return (
    <div className={cn("markdown", className)}>
      <MarkdownAsync
        rehypePlugins={[
          () => () => tree,
          [
            rehypeShikiFromHighlighter,
            shiki,
            {
              themes: CODE_THEMES,
              colorReplacements: CODE_COLOR_REPLACEMENTS,
              defaultColor: false,
              lazy: true,
              fallbackLanguage: "text",
              defaultLanguage: "text",
            },
          ],
        ]}
        components={markdownComponents}
      />
    </div>
  );
}
