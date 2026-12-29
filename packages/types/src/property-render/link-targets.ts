/**
 * The kinds a link field (`valueType: entity_id`) points to: the ONE reader.
 *
 * A link field may point at several kinds (an invoice's "Billed to" offers a
 * company or a private person). `property_defs.target_profile_ids` holds the
 * whole list; `target_profile_id` stays the first (or only) one, for readers
 * that predate the list. Every reader of a field's targets goes through
 * {@link targetsOf}; the picker's slugs go through {@link linkedSlugsOf}.
 */

/** The two columns of a def that name its targets. */
export interface LinkTargetColumns {
  targetProfileId?: string | null;
  targetProfileIds?: readonly string[] | null;
}

/**
 * The profile ids the field points to, first one first: `target_profile_ids`
 * when it lists any, else `[target_profile_id]`, else none. Repeats and blanks
 * are left out.
 */
export function targetsOf(def: LinkTargetColumns): string[] {
  const list =
    def.targetProfileIds && def.targetProfileIds.length > 0
      ? def.targetProfileIds
      : def.targetProfileId
        ? [def.targetProfileId]
        : [];
  return [...new Set(list.filter((id) => typeof id === "string" && id))];
}

/**
 * The kinds (slugs) a resolved field's picker offers, from its `uiHints`:
 * `linkedProfileSlugs` when it lists any, else `[linkedProfileSlug]`, else none.
 */
export function linkedSlugsOf(
  uiHints: Record<string, unknown> | null | undefined
): string[] {
  const many = uiHints?.linkedProfileSlugs;
  if (Array.isArray(many)) {
    const slugs = many.filter(
      (s): s is string => typeof s === "string" && s.length > 0
    );
    if (slugs.length > 0) return [...new Set(slugs)];
  }
  const one = uiHints?.linkedProfileSlug;
  return typeof one === "string" && one ? [one] : [];
}
