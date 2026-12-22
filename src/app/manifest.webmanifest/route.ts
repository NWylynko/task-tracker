import type { MetadataRoute } from "next";
import { APP_ICONS } from "@/lib/brand";

/**
 * The web app manifest. A route instead of app/manifest.ts, because Next.js
 * links that one without credentials: Cloudflare Access would turn the
 * browser's request away. The root layout links this one with them.
 */
const manifest: MetadataRoute.Manifest = {
  name: "Task Tracker",
  short_name: "Tracker",
  description: "An issue tracker for one person and their coding agents.",
  id: "/",
  start_url: "/",
  display: "standalone",
  // One colour each: a manifest has no dark variant. The page's theme-color
  // tags (root layout) take over for both schemes once it loads.
  background_color: "#ffffff",
  theme_color: "#ffffff",
  icons: APP_ICONS.map(({ src, size, purpose }) => ({
    src,
    sizes: `${String(size)}x${String(size)}`,
    type: "image/png",
    purpose,
  })),
};

export function GET() {
  return Response.json(manifest, {
    headers: { "content-type": "application/manifest+json" },
  });
}
