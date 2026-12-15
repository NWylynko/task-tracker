import type { NextConfig } from "next";
import {
  ATTACHMENT_HEADERS,
  ATTACHMENT_SOURCE,
  COOP_HEADER,
  COOP_SOURCE,
  securityHeaders,
} from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  // Which commit is running (src/lib/build-info.ts). The image build passes
  // GIT_SHA; without it the version reads `dev`.
  env: {
    APP_GIT_SHA: process.env.GIT_SHA ?? "",
    APP_BUILT_AT: new Date().toISOString(),
  },
  // SKILL.md is read at runtime by the MCP server and /skill.md.
  outputFileTracingIncludes: {
    "/mcp": ["./skill/**"],
    "/skill.md": ["./skill/**"],
  },
  headers() {
    const dev = process.env.NODE_ENV === "development";
    return Promise.resolve([
      { source: "/:path*", headers: securityHeaders(dev) },
      { source: COOP_SOURCE, headers: [COOP_HEADER] },
      // Must stay after the app-wide headers: the later entry wins.
      { source: ATTACHMENT_SOURCE, headers: ATTACHMENT_HEADERS },
    ]);
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
