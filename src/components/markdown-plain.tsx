/** Markdown that can't be formatted (TT-39): the text as it was written. */
export function MarkdownPlain({ source }: { source: string }) {
  return (
    <div data-testid="markdown-plain">
      <p className="text-xs text-muted-foreground">
        This text is too complex to format, so it&apos;s shown as written.
      </p>
      <pre className="max-h-[32rem] overflow-y-auto break-words whitespace-pre-wrap">
        {source}
      </pre>
    </div>
  );
}
