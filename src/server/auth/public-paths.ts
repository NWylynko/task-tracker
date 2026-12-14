/**
 * Paths reachable without Cloudflare Access. Cloudflare must bypass these
 * too (see README): agents reach /mcp and the OAuth endpoints with their own
 * tokens, and the PIN page is shown on whatever device starts a connection.
 * Everything else requires a verified Access JWT.
 */
const EXACT = new Set([
  "/mcp",
  "/skill.md",
  "/healthz",
  "/readyz",
  "/robots.txt",
  "/favicon.ico",
]);

const PREFIXES = ["/.well-known/", "/api/auth/", "/connect/", "/_next/"];

export function isPublicPath(pathname: string): boolean {
  if (EXACT.has(pathname) || pathname === "/connect") return true;
  return PREFIXES.some((prefix) => pathname.startsWith(prefix));
}
