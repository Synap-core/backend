/**
 * A space whose template is all there but for what waits on its person: a key,
 * an account. Not an update: accepting one again cannot supply a key. Once it
 * is set up, the same apply finishes it.
 */
import type { TemplateState } from "@synap/database";

import { setupNeedOf } from "../proposals/setup-required-error.js";

export interface WaitsForSetup {
  /** The version the space has, but for those parts. */
  version: string;
  /** What waits, one line each, as the apply recorded it. */
  lines: string[];
  /** The same in the person's words, each once: "Apify API token". */
  needs: string[];
}

/** A line that names no key or account is said by the name of what waits. */
const needsOf = (lines: string[]): string[] => [
  ...new Set(
    lines.map((l) => setupNeedOf(l) ?? l.replace(/^Waits on |: .*$/g, ""))
  ),
];

/**
 * Is setup ALL that `slug` still needs on this space? Null for anything else:
 * a part that failed, one that waits on an approval or a choice, an apply that
 * stopped, or nothing open. For the space's own template and an extension.
 */
export function waitsForSetup(
  state: TemplateState | null | undefined,
  slug: string
): WaitsForSetup | null {
  if (!state) return null;
  if (state.slug === slug) {
    if (
      state.state !== "partial" ||
      !state.pendingVersion ||
      !state.needsSetup?.length ||
      state.failures?.length ||
      state.proposals?.length
    )
      return null;
    // Recorded as `<layer>:<name>: <why>`: the layer is the pod's word.
    const lines = state.needsSetup.map((l) => l.replace(/^[a-zA-Z]+:/, ""));
    return { version: state.pendingVersion, lines, needs: needsOf(lines) };
  }
  const kept = state.packs?.find((p) => p.slug === slug)?.notAdded;
  if (!kept?.setupFor) return null;
  const lines = kept.items
    .filter((i) => i.setup)
    .map((i) => (i.name ? `${i.name}: ${i.why}` : i.why));
  return { version: kept.setupFor, lines, needs: needsOf(lines) };
}
