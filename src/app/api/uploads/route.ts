import { DomainError } from "@/server/domain/errors";
import { ownerRoute } from "@/server/storage/upload-route";
import { startUpload } from "@/server/storage/upload-sessions";

/**
 * Starts an attachment upload: JSON `{ key, filename, contentType, size }`,
 * without `key` when the item doesn't exist yet (the create dialog).
 * Returns `{ uploadId, chunkSize }`; the bytes follow with
 * PUT /api/uploads/<uploadId>. Behind Cloudflare Access (not a public path).
 */
export function POST(request: Request) {
  return ownerRoute(request, async (owner) => {
    let input: unknown;
    try {
      input = await request.json();
    } catch {
      throw new DomainError("invalid", "Send the upload's details as JSON.");
    }
    return startUpload(owner, input);
  });
}
