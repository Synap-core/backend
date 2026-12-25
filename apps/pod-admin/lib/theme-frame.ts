/**
 * The person's console theme, handed to every renderer frame.
 *
 * The theme a pod admin sets (Settings › Appearance, `lib/theme-file.ts`) is
 * compiled once and injected by the root layout as `<style id="pa-theme">`.
 * A frame is its own document and inherits none of it, so every frame host
 * (a module frame, a page frame, the command bar) reads that stylesheet back
 * here and hands its `--synap-*` values in as the frame's theme layer
 * (`themeFrameCss`, composed by `frameTokensWithBrand`: Synap's tokens, then
 * this theme, then a project's brand).
 *
 * Only `--synap-*` values travel: the theme file's own, and those the compiler
 * writes for its look tokens (`PA_FRAME_TOKENS`). Never a `--heroui-*` or a
 * `--pa-*`; the layer keeps the names a frame receives (`FRAME_TOKEN_NAMES`).
 * Apply in Settings re-renders the stylesheet; open frames follow it
 * (`lib/use-theme-frame-css.ts`).
 */

import {
  themeFrameCss,
  type BrandFrameDeclarations,
} from "@synap-core/types/cell-bridge";

/** The `<style>` the root layout writes the compiled theme into. */
export const THEME_STYLE_ID = "pa-theme";

/**
 * The selectors `compileTheme` writes each block under (they outrank the
 * token mirror's `:root`, `.light`, `.dark`), and the block each one is read
 * back as.
 */
export const COMPILED_THEME_SELECTORS = {
  root: ":root:root",
  light: ":root.light",
  dark: ":root.dark",
} as const;

const BLOCK_OF: Record<string, keyof BrandFrameDeclarations> = {
  [COMPILED_THEME_SELECTORS.root]: "vars",
  [COMPILED_THEME_SELECTORS.light]: "light",
  [COMPILED_THEME_SELECTORS.dark]: "dark",
};

/**
 * The `--synap-*` declarations of a COMPILED theme (`compileTheme`'s output),
 * by mode. Anything else it holds is passed over.
 */
export function themeFrameDeclarations(
  compiled: string
): BrandFrameDeclarations {
  const out: BrandFrameDeclarations = { vars: {}, light: {}, dark: {} };
  const clean = compiled.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const block = BLOCK_OF[selector.trim()];
    if (!block) continue;
    for (const decl of body.split(";")) {
      const colon = decl.indexOf(":");
      if (colon < 0) continue;
      const name = decl.slice(0, colon).trim();
      const value = decl.slice(colon + 1).trim();
      if (name.startsWith("--synap-") && value) out[block][name] = value;
    }
  }
  return out;
}

/**
 * The theme layer for a frame built now, from the stylesheet the layout
 * injected; empty when the console wears its own look or on the server.
 * `theme`: the mode of a frame with no mode marker (a page frame); leave it
 * out for a frame whose root carries the marker (`themeFrameCss`).
 */
export function personThemeFrameCss(theme?: "light" | "dark"): string {
  if (typeof document === "undefined") return "";
  const compiled = document.getElementById(THEME_STYLE_ID)?.textContent ?? "";
  if (!compiled.trim()) return "";
  return themeFrameCss(themeFrameDeclarations(compiled), theme);
}
