import type { NextConfig } from "next";
import {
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
