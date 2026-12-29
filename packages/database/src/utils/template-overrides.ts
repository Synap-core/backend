/**
 * What an overlay overrides on the space it layers onto, read in ONE place.
 *
 * A layer adds; it OVERRIDES only the space's name, a kind's displayName or
 * the Home, and only through an `overrides:` entry naming the key (catalog
 * README "Layers: base, overlays, packs", where `validateTemplate` checks the
 * entries). Per key, what wins: the person's own edit, then the most specific
 * layer, then the base. Never a slug, a field's type or a removal.
 *
 * The overlay's keys are recorded on its pack entry (`TemplatePackEntry.
 * overrides`), so the base's own updates know which names are no longer theirs.
 * Pure.
 */
import type { TemplatePackEntry } from "@synap-core/types/workspaces/settings";

export const SPACE_NAME_OVERRIDE = "workspace.name";
export const HOME_OVERRIDE = "home";
export const kindNameOverride = (slug: string): string =>
  `profiles.${slug}.displayName`;

/** The keys a layer may override, the same pattern as the catalog's. */
const OVERRIDABLE = /^(?:workspace\.name|home|profiles\.[^.\s]+\.displayName)$/;
/** A definition never names more: one per kind is already far past any template. */
const OVERRIDES_MAX = 200;

/**
 * The keys a definition's `overrides` names that a layer may override, once
 * each. Anything else (another key, a malformed entry) overrides nothing.
 */
export function overriddenKeys(overrides: unknown): string[] {
  if (!Array.isArray(overrides)) return [];
  const keys = new Set<string>();
  for (const entry of overrides.slice(0, OVERRIDES_MAX)) {
    const key = (entry as { key?: unknown } | null)?.key;
    if (typeof key === "string" && OVERRIDABLE.test(key)) keys.add(key);
  }
  return [...keys].sort();
}

/** The keys the packs recorded on a space override, but `except`'s own. */
export function overriddenByPacks(
  packs: readonly TemplatePackEntry[] | undefined,
  except?: string | null
): Set<string> {
  const keys = new Set<string>();
  for (const pack of packs ?? [])
    if (pack.slug !== except) for (const k of pack.overrides ?? []) keys.add(k);
  return keys;
}
