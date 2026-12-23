"use client";

import Markdown, { type Components } from "react-markdown";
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

const previewComponents: Components = {
  ...markdownComponents,
  // Shiki does this on saved text: a block that scrolls sideways has to be
  // reachable with the keyboard.
  pre: ({ node: _node, ...props }) => <pre tabIndex={0} {...props} />,
};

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
      components: previewComponents,
    });
  } catch {
    return <MarkdownPlain source={source} />;
  }
}
