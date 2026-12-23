/** The syntax themes of code blocks, one for each colour scheme. */
export const CODE_THEMES = {
  light: "github-light",
  dark: "github-dark",
} as const;

/**
 * Colours of those themes with less than 4.5:1 contrast on the theme's own
 * background (WCAG AA), and what to show instead. Keys are lowercase.
 */
export const CODE_COLOR_REPLACEMENTS: Record<string, Record<string, string>> = {
  // Parameters and other variables.
  [CODE_THEMES.light]: { "#e36209": "#c24e00" },
  // Comments.
  [CODE_THEMES.dark]: { "#6a737d": "#8b949e" },
};
