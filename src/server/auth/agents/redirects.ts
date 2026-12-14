/**
 * Where an agent's OAuth client may send the owner back to, as in
 * agentic-dev-machines: Claude's hosted callback, loopback addresses on any
 * port (RFC 8252, for CLIs such as Claude Code), and any exact URIs listed in
 * MCP_EXTRA_REDIRECT_URIS. Everything else is refused at registration and at
 * authorization.
 */

export const CLAUDE_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

type Loopback = { host: string; path: string };

/** Host and path of `http://localhost|127.0.0.1[:port]/path`, else null. */
function loopbackParts(uri: string): Loopback | null {
  if (!uri.startsWith("http://")) return null;
  const rest = uri.slice("http://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return null;
  const authority = rest.slice(0, slash);
  const path = rest.slice(slash);
  const colon = authority.indexOf(":");
  const host = colon < 0 ? authority : authority.slice(0, colon);
  const port = colon < 0 ? null : authority.slice(colon + 1);
  const validPort = port === null || /^[0-9]{1,5}$/.test(port);
  if (!["localhost", "127.0.0.1"].includes(host) || !validPort) return null;
  if (path.includes("#")) return null;
  return { host, path };
}

export function isAllowedRedirectUri(
  uri: string,
  extra: readonly string[] = [],
): boolean {
  return (
    uri === CLAUDE_REDIRECT_URI ||
    extra.includes(uri) ||
    loopbackParts(uri) !== null
  );
}

/** RFC 8252 §7.3: a loopback redirect matches whatever port the client opened. */
export function redirectMatches(registered: string, requested: string) {
  if (registered === requested) return true;
  const a = loopbackParts(registered);
  const b = loopbackParts(requested);
  return a !== null && b !== null && a.host === b.host && a.path === b.path;
}

/** The host shown to the owner: "claude.ai", "localhost:33418". */
export function redirectHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return uri;
  }
}
