import { bundledThemes } from "shiki";
import { describe, expect, it } from "vitest";
import { CODE_COLOR_REPLACEMENTS, CODE_THEMES } from "@/lib/code-theme";

/** Scopes no bundled grammar gives to visible text, only to line ends. */
const NEVER_SHOWN = new Set([
  "carriage-return",
  "markup.ignored",
  "markup.untracked",
]);

/** WCAG relative luminance of `#rgb` or `#rrggbb`. */
function luminance(color: string) {
  const hex = color.slice(1);
  const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((start) => {
    const value = parseInt(full.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: string, other: string) {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].sort(
    (a, b) => a - b,
  );
  return (light + 0.05) / (dark + 0.05);
}

describe.each(Object.values(CODE_THEMES))("syntax colours of %s", (name) => {
  it("all have at least 4.5:1 contrast", async () => {
    const theme = (await bundledThemes[name]()).default;
    const replacements = CODE_COLOR_REPLACEMENTS[name] ?? {};
    const shown = (color: string) =>
      replacements[color.toLowerCase()] ?? color.toLowerCase();
    const background = shown(theme.colors?.["editor.background"] ?? "");
    const colors = new Set([shown(theme.colors?.["editor.foreground"] ?? "")]);
    for (const { scope, settings } of theme.tokenColors ?? []) {
      const scopes = [scope ?? []].flat();
      if (scopes.length > 0 && scopes.every((name) => NEVER_SHOWN.has(name)))
        continue;
      if (settings.foreground) colors.add(shown(settings.foreground));
    }
    expect(colors.size).toBeGreaterThan(5);
    const tooFaint = [...colors]
      .map((color) => ({ color, ratio: contrast(color, background) }))
      .filter(({ ratio }) => !(ratio >= 4.5));
    expect(tooFaint).toEqual([]);
  });
});
