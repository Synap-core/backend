/**
 * How a person gets a key a package needs: the manifest's `obtain` (its
 * numbered steps and the https page they start on), as the pod serves it on a
 * proposal's setup rows and on a capability card's install params. ONE
 * reading of it (`obtainOf`, here) and ONE drawing (`ObtainSteps`,
 * `obtain-steps.tsx`), shared by a proposal's hand-over (`SetupHandOver`)
 * and Add a source's "Connect {service}" step.
 */

export interface Obtain {
  /** The page the steps start on: https only, else null. */
  url: string | null;
  steps: string[];
}

/** The manifest's `obtain`, or null when it says nothing a person can use. */
export function obtainOf(
  raw:
    { url?: string | null; steps?: readonly string[] | null } | null | undefined
): Obtain | null {
  const url = raw?.url?.startsWith("https://") ? raw.url : null;
  const steps = (raw?.steps ?? []).filter((s) => s.trim());
  return url || steps.length > 0 ? { url, steps } : null;
}
