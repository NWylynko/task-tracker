import { describe, expect, it } from "vitest";
import {
  COOP_SOURCE,
  contentSecurityPolicy,
  securityHeaders,
} from "@/lib/security-headers";

function directives(policy: string) {
  return new Map(
    policy.split("; ").map((directive) => {
      const [name = "", ...values] = directive.split(" ");
      return [name, values];
    }),
  );
}

describe("security headers", () => {
  it("keeps other origins out of everything but images", () => {
    const policy = directives(contentSecurityPolicy(false));
    expect(policy.get("default-src")).toEqual(["'self'"]);
    expect(policy.get("script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(policy.get("connect-src")).toEqual(["'self'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
  });

  it("allows eval only in development", () => {
    expect(contentSecurityPolicy(false)).not.toContain("unsafe-eval");
    expect(contentSecurityPolicy(true)).toContain("'unsafe-eval'");
  });

  it("sends the standard hardening headers", () => {
    const keys = securityHeaders(false).map((header) => header.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "Content-Security-Policy",
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "X-Frame-Options",
        "Referrer-Policy",
        "Permissions-Policy",
      ]),
    );
  });

  it("leaves the agent sign-in popup out of opener isolation", () => {
    // next.config source patterns are anchored path-to-regexp expressions.
    const pattern = new RegExp(`^${COOP_SOURCE}$`);
    expect(pattern.test("/")).toBe(true);
    expect(pattern.test("/settings")).toBe(true);
    expect(pattern.test("/APP-42")).toBe(true);
    expect(pattern.test("/connect")).toBe(false);
    expect(pattern.test("/api/auth/oauth2/authorize")).toBe(false);
  });
});
