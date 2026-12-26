import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_COOKIE,
  ACCESS_HEADER,
  identifyViewer,
} from "@/server/auth/access";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { OVERVIEW_PATH } from "@/server/auth/overview-token";
import { isPublicPath } from "@/server/auth/public-paths";
import { READ_ONLY_REFUSAL, readerMaySend } from "@/server/auth/reader";
import { logger } from "@/server/logger";

/**
 * Gate for the web app: every request outside the public paths and the
 * overview must carry a valid Cloudflare Access JWT, and a reader may only
 * read. Pages and actions verify again in the data
 * access layer (src/server/auth/session.ts), so this is not the only check.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();
  // Its route asks for its own token, and takes no other sign-in.
  if (pathname === OVERVIEW_PATH) return NextResponse.next();

  const token =
    request.headers.get(ACCESS_HEADER) ??
    request.cookies.get(ACCESS_COOKIE)?.value;
  try {
    const viewer = await identifyViewer(token);
    if (
      viewer.kind === "reader" &&
      !readerMaySend(request.method, pathname, request.headers)
    ) {
      logger.warn(
        { path: pathname, method: request.method, reader: viewer.name },
        "refused: read-only sign-in",
      );
      return NextResponse.json(
        { error: READ_ONLY_REFUSAL, code: "forbidden" },
        { status: 403 },
      );
    }
    return NextResponse.next();
  } catch (error) {
    const reason =
      error instanceof AccessDeniedError
        ? error.message
        : "access check failed";
    if (error instanceof AccessDeniedError) {
      logger.warn({ path: pathname, reason }, "request denied");
    } else {
      // Fail closed, but loudly: usually missing or invalid configuration.
      logger.error({ err: error, path: pathname }, "access check failed");
    }
    const wantsJson =
      pathname.startsWith("/api/") ||
      request.headers.get("accept")?.includes("application/json") === true;
    return wantsJson
      ? NextResponse.json({ error: "forbidden", reason }, { status: 403 })
      : new NextResponse(
          `Forbidden: sign in through Cloudflare Access.\n(${reason})\n`,
          { status: 403, headers: { "content-type": "text/plain" } },
        );
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
