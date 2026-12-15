import "server-only";
import { UPLOAD_CHUNK_BYTES } from "@/lib/uploads";
import { clientIp, createRateLimiter } from "@/server/auth/agents/rate-limit";
import { verifyAgentToken } from "@/server/auth/agents/connections";
import {
  endUpload,
  findPendingUpload,
} from "@/server/domain/attachment-uploads";
import { normaliseDeclared, UNSPECIFIC } from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { logger } from "@/server/logger";
import { putChunk } from "@/server/storage/upload-sessions";
import { toAttachmentOut } from "./views";

/**
 * PUT /mcp with an upload token from create_upload (TT-13): one chunk of
 * the file per request, fed into the upload session the token is bound to
 * (src/server/storage/upload-sessions.ts, shared with the web app). Chunks
 * keep every request under the 10 MB body buffer Next.js applies while
 * proxy.ts runs.
 *
 * The /mcp route runs its Host/Origin checks first; this then rate-limits
 * and validates the token, and only then reads the body. The token is the
 * credential, so it is never logged; a bearer token, when the client sends
 * one too, must belong to the same connection.
 *
 * The token comes from the X-Upload-Token header (preferred) or the
 * `upload` query parameter (fallback for clients that can't set headers;
 * it may end up in access logs, which is why tokens are bound to one
 * session and short-lived). Each request carries `?offset=` and
 * X-Chunk-Length (or just Content-Length).
 */

export const UPLOAD_HEADER = "x-upload-token";
export const UPLOAD_PARAM = "upload";

/**
 * A fixed window per client IP, like /connect/start, sized for a 100 MB
 * video in 4 MB chunks plus retries.
 */
const limited = createRateLimiter({ max: 120, windowMs: 60_000 });

/** The upload token a request carries, header first. */
export function uploadTokenOf(request: Request): string | null {
  const header = request.headers.get(UPLOAD_HEADER);
  if (header !== null) return header.trim();
  return new URL(request.url).searchParams.get(UPLOAD_PARAM);
}

function json(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

function refusal(
  status: number,
  error: string,
  message: string,
  hint?: string,
  headers?: Record<string, string>,
) {
  return json(status, { error, message, ...(hint ? { hint } : {}) }, headers);
}

const DEAD_TOKEN_HINT =
  "An upload token works for one file, for 10 minutes, until the upload finishes or fails. Call create_upload again for a new one.";

const USED_UP =
  "This upload is over: call create_upload again and send the file from the start.";

const DOMAIN_STATUS: Record<string, number> = {
  invalid: 400,
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  unavailable: 503,
};

/** A whole number from a header or parameter, or null. */
function integer(value: string | null): number | null {
  if (value === null || !/^\d{1,15}$/.test(value.trim())) return null;
  return Number(value);
}

export async function handleUpload(
  request: Request,
  token: string,
): Promise<Response> {
  if (limited(clientIp(request))) {
    return refusal(
      429,
      "rate_limited",
      "Too many upload requests from this address.",
      "Wait a minute, then send the next chunk.",
      { "retry-after": "60" },
    );
  }

  const upload = await findPendingUpload(token);
  if (!upload) {
    return refusal(
      404,
      "invalid_upload",
      "This upload token is invalid, expired or finished.",
      DEAD_TOKEN_HINT,
    );
  }

  // The token alone is enough, but a bearer token, when sent, must be a
  // valid one for the same connection.
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    const info = bearer ? await verifyAgentToken(bearer) : null;
    if (!info) {
      return refusal(
        401,
        "invalid_token",
        "The access token is invalid, expired or revoked.",
        "Send the upload without an Authorization header, or with your current one.",
      );
    }
    if (info.connectionId !== upload.connectionId) {
      return refusal(
        403,
        "wrong_connection",
        "This upload token belongs to another connection.",
        "Use the token your own create_upload call returned.",
      );
    }
  }

  const declared = normaliseDeclared(
    request.headers.get("content-type") ?? undefined,
  );
  if (!UNSPECIFIC.has(declared) && declared !== upload.contentType) {
    return refusal(
      415,
      "wrong_type",
      `This upload is for ${upload.contentType}; the request says ${declared}.`,
      "Send chunks as application/octet-stream or the file's own type.",
    );
  }

  const offset = integer(new URL(request.url).searchParams.get("offset"));
  const chunkLength = integer(request.headers.get("x-chunk-length"));
  const contentLength = integer(request.headers.get("content-length"));
  const length = chunkLength ?? contentLength;
  if (offset === null) {
    return refusal(
      400,
      "missing_offset",
      "Each chunk needs `?offset=`: where in the file it starts.",
    );
  }
  if (length === null) {
    return refusal(
      411,
      "missing_length",
      "Each chunk needs an X-Chunk-Length (or Content-Length) header.",
    );
  }
  if (
    chunkLength !== null &&
    contentLength !== null &&
    chunkLength !== contentLength
  ) {
    return refusal(
      400,
      "length_mismatch",
      "X-Chunk-Length and Content-Length disagree.",
    );
  }
  if (length > UPLOAD_CHUNK_BYTES || offset + length > upload.size) {
    return refusal(
      413,
      "chunk_too_large",
      length > UPLOAD_CHUNK_BYTES
        ? `Chunks can be at most ${String(UPLOAD_CHUNK_BYTES)} bytes.`
        : `This chunk runs past the declared ${String(upload.size)} bytes.`,
      "Split the file into chunks of at most chunkSize bytes, sent in order.",
    );
  }

  try {
    const result = await putChunk(
      upload.sessionId,
      offset,
      length,
      request.body,
    );
    if (!result.done) {
      return json(200, {
        done: false,
        received: result.received,
        nextOffset: result.received,
        size: upload.size,
      });
    }
    await endUpload(upload);
    return json(201, { done: true, ...toAttachmentOut(result.attachment) });
  } catch (error) {
    // A chunk already in flight leaves the session alone; anything else
    // has ended it, so the token dies with it.
    const busy = error instanceof DomainError && error.code === "conflict";
    if (!busy) await endUpload(upload);
    if (error instanceof DomainError) {
      return refusal(
        DOMAIN_STATUS[error.code] ?? 400,
        error.code,
        error.message,
        busy ? error.hint : USED_UP,
      );
    }
    // Never log the request (its URL may carry the token).
    logger.error({ err: error, upload: upload.id }, "upload chunk failed");
    return refusal(
      500,
      "internal",
      "The tracker hit an internal error while saving the upload.",
      USED_UP,
    );
  }
}
