/**
 * The PUBLIC PART of a renderer bundle (founder, 14 Dec 2026: "a public part
 * of the same bundle, no plan needed, Apache-2.0"; design 543b45b7, pod
 * health W3 lane D).
 *
 * The bundle build (app-bases `build-renderer-bundle.mjs`) emits, from ONE
 * manifest, the FULL bundle and its public part: the cells marked public
 * (today `health-section`) on a kit cut down to what they import, licensed
 * Apache-2.0. In Synap's catalog the public part is its own official row
 * (`synap-renderers-public`), so its versions and its signed digest are its
 * own; its body names the pack it belongs to (`part: "public"`,
 * `partOf: "synap-renderers"`, both covered by that digest). On a pod it
 * installs AS that pack: same slug, same cell keys
 * (`cell:synap-renderers:health-section`), so every placement and the one
 * renderer resolution work unchanged whichever part runs.
 *
 * A pod covered by a plan runs the full bundle (a superset). A pod with no
 * plan, or no control plane, runs the public part. A pod whose plan ended
 * keeps its full bundle: it is never moved down to the public part, whose
 * smaller kit would break the cells it drops (they stay installed).
 *
 * Pure: no database, no network.
 */

/** The `part` a public part's definition declares. */
export const RENDERER_BUNDLE_PUBLIC_PART = "public" as const;

/**
 * Each pack that has a public part → the catalog slug of that part. One
 * pair: Synap's own renderers (`SYNAP_RENDERERS_SLUG`, pinned equal by
 * `official-renderer-bundle.public-part.test.ts`).
 */
export const RENDERER_BUNDLE_PUBLIC_PARTS: Readonly<Record<string, string>> =
  Object.freeze({ "synap-renderers": "synap-renderers-public" });

/** The catalog slug of `pack`'s public part, or null when it has none. */
export function publicPartSlugOf(pack: string): string | null {
  return Object.prototype.hasOwnProperty.call(
    RENDERER_BUNDLE_PUBLIC_PARTS,
    pack
  )
    ? RENDERER_BUNDLE_PUBLIC_PARTS[pack]!
    : null;
}

/**
 * The part a definition is: `public` when it declares `part: "public"`,
 * else null (a full bundle). What the install writes on `renderer_bundles.part`.
 */
export function rendererBundlePart(
  definition: unknown
): typeof RENDERER_BUNDLE_PUBLIC_PART | null {
  return definition &&
    typeof definition === "object" &&
    (definition as { part?: unknown }).part === RENDERER_BUNDLE_PUBLIC_PART
    ? RENDERER_BUNDLE_PUBLIC_PART
    : null;
}

/**
 * Why a definition served as `pack`'s public part may NOT install as that
 * pack, or null when it may: it must declare `part: "public"` and
 * `partOf: <pack>`, and `pack` must have a public part. Both fields are
 * covered by the signed digest, so this reads what Synap signed.
 */
export function publicPartRefusal(
  pack: string,
  definition: Record<string, unknown>
): string | null {
  if (publicPartSlugOf(pack) === null) return `"${pack}" has no public part.`;
  if (rendererBundlePart(definition) !== RENDERER_BUNDLE_PUBLIC_PART)
    return `The definition served as the public part of "${pack}" does not say it is a public part.`;
  if (definition.partOf !== pack)
    return `The public part served for "${pack}" says it belongs to "${String(definition.partOf)}".`;
  return null;
}
