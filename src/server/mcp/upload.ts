import "server-only";
import { clientIp, createRateLimiter } from "@/server/auth/agents/rate-limit";
import { verifyAgentToken } from "@/server/auth/agents/connections";
import {
  consumeUpload,
  findPendingUpload,
} from "@/server/domain/attachment-uploads";
import {
  createAttachment,
  normaliseDeclared,
  UNSPECIFIC,
} from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { logger } from "@/server/logger";
import { attachmentMarkdown } from "./views";

/**
 * PUT /mcp with an upload token from create_upload (TT-13). The /mcp route
 * runs its Host/Origin checks first; this then rate-limits, validates and
 * consumes the token, and only then reads the body, streaming it into
 * createAttachment. The token is the credential, so it is never logged; a
 * bearer token, when the client sends one too, must belong to the same
 * connection.
 *
 * The token comes from the X-Upload-Token header (preferred) or the
 * `upload` query parameter (fallback for clients that can't set headers;
 * it may end up in access logs, which is why tokens are single-use and
 * short-lived).
 */

export const UPLOAD_HEADER = "x-upload-token";
export const UPLOAD_PARAM = "upload";

/** Like /connect/start: a fixed window per client IP. */
const limited = createRateLimiter({ max: 30, windowMs: 60_000 });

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
  "Upload URLs work once and for 10 minutes. Call create_upload again for a new one.";

const USED_UP =
  "This upload URL is now used up: call create_upload again to retry.";

const DOMAIN_STATUS: Record<string, number> = {
  invalid: 400,
  not_found: 404,
  forbidden: 403,
  unavailable: 503,
};

/** Raised by exactSize when the body is not the declared length. */
class SizeMismatchError extends Error {}

/**
 * Passes a stream through, erroring as soon as it exceeds `size` bytes or
 * when it ends short of it.
 */
function exactSize(stream: ReadableStream<Uint8Array>, size: number) {
  let received = 0;
  let mismatch: "more" | "fewer" | null = null;
  const checked = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.length;
        if (received > size) {
          mismatch = "more";
          controller.error(new SizeMismatchError());
          return;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (received !== size) {
          mismatch = "fewer";
          controller.error(new SizeMismatchError());
        }
      },
    }),
  );
  return { stream: checked, mismatch: () => mismatch };
}

export async function handleUpload(
  request: Request,
  token: string,
): Promise<Response> {
  if (limited(clientIp(request))) {
    return refusal(
      429,
      "rate_limited",
      "Too many uploads from this address.",
      "Wait a minute, then try again.",
      { "retry-after": "60" },
    );
  }

  const upload = await findPendingUpload(token);
  if (!upload) {
    return refusal(
      404,
      "invalid_upload",
      "This upload URL is invalid, expired or already used.",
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
        "This upload URL belongs to another connection.",
        "Use the upload URL your own create_upload call returned.",
      );
    }
  }

  const length = request.headers.get("content-length");
  if (length !== null && Number(length) !== upload.size) {
    return Number(length) > upload.size
      ? refusal(
          413,
          "too_large",
          `This upload URL is for ${String(upload.size)} bytes; the request has ${length}.`,
          "Call create_upload again with the file's exact size.",
        )
      : refusal(
          400,
          "size_mismatch",
          `This upload URL is for ${String(upload.size)} bytes; the request has ${length}.`,
          "Call create_upload again with the file's exact size.",
        );
  }
  const declared = normaliseDeclared(
    request.headers.get("content-type") ?? undefined,
  );
  if (!UNSPECIFIC.has(declared) && declared !== upload.contentType) {
    return refusal(
      415,
      "wrong_type",
      `This upload URL is for ${upload.contentType}; the request says ${declared}.`,
      `Send it with Content-Type: ${upload.contentType}, or call create_upload again with the right type.`,
    );
  }
  if (!request.body) {
    return refusal(400, "empty", "The request has no body.");
  }

  if (!(await consumeUpload(upload.id))) {
    return refusal(
      404,
      "invalid_upload",
      "This upload URL is invalid, expired or already used.",
      DEAD_TOKEN_HINT,
    );
  }

  const body = exactSize(request.body, upload.size);
  try {
    const attachment = await createAttachment(
      {
        kind: "agent",
        name: upload.agentName,
        connectionId: upload.connectionId,
        connectionName: upload.connectionName,
      },
      {
        key: upload.key,
        ...(upload.commentId ? { commentId: upload.commentId } : {}),
        filename: upload.filename,
        contentType: upload.contentType,
        size: upload.size,
        body: body.stream,
      },
    );
    return json(201, {
      id: attachment.id,
      key: attachment.key,
      commentId: attachment.commentId,
      filename: attachment.filename,
      contentType: attachment.contentType,
      kind: attachment.kind,
      size: attachment.size,
      url: attachment.url,
      markdown: attachmentMarkdown(attachment),
    });
  } catch (error) {
    const mismatch = body.mismatch();
    if (mismatch) {
      return refusal(
        mismatch === "more" ? 413 : 400,
        "size_mismatch",
        `The upload had ${mismatch} bytes than the ${String(upload.size)} declared, so it was not saved.`,
        `Declare the file's exact size. ${USED_UP}`,
      );
    }
    if (error instanceof DomainError) {
      return refusal(
        DOMAIN_STATUS[error.code] ?? 400,
        error.code,
        error.message,
        [error.hint, USED_UP].filter(Boolean).join(" "),
      );
    }
    // Never log the request (its URL may carry the token).
    logger.error({ err: error, upload: upload.id }, "upload failed");
    return refusal(
      500,
      "internal",
      "The tracker hit an internal error while saving the upload.",
      USED_UP,
    );
  }
}
