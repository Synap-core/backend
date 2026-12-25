/**
 * A space whose template is all there but for what waits on its person: a key,
 * an account. Not an update: accepting one again cannot supply a key. Once it
 * is set up, the same apply finishes it.
 */
import type { TemplateState } from "@synap/database";

export interface WaitsForSetup {
  /** The version the space has, but for those parts. */
  version: string;
  /** What waits, one line each, as the apply recorded it. */
  lines: string[];
}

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
  if (state.slug === slug)
    return state.state === "partial" &&
      state.pendingVersion &&
      state.needsSetup?.length &&
      !state.failures?.length &&
      !state.proposals?.length
      ? {
          version: state.pendingVersion,
          // Recorded as `<layer>:<name>: <why>`: the layer is the pod's word.
          lines: state.needsSetup.map((l) => l.replace(/^[a-zA-Z]+:/, "")),
        }
      : null;
  const kept = state.packs?.find((p) => p.slug === slug)?.notAdded;
  return kept?.setupFor
    ? {
        version: kept.setupFor,
        lines: kept.items
          .filter((i) => i.setup)
          .map((i) => (i.name ? `${i.name}: ${i.why}` : i.why)),
      }
    : null;
}
