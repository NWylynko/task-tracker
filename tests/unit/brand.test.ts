import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/manifest.webmanifest/route";
import { APP_ICONS, markSvg } from "@/lib/brand";

const root = path.resolve(import.meta.dirname, "../..");

describe("icon files", () => {
  it("are made from the current mark (run `pnpm icons` if not)", () => {
    expect(readFileSync(path.join(root, "src/app/icon.svg"), "utf8")).toBe(
      markSvg(),
    );
  });

  it("have the sizes they are declared with", async () => {
    const files = [
      { file: "src/app/apple-icon.png", size: 180 },
      ...APP_ICONS.map(({ src, size }) => ({ file: `public${src}`, size })),
    ];
    for (const { file, size } of files) {
      const { width, height, format } = await sharp(
        path.join(root, file),
      ).metadata();
      expect({ file, width, height, format }).toEqual({
        file,
        width: size,
        height: size,
        format: "png",
      });
    }
  });

  it("are listed in the manifest", async () => {
    const response = GET();
    expect(response.headers.get("content-type")).toBe(
      "application/manifest+json",
    );
    expect(await response.json()).toMatchObject({
      name: "Task Tracker",
      short_name: "Tracker",
      icons: APP_ICONS.map(({ src, purpose }) => ({ src, purpose })),
    });
  });
});
