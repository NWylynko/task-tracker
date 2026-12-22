import { ownerRoute } from "@/server/storage/upload-route";
import { cancelUpload, putChunk } from "@/server/storage/upload-sessions";

/**
 * One chunk of an upload: the raw bytes, `?offset=` where they start, and
 * `X-Chunk-Length` their size as sent (so a body cut short on the way is
 * refused, not stored). The last chunk returns the attachment.
 */
export function PUT(
  request: Request,
  context: RouteContext<"/api/uploads/[id]">,
) {
  return ownerRoute(request, async () => {
    const { id } = await context.params;
    const url = new URL(request.url);
    const offset = Number(url.searchParams.get("offset") ?? "");
    const length = Number(request.headers.get("x-chunk-length") ?? "");
    const result = await putChunk(id, offset, length, request.body);
    if (!result.done) return result;
    const { attachment } = result;
    return {
      done: true,
      attachment: {
        id: attachment.id,
        url: attachment.url,
        filename: attachment.filename,
        kind: attachment.kind,
        size: attachment.size,
      },
    };
  });
}

/** Abandons an upload. */
export function DELETE(
  request: Request,
  context: RouteContext<"/api/uploads/[id]">,
) {
  return ownerRoute(request, async () => {
    const { id } = await context.params;
    await cancelUpload(id);
    return { canceled: true };
  });
}
