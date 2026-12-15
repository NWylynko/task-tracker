/**
 * The file types attachments accept. Shared by the server (validation,
 * serving) and the browser (TT-12's picker), so it imports nothing.
 * Never add SVG, HTML or anything else a browser can execute.
 */
export const ATTACHMENT_TYPES = {
  "image/png": { kind: "image", extension: "png" },
  "image/jpeg": { kind: "image", extension: "jpg" },
  "image/gif": { kind: "image", extension: "gif" },
  "image/webp": { kind: "image", extension: "webp" },
  "video/mp4": { kind: "video", extension: "mp4" },
  "video/webm": { kind: "video", extension: "webm" },
} as const;

export type AttachmentContentType = keyof typeof ATTACHMENT_TYPES;
export type AttachmentKind =
  (typeof ATTACHMENT_TYPES)[AttachmentContentType]["kind"];

export const ATTACHMENT_CONTENT_TYPES = Object.keys(
  ATTACHMENT_TYPES,
) as AttachmentContentType[];

export function isAttachmentContentType(
  value: string,
): value is AttachmentContentType {
  return Object.hasOwn(ATTACHMENT_TYPES, value);
}
