"use client";

import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownComponents } from "@/components/markdown-components";
import { MarkdownPlain } from "@/components/markdown-plain";
import { remarkCollapsible } from "@/lib/collapsible";
import {
  kindFromName,
  remarkAttachments,
  remarkItemKeys,
} from "@/lib/markdown";
import { checkMarkdownSource, rehypeLimits } from "@/lib/markdown-limits";

const previewKind = (_id: string, alt: string) => kindFromName(alt);

/** Client-side preview while editing (no syntax highlighting). */
export function MarkdownPreview({ source }: { source: string }) {
  if (source.trim() === "") {
    return <p className="text-sm text-muted-foreground">Nothing to preview.</p>;
  }
  return <div className="markdown">{render(source)}</div>;
}

/** Called as a function, so that text it can't take ends here (TT-39). */
function render(source: string) {
  try {
    checkMarkdownSource(source);
    return Markdown({
      children: source,
      remarkPlugins: [
        remarkGfm,
        remarkCollapsible,
        remarkItemKeys,
        [remarkAttachments, { kindOf: previewKind }],
      ],
      rehypePlugins: [rehypeLimits],
      components: markdownComponents,
    });
  } catch {
    return <MarkdownPlain source={source} />;
  }
}
