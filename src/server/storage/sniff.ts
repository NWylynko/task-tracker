import type { AttachmentContentType } from "@/lib/attachment-types";

/** Bytes needed to recognise every accepted type. */
export const SNIFF_BYTES = 64;

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function ascii(text: string) {
  return Array.from(new TextEncoder().encode(text));
}

function contains(bytes: Uint8Array, needle: number[]) {
  outer: for (let start = 0; start + needle.length <= bytes.length; start++) {
    for (let index = 0; index < needle.length; index++) {
      if (bytes[start + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Identifies an accepted file type from its first bytes, or returns null.
 * Only the formats in ATTACHMENT_TYPES are recognised; anything else
 * (including SVG, HTML, QuickTime and Matroska) is refused.
 */
export function sniffContentType(
  head: Uint8Array,
): AttachmentContentType | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(head, ascii("GIF87a")) || startsWith(head, ascii("GIF89a")))
    return "image/gif";
  if (startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8))
    return "image/webp";
  // ISO base media: a box size, then `ftyp` and the major brand. QuickTime
  // (`qt  `) is a different format that browsers don't all play.
  if (startsWith(head, ascii("ftyp"), 4) && !startsWith(head, ascii("qt  "), 8))
    return "video/mp4";
  // EBML header whose DocType is webm (not generic Matroska).
  if (
    startsWith(head, [0x1a, 0x45, 0xdf, 0xa3]) &&
    contains(head.subarray(0, SNIFF_BYTES), [
      0x42,
      0x82,
      0x84,
      ...ascii("webm"),
    ])
  )
    return "video/webm";
  return null;
}
