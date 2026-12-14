import { describe, expect, it } from "vitest";
import {
  CLAUDE_REDIRECT_URI,
  isAllowedRedirectUri,
  redirectHost,
  redirectMatches,
} from "@/server/auth/agents/redirects";

describe("agent redirect URIs", () => {
  it("allows only Claude's callback and loopback addresses", () => {
    expect(isAllowedRedirectUri(CLAUDE_REDIRECT_URI)).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:33418/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:8080/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost/callback")).toBe(true);

    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback/extra",
      "https://claude.ai.evil.example/api/mcp/auth_callback",
      "https://localhost/callback",
      "http://localhost.evil.example/callback",
      "http://localhost:99999x/callback",
      "http://localhost:3000",
      "http://localhost:3000/cb#fragment",
      "http://user@localhost:3000/cb",
      "http://192.168.1.5:3000/callback",
      "myapp://callback",
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(false);
    }
  });

  it("allows exact extra URIs from MCP_EXTRA_REDIRECT_URIS", () => {
    const extra = ["https://agents.example.com/oauth/callback"];
    expect(isAllowedRedirectUri(extra[0] ?? "", extra)).toBe(true);
    expect(
      isAllowedRedirectUri("https://agents.example.com/oauth/other", extra),
    ).toBe(false);
  });

  it("matches a loopback redirect on any port (RFC 8252)", () => {
    expect(
      redirectMatches(
        "http://localhost:33418/callback",
        "http://localhost:51234/callback",
      ),
    ).toBe(true);
    expect(
      redirectMatches(
        "http://localhost:33418/callback",
        "http://127.0.0.1:33418/callback",
      ),
    ).toBe(false);
    expect(
      redirectMatches(
        "http://localhost:33418/callback",
        "http://localhost:33418/other",
      ),
    ).toBe(false);
    expect(redirectMatches(CLAUDE_REDIRECT_URI, CLAUDE_REDIRECT_URI)).toBe(
      true,
    );
  });

  it("names the host the owner is returned to", () => {
    expect(redirectHost(CLAUDE_REDIRECT_URI)).toBe("claude.ai");
    expect(redirectHost("http://localhost:33418/callback")).toBe(
      "localhost:33418",
    );
  });
});
