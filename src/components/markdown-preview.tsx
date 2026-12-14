"use client";

import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownComponents } from "@/components/markdown-components";
import { remarkItemKeys } from "@/lib/markdown";

/** Client-side preview while editing (no syntax highlighting). */
export function MarkdownPreview({ source }: { source: string }) {
  if (source.trim() === "") {
    return <p className="text-sm text-muted-foreground">Nothing to preview.</p>;
  }
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm, remarkItemKeys]}
        components={markdownComponents}
      >
        {source}
      </Markdown>
    </div>
  );
}
