/**
 * The look this console hands a page's frame, for the pod's own renderer: the
 * picture of an HTML page (`page-preview` job, @synap/jobs) must look like the
 * page does here. In the browser a frame gets the console's computed tokens
 * (`frameTokensCss`); the renderer has no console page to compute them on, so
 * this writes the same layers as CSS, per mode, from the same sources:
 *
 *   1. the token mirror (`app/synap-tokens.css`),
 *   2. the console theme (`themeStylesheet`: the host's file, else the pod's),
 *
 * composed by the one composer (`frameTokensWithBrand`). The console ships no
 * font file (its faces are the system stacks the tokens name), so `fonts`
 * carries no face.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  frameTokensWithBrand,
  themeFrameCss,
} from "@synap-core/types/cell-bridge";
import { themeFrameDeclarations } from "./theme-frame";
import { themeStylesheet } from "./theme-source";

type Mode = "light" | "dark";

export interface FrameLook {
  dark: string;
  light: string;
  fonts: string;
}

/**
 * Every `--synap-*` the token file declares for a root in `mode`, in file
 * order (a later rule wins, as in the cascade), on one `:root`. The `var()`
 * references stay: they resolve against the theme written after them.
 */
export function modeTokensCss(tokenFile: string, mode: Mode): string {
  const tokens = new Map<string, string>();
  const clean = tokenFile.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const applies = selectors
      .split(",")
      .map((s) => s.trim())
      .some((s) => s === ":root" || s === `[data-theme="${mode}"]`);
    if (!applies) continue;
    for (const [, name, value] of body.matchAll(
      /(--synap-[a-z0-9-]+)\s*:\s*([^;]+);/g
    )) {
      tokens.set(name, value.replace(/\s+/g, " ").trim());
    }
  }
  return `:root{${[...tokens].map(([n, v]) => `${n}:${v}`).join(";")}}`;
}

/**
 * The faces a frame is handed: none, the tokens name system stacks. Never
 * empty: the `page-preview` job (@synap/jobs) refuses a look without `fonts`.
 */
export const CONSOLE_FONTS_CSS =
  "/* no face: the tokens name the reader's system fonts */";

/** Everything a page's frame wears here, but a project's brand. */
export async function frameLook(): Promise<FrameLook> {
  const tokenFile = readFileSync(
    join(process.cwd(), "app/synap-tokens.css"),
    "utf8"
  );
  const theme = themeFrameDeclarations((await themeStylesheet()) ?? "");
  const css = (mode: Mode) =>
    frameTokensWithBrand(
      modeTokensCss(tokenFile, mode),
      null,
      themeFrameCss(theme, mode)
    );
  return { dark: css("dark"), light: css("light"), fonts: CONSOLE_FONTS_CSS };
}
