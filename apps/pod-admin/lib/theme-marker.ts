/**
 * The marker a bundled example theme carries, so the console can tell a pod admin that the
 * theme stored on the pod is older than the example it shipped with.
 *
 * Grammar: the file's FIRST comment is exactly a block comment reading `@theme <id> @version <n>` (id: lower-case
 * letters, digits, dashes; n: a positive integer). It is read from the raw text; the compiler
 * strips comments, so a marker is never needed to compile and never changes the look.
 * A Menteo stored before markers existed (first comment starts "Menteo, as a pod-admin theme
 * file") counts as `menteo` version 1. Pure and client-safe: no fs.
 */

export type ThemeMarker = { id: string; version: number };
export type ExampleVersion = { id: string; name: string; version: number };

const MARKER =
  /^\s*\/\*\s*@theme\s+([a-z0-9-]+)\s+@version\s+([1-9]\d{0,5})\s*\*\//;
const LEGACY_MENTEO = /^\s*\/\*\s*Menteo, as a pod-admin theme file/;

export function themeMarkerOf(
  css: string | null | undefined
): ThemeMarker | null {
  if (!css) return null;
  const m = MARKER.exec(css);
  if (m) return { id: m[1]!, version: Number(m[2]) };
  return LEGACY_MENTEO.test(css) ? { id: "menteo", version: 1 } : null;
}

/** The bundled example that is newer than the theme text, or null (no marker, unknown id, up to date). */
export function newerExample<E extends ExampleVersion>(
  css: string | null | undefined,
  examples: readonly E[]
): E | null {
  const marker = themeMarkerOf(css);
  if (!marker) return null;
  const example = examples.find((e) => e.id === marker.id);
  return example && example.version > marker.version ? example : null;
}
