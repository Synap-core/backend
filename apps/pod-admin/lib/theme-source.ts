/**
 * Where the theme file comes from, and the one compiled stylesheet the root
 * layout injects. V1 source: the file named by `POD_ADMIN_THEME_FILE` (a path on
 * the pod's volume / a mounted config). Unset = the console's own look, which is
 * the common case and costs nothing. A file that does not compile is IGNORED
 * (the default look stays) and its errors are logged once per edit, never thrown:
 * a bad skin must never take the console, and its sign-in, down.
 *
 * Re-read when the file's mtime changes, so an edit shows on the next request
 * with no restart (the root layout is `force-dynamic`).
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { compileTheme } from "./theme-file";

type Cached = { key: string; css: string | null };
let cached: Cached | null = null;

/** The SSOT mirror, traced into the standalone image by next.config.ts. */
const MIRROR = join(process.cwd(), "app/synap-tokens.css");

export function themeStylesheet(
  path = process.env.POD_ADMIN_THEME_FILE?.trim()
): string | null {
  if (!path) return null;
  let key: string;
  try {
    key = `${path}:${statSync(path).mtimeMs}`;
  } catch (error) {
    key = `${path}:missing`;
    if (cached?.key !== key) {
      console.warn(
        `[pod-admin theme] ${path} is not readable (${error instanceof Error ? error.message : error}); using the default look`
      );
      cached = { key, css: null };
    }
    return null;
  }
  if (cached?.key === key) return cached.css;
  let css: string | null = null;
  try {
    const result = compileTheme(
      readFileSync(path, "utf8"),
      readFileSync(MIRROR, "utf8")
    );
    if (result.ok) css = result.css;
    else
      console.warn(
        `[pod-admin theme] ${path} refused, using the default look:\n - ${result.errors.join("\n - ")}`
      );
  } catch (error) {
    console.warn(
      `[pod-admin theme] ${path} could not be compiled (${error instanceof Error ? error.message : error}); using the default look`
    );
  }
  cached = { key, css };
  return css;
}
