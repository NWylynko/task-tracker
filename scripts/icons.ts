/**
 * Makes the icon files from the mark in src/lib/brand.ts (`pnpm icons`):
 * the favicon as SVG and ICO, Apple's touch icon and the web app manifest's
 * icons. Run it after changing the mark, and commit the files.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { APP_ICONS, markSvg } from "@/lib/brand";

const root = path.resolve(import.meta.dirname, "..");
const app = (file: string) => path.join(root, "src/app", file);

async function png(svg: string, size: number): Promise<Buffer> {
  // 32 units at 72 dpi are 32 px: render at the final size, not scaled up.
  return sharp(Buffer.from(svg), { density: (72 * size) / 32 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An ICO file holding PNGs, which every current browser reads. */
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2); // an icon, not a cursor
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [index, { size, data }] of images.entries()) {
    const entry = 6 + 16 * index;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  }
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
}

const rounded = markSvg();
// Android may cut a maskable icon to its middle 80%, and iOS rounds corners.
const maskable = markSvg({ fullBleed: true, scale: 0.72 });
const apple = markSvg({ fullBleed: true, scale: 0.86 });

await writeFile(app("icon.svg"), rounded);
await writeFile(
  app("favicon.ico"),
  ico(
    await Promise.all(
      [16, 32, 48].map(async (size) => ({
        size,
        data: await png(rounded, size),
      })),
    ),
  ),
);
await writeFile(app("apple-icon.png"), await png(apple, 180));
await mkdir(path.join(root, "public/icons"), { recursive: true });
for (const { src, size, purpose } of APP_ICONS) {
  await writeFile(
    path.join(root, "public", src),
    await png(purpose === "maskable" ? maskable : rounded, size),
  );
}
