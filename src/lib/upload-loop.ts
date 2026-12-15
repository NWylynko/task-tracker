/**
 * The shell loop agents use to send a file to create_upload's URL in
 * chunks (dd + curl). The tool's result fills it in; SKILL.md section 9
 * shows the same loop (tests/unit/guide.test.ts keeps them in step).
 * Imports nothing, so the e2e test can run it as is.
 */

/** A POSIX shell loop sending `file` (in the current directory). */
export function uploadLoop(options: {
  file: string;
  url: string;
  token: string;
  chunkSize: number;
}): string {
  return [
    `FILE=${shellQuote(options.file)} URL=${shellQuote(options.url)} TOKEN=${shellQuote(options.token)} CHUNK=${String(options.chunkSize)}`,
    'SIZE=$(wc -c < "$FILE"); OFFSET=0; PART=$(mktemp)',
    'while [ "$OFFSET" -lt "$SIZE" ]; do',
    '  dd if="$FILE" of="$PART" bs="$CHUNK" skip=$((OFFSET / CHUNK)) count=1 2>/dev/null',
    '  LEN=$(wc -c < "$PART")',
    '  curl --fail-with-body -sS -X PUT "$URL?offset=$OFFSET" \\',
    '    -H "X-Upload-Token: $TOKEN" -H "X-Chunk-Length: $LEN" \\',
    '    -H "Content-Type: application/octet-stream" --data-binary @"$PART" || break',
    "  echo; OFFSET=$((OFFSET + LEN))",
    "done",
    'rm -f "$PART"',
  ].join("\n");
}

/** A value as one single-quoted shell word. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
