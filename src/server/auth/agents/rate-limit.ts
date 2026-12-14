/**
 * A fixed-window limit per client IP, in memory (one replica). better-auth
 * limits its own OAuth endpoints; this covers the /connect routes.
 */
export function createRateLimiter(options: { max: number; windowMs: number }) {
  const windows = new Map<string, { start: number; count: number }>();
  return function limited(key: string, now = Date.now()): boolean {
    if (windows.size > 10_000) {
      for (const [k, w] of windows) {
        if (now - w.start >= options.windowMs) windows.delete(k);
      }
    }
    const current = windows.get(key);
    if (!current || now - current.start >= options.windowMs) {
      windows.set(key, { start: now, count: 1 });
      return false;
    }
    current.count += 1;
    return current.count > options.max;
  };
}

/** Cloudflare's view of the caller, as in agentic-dev-machines. */
export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}
