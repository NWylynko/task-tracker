import "server-only";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { getOwner } from "@/server/auth/session";
import type { OwnerActor } from "@/server/domain/actor";
import { DomainError, type DomainErrorCode } from "@/server/domain/errors";
import { logger } from "@/server/logger";

const STATUS: Partial<Record<DomainErrorCode, number>> = {
  not_found: 404,
  invalid: 400,
  conflict: 409,
  forbidden: 403,
  unavailable: 503,
};

function json(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/**
 * True when the request comes from a page on this origin. These routes are only
 * ever called by the app's own pages; a cross-site page can't send these
 * requests anyway (PUT and JSON need a CORS preflight, which is never
 * granted), so this is a second lock, like Server Actions' origin check.
 */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return site === "same-origin";
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ??
    request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Runs a route under /api that writes, for the owner: checks the origin and the Cloudflare
 * Access token (again: the proxy checked it first), and turns refusals into
 * JSON `{ error, code }` with a matching status.
 */
export async function ownerRoute(
  request: Request,
  work: (owner: OwnerActor) => Promise<unknown>,
): Promise<Response> {
  if (!sameOrigin(request)) {
    await request.body?.cancel().catch(() => undefined);
    return json(403, {
      error: "Cross-site request refused.",
      code: "forbidden",
    });
  }
  let owner: OwnerActor;
  try {
    owner = await getOwner();
  } catch (error) {
    await request.body?.cancel().catch(() => undefined);
    if (error instanceof AccessDeniedError) {
      return json(403, {
        error: "Sign in through Cloudflare Access.",
        code: "forbidden",
      });
    }
    // A reader.
    if (error instanceof DomainError) {
      return json(403, { error: error.describe(), code: error.code });
    }
    throw error;
  }
  try {
    return json(200, await work(owner));
  } catch (error) {
    if (error instanceof DomainError) {
      return json(STATUS[error.code] ?? 400, {
        error: error.describe(),
        code: error.code,
      });
    }
    logger.error({ err: error }, "owner route failed");
    return json(500, {
      error: "Something went wrong. Try again.",
      code: "internal",
    });
  }
}
