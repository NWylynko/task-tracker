/**
 * Shared by the upload routes and the browser. Imports nothing.
 *
 * Uploads are sent in chunks of at most this many bytes, one request each:
 * well under Next.js's 10 MB proxy body buffer and Cloudflare's request
 * limit (see src/server/storage/upload-sessions.ts).
 */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

/** Upload settings the server hands to the web app's editors. */
export type AttachmentSettings = {
  enabled: boolean;
  /** Maximum sizes in bytes. */
  limits: { image: number; video: number };
};

const MEGABYTE = 1024 * 1024;

/** "512 KB", "3.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < MEGABYTE) return `${String(Math.round(bytes / 1024))} KB`;
  return `${String(Math.round((bytes / MEGABYTE) * 10) / 10)} MB`;
}
