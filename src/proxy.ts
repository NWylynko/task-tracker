import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_COOKIE,
  ACCESS_HEADER,
  identifyOwner,
} from "@/server/auth/access";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { isPublicPath } from "@/server/auth/public-paths";
import { logger } from "@/server/logger";

/**
 * Gate for the web app: every request outside the public paths must carry a
 * valid Cloudflare Access JWT. Pages and actions verify again in the data
 * access layer (src/server/auth/session.ts), so this is not the only check.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();

  const token =
    request.headers.get(ACCESS_HEADER) ??
    request.cookies.get(ACCESS_COOKIE)?.value;
  try {
    await identifyOwner(token);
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
  // `/mcp` (exactly) is public anyway (isPublicPath) and checks its own
  // tokens. It is left out so Next.js doesn't buffer its request bodies:
  // proxy truncates bodies over proxyClientMaxBodySize (10 MB), which would
  // cut off upload PUTs (TT-13). Everything under /mcp/ still runs proxy.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|mcp$).*)"],
};
