/**
 * The mark: the pipeline's stages, ending in a check. Drawn on a 32 by 32
 * grid, in one colour on a background. The sidebar draws it from here
 * (BrandMark), and `pnpm icons` makes the icon files from it.
 */
export const MARK = {
  size: 32,
  /** The corner radius of the background. */
  radius: 7,
  /** Two stages, joined by a line. */
  dots: [
    { cx: 6, cy: 17, r: 3 },
    { cx: 13.5, cy: 17, r: 3 },
  ],
  line: { d: "M6 17h7.5", width: 2 },
  check: { d: "M13.5 17l5 5.5L27 10", width: 3.6 },
} as const;

/** The accent (light --primary) and what's drawn on it, for the icon files. */
export const ICON_COLORS = {
  background: "#005c60",
  foreground: "#ffffff",
} as const;

export const MANIFEST_PATH = "/manifest.webmanifest";

/** The web app manifest's icons, in public/. */
export const APP_ICONS = [
  { src: "/icons/icon-192.png", size: 192, purpose: "any" },
  { src: "/icons/icon-512.png", size: 512, purpose: "any" },
  { src: "/icons/maskable-192.png", size: 192, purpose: "maskable" },
  { src: "/icons/maskable-512.png", size: 512, purpose: "maskable" },
] as const;

/**
 * The mark as an SVG file. `fullBleed` fills the square, for systems that cut
 * their own shape; `scale` shrinks the drawing towards the middle.
 */
export function markSvg({ fullBleed = false, scale = 1 } = {}): string {
  const { size, radius, dots, line, check } = MARK;
  const { background, foreground } = ICON_COLORS;
  const inset = (size * (1 - scale)) / 2;
  const transform =
    scale === 1
      ? ""
      : ` transform="translate(${String(inset)} ${String(inset)}) scale(${String(scale)})"`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(size)} ${String(size)}">`,
    `  <rect width="${String(size)}" height="${String(size)}"${fullBleed ? "" : ` rx="${String(radius)}"`} fill="${background}"/>`,
    `  <g fill="none" stroke="${foreground}" stroke-linecap="round" stroke-linejoin="round"${transform}>`,
    `    <path d="${line.d}" stroke-width="${String(line.width)}"/>`,
    ...dots.map(
      ({ cx, cy, r }) =>
        `    <circle cx="${String(cx)}" cy="${String(cy)}" r="${String(r)}" fill="${foreground}" stroke="none"/>`,
    ),
    `    <path d="${check.d}" stroke-width="${String(check.width)}"/>`,
    "  </g>",
    "</svg>",
    "",
  ].join("\n");
}
