/**
 * Where the console's theme comes from, and the ONE compiled stylesheet the
 * root layout injects. Two sources, in this order:
 *
 *   1. `POD_ADMIN_THEME_FILE` — a path on the host (an operator's deploy-level
 *      choice; re-read when its mtime changes).
 *   2. The pod — the file a pod admin uploaded in Settings › Appearance
 *      (`consoleTheme.get`, public: the sign-in page is themed too).
 *
 * Neither is trusted: `compileTheme` parses, validates and re-serialises, and a
 * file that does not compile is IGNORED (the next source, then the console's own
 * look) with its errors logged once — a bad skin must never take the console, and
 * its sign-in, down. The pod read is cached for a few seconds, bounded in time,
 * and keeps the last good answer when the pod is slow or does not know the
 * procedure yet (an older pod), so a page never waits on it.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { callPodQuery } from "./pod-trpc";
import { compileTheme } from "./theme-file";
import { themeMarkerOf } from "./theme-marker";

/** The SSOT mirror, traced into the standalone image by next.config.ts. */
const MIRROR = () =>
  readFileSync(join(process.cwd(), "app/synap-tokens.css"), "utf8");

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// ── 1. the host file ─────────────────────────────────────────────────────────

type FileCache = { key: string; css: string | null };
let fileCache: FileCache | null = null;

export function fileThemeStylesheet(
  path = process.env.POD_ADMIN_THEME_FILE?.trim()
): string | null {
  if (!path) return null;
  let key: string;
  try {
    key = `${path}:${statSync(path).mtimeMs}`;
  } catch (error) {
    key = `${path}:missing`;
    if (fileCache?.key !== key) {
      console.warn(
        `[pod-admin theme] ${path} is not readable (${errorText(error)}); ignoring it`
      );
      fileCache = { key, css: null };
    }
    return null;
  }
  if (fileCache?.key === key) return fileCache.css;
  let css: string | null = null;
  try {
    const result = compileTheme(readFileSync(path, "utf8"), MIRROR());
    if (result.ok) css = result.css;
    else
      console.warn(
        `[pod-admin theme] ${path} refused, ignoring it:\n - ${result.errors.join("\n - ")}`
      );
  } catch (error) {
    console.warn(
      `[pod-admin theme] ${path} could not be compiled (${errorText(error)}); ignoring it`
    );
  }
  fileCache = { key, css };
  return css;
}

// ── 2. the pod ───────────────────────────────────────────────────────────────

/** How long a pod answer is reused, and the longest a page waits for one. */
export const POD_THEME_TTL_MS = 15_000;
export const POD_THEME_TIMEOUT_MS = 1_500;

type PodTheme = { css: string | null; updatedAt: string | null };
type PodCache = { at: number; css: string | null; stamp: string };
let podCache: PodCache | null = null;
let podInFlight: Promise<void> | null = null;

function compileStored(theme: PodTheme): string | null {
  if (!theme.css) return null;
  try {
    const result = compileTheme(theme.css, MIRROR());
    if (result.ok) return result.css;
    console.warn(
      `[pod-admin theme] the pod's theme (${theme.updatedAt}) refused, using the default look:\n - ${result.errors.join("\n - ")}`
    );
  } catch (error) {
    console.warn(
      `[pod-admin theme] the pod's theme could not be compiled (${errorText(error)})`
    );
  }
  return null;
}

async function refreshFromPod(): Promise<void> {
  const res = await callPodQuery<PodTheme>(
    "consoleTheme.get",
    undefined,
    new Headers()
  );
  const now = Date.now();
  if (!res.ok) {
    // An older pod has no such procedure, or the pod is busy: keep what we had
    // (or nothing), and do not ask again for a few seconds.
    podCache = {
      at: now,
      css: podCache?.css ?? null,
      stamp: podCache?.stamp ?? "",
    };
    return;
  }
  const stamp = `${res.data.updatedAt ?? ""}:${res.data.css?.length ?? 0}`;
  const css =
    podCache && podCache.stamp === stamp
      ? podCache.css
      : compileStored(res.data);
  podCache = { at: now, css, stamp };
}

export async function podThemeStylesheet(): Promise<string | null> {
  const fresh = podCache && Date.now() - podCache.at < POD_THEME_TTL_MS;
  if (!fresh) {
    podInFlight ??= refreshFromPod()
      .catch(() => {
        podCache = {
          at: Date.now(),
          css: podCache?.css ?? null,
          stamp: podCache?.stamp ?? "",
        };
      })
      .finally(() => {
        podInFlight = null;
      });
    // A first read waits (bounded); a refresh of a known answer never does.
    if (!podCache) {
      await Promise.race([
        podInFlight,
        new Promise((resolve) => setTimeout(resolve, POD_THEME_TIMEOUT_MS)),
      ]);
    }
  }
  return podCache?.css ?? null;
}

/** What the layout injects: the host file wins, then the pod's, else null. */
export async function themeStylesheet(): Promise<string | null> {
  return fileThemeStylesheet() ?? (await podThemeStylesheet());
}

/** Validate a theme file's text exactly as every page read will (Settings › Appearance › Check). */
export function checkThemeText(css: string): ReturnType<typeof compileTheme> {
  return compileTheme(css, MIRROR());
}

/** The example themes that ship with the console (`themes/*.theme.css`): id, name, version (from its marker), text. */
export function bundledThemes(): {
  id: string;
  name: string;
  version: number;
  css: string;
}[] {
  const dir = join(process.cwd(), "themes");
  let files: string[] = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".theme.css"))
      .sort();
  } catch {
    return [];
  }
  return files.map((file) => {
    const id = file.replace(/\.theme\.css$/, "");
    const css = readFileSync(join(dir, file), "utf8");
    return {
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      version: themeMarkerOf(css)?.version ?? 1,
      css,
    };
  });
}

/** Forget what was read: after the settings page saves, the next page is fresh. */
export function forgetPodTheme(): void {
  podCache = null;
}

/** Test hook: a clean slate. */
export function resetThemeSourceForTests(): void {
  fileCache = null;
  podCache = null;
  podInFlight = null;
}
