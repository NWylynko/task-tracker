import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The one route OVERVIEW_TOKEN opens (TT-87). The proxy lets it through
 * without an Access token, because its caller is inside the cluster. It isn't
 * a public path: Cloudflare must not bypass it.
 */
export const OVERVIEW_PATH = "/api/overview";

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Whether the request carries this token. Takes as long for any wrong one. */
export function hasOverviewToken(request: Request, token: string): boolean {
  const sent = /^Bearer (.+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  return timingSafeEqual(digest(sent ?? ""), digest(token));
}
