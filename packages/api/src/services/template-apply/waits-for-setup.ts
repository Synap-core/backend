/**
 * A space whose template is all there but for what waits on its person: a key,
 * an account. Not an update: accepting one again cannot supply a key. Once it
 * is set up, the same apply finishes it.
 */
import type { TemplateState } from "@synap/database";
import { humanizeToken } from "@synap-core/types/vocabulary";

import {
  describeLayerItem,
  type AppliedItem,
} from "../capabilities/install-layers.js";
import { setupNeedOf } from "../proposals/setup-required-error.js";

export interface WaitsForSetup {
  /** The version the space has, but for those parts. */
  version: string;
  /** What waits, one line each, as the apply recorded it. */
  lines: string[];
  /** The same in the person's words, each once: "Apify API token". */
  needs: string[];
  /** The add-on each belongs to, by its catalog key: where it is set up. */
  accounts: Array<{ key: string; need: string }>;
}

/** A line that names no key or account is said by the name of what waits. */
const setupNeedsIn = (lines: string[]): string[] => [
  ...new Set(
    lines.map((l) => setupNeedOf(l) ?? l.replace(/^Waits on |: .*$/g, ""))
  ),
];

/**
 * The add-on a line is about: its own line (`apify: Needs setup: …`), or that
 * of a part that runs its actions (`<name>: Waits on apify: …`). A line that
 * names none has no page to send the person to.
 */
const accountsIn = (lines: string[]): WaitsForSetup["accounts"] => {
  const byKey = new Map<string, string>();
  for (const line of lines) {
    const key =
      /Waits on ([a-z0-9][a-z0-9-]*):/.exec(line)?.[1] ??
      /^([a-z0-9][a-z0-9-]*): Needs setup:/.exec(line)?.[1];
    if (key && !byKey.has(key))
      byKey.set(key, setupNeedOf(line) ?? humanizeToken(key));
  }
  return [...byKey].map(([key, need]) => ({ key, need }));
};

/** Recorded as `<layer>:<name>: <why>`: the layer is the pod's word. */
const withoutLayer = (line: string) => line.replace(/^[a-zA-Z]+:/, "");

/**
 * The same of what one apply just did: what it waits for, when setup is all
 * that kept a part of it out, but for what waits on an approval
 * (`approvalLeftBy`). Empty when nothing did, or a part failed.
 */
export function setupLeftBy(
  post: Record<string, unknown> | null | undefined
): string[] {
  const lines: string[] = [];
  for (const [layer, value] of Object.entries(post ?? {}))
    for (const item of (Array.isArray(value)
      ? value
      : [value]) as Array<AppliedItem | null>) {
      if (item?.status !== "error") continue;
      if (item.needsSetup !== true) return [];
      lines.push(withoutLayer(describeLayerItem(layer, item)));
    }
  return setupNeedsIn(lines);
}

/** Does a part of it wait on somebody's approval? */
export const approvalLeftBy = (
  post: Record<string, unknown> | null | undefined
): boolean =>
  Object.values(post ?? {})
    .flat()
    .some((item) => (item as AppliedItem | null)?.status === "proposed");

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
    const lines = state.needsSetup.map(withoutLayer);
    return {
      version: state.pendingVersion,
      lines,
      needs: setupNeedsIn(lines),
      accounts: accountsIn(lines),
    };
  }
  const kept = state.packs?.find((p) => p.slug === slug)?.notAdded;
  if (!kept?.setupFor) return null;
  const lines = kept.items
    .filter((i) => i.setup)
    .map((i) => (i.name ? `${i.name}: ${i.why}` : i.why));
  return {
    version: kept.setupFor,
    lines,
    needs: setupNeedsIn(lines),
    accounts: accountsIn(lines),
  };
}
