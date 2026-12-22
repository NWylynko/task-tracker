"use client";

import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownComponents } from "@/components/markdown-components";
import { remarkCollapsible } from "@/lib/collapsible";
import {
  kindFromName,
  remarkAttachments,
  remarkItemKeys,
} from "@/lib/markdown";

const previewKind = (_id: string, alt: string) => kindFromName(alt);

/** Client-side preview while editing (no syntax highlighting). */
export function MarkdownPreview({ source }: { source: string }) {
  if (source.trim() === "") {
    return <p className="text-sm text-muted-foreground">Nothing to preview.</p>;
  }
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[
          remarkGfm,
          remarkCollapsible,
          remarkItemKeys,
          [remarkAttachments, { kindOf: previewKind }],
        ]}
        components={markdownComponents}
      >
        {source}
      </Markdown>
    </div>
  );
}
