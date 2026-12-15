/**
 * Response headers for every route, set in next.config.ts.
 *
 * The Content Security Policy has no nonces: Cache Components prerenders
 * static shells, and a shell can't carry a per-request nonce, so inline
 * scripts (React's flight data and the theme script) are allowed. The XSS
 * defences are React's escaping and markdown rendered without raw HTML; the
 * policy still keeps every other origin out of scripts, styles, fonts,
 * connections, frames, plugins and form posts. Images may come from any
 * https origin so screenshots linked in tickets render; video and audio only
 * from the app itself (attachments).
 */
export function contentSecurityPolicy(dev: boolean): string {
  return [
    "default-src 'self'",
    // React rebuilds server error stacks with eval in development only.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

type Header = { key: string; value: string };

export function securityHeaders(dev: boolean): Header[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(dev) },
    // Browsers only honour this over HTTPS, so it's inert in local development.
    {
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains",
    },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    // Links out (GitHub PRs and so on) don't reveal the tracker's URLs.
    { key: "Referrer-Policy", value: "same-origin" },
    {
      key: "Permissions-Policy",
      value:
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
    },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ];
}

/**
 * Isolates the app's windows from cross-origin openers. Not sent on the agent
 * sign-in paths: Claude opens /api/auth/oauth2/authorize (and so /connect) in
 * a popup and needs to keep its handle on that window.
 */
export const COOP_SOURCE = "/((?!api/auth/|connect).*)";
export const COOP_HEADER: Header = {
  key: "Cross-Origin-Opener-Policy",
  value: "same-origin",
};

/**
 * Attachments (/attachments/<id>) are user-supplied files. Only images and
 * videos are stored, but if one is ever opened on its own it renders in a
 * sandbox (a unique origin, no scripts, no plugins) with nothing else
 * allowed to load, as GitHub does for raw files. Listed after the app-wide
 * policy in next.config.ts, so it replaces it for these paths.
 */
export const ATTACHMENT_SOURCE = "/attachments/:path*";
export const ATTACHMENT_CSP =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";
export const ATTACHMENT_HEADERS: Header[] = [
  { key: "Content-Security-Policy", value: ATTACHMENT_CSP },
];
