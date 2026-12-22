/**
 * How much a kind (a `profiles` row) matters to ONE space: THE one rule a list
 * of kinds read through a space is labelled and ordered by.
 *
 *   own    the space brought it or works it: homed there, granted to it
 *          (`space_access`), given extra fields by it (a property overlay),
 *          named in its `intent.produces`, or the subject or an output of a
 *          playbook homed in or shared with it.
 *   used   not its own, but it holds records of it, or one of its views is
 *          scoped to it.
 *   other  neither, or brought by an extension switched off here, which wins
 *          over both. Still listed, readable and writable there: every pod-wide
 *          kind is usable in every space, and this rule never decides access.
 *
 * A POD-WIDE playbook makes no kind own: it runs in every space, so it says
 * nothing about this one (founder default, 22 Dec 2026).
 *
 * `null` = cannot tell, never "other": the reader's key withholds a fact the
 * answer rests on (`SpaceKindFacts.toldKinds`), or the row is a role, whose
 * use (the records wearing it) is not one of these facts.
 *
 * Pure and dependency-free. The server reads the facts once per space
 * (`@synap/api` `services/profiles/space-relevance.ts`). The twin rule for
 * automations is `reactionUsedIn` (`../automations/space-relevance.ts`).
 */

/** In list order: a space's own kinds first. */
export const KIND_RELEVANCES = ["own", "used", "other"] as const;
export type KindRelevance = (typeof KIND_RELEVANCES)[number];

/** What the rule reads of a kind's row. */
export interface KindDecl {
  id?: string | null;
  slug: string;
  /** Its home space; null = pod-wide. */
  workspaceId?: string | null;
  /** Absent = a kind. */
  profileKind?: string | null;
}

/** What one space says about kinds, read once per space. */
export interface SpaceKindFacts {
  workspaceId: string;
  /** Ids of the kinds granted to the space (`space_access`). */
  grantedKindIds: ReadonlySet<string>;
  /** Ids of the kinds the space adds fields to (a property overlay). */
  overlaidKindIds: ReadonlySet<string>;
  /** Slugs its intent says it produces. */
  producedKinds: ReadonlySet<string>;
  /** Slugs its playbooks work or make; never a pod-wide playbook's. */
  playbookKinds: ReadonlySet<string>;
  /** Kinds it holds records of: an id, or the slug of a record with no kind id. */
  recordKinds: ReadonlySet<string>;
  /** Ids of the kinds its views are scoped to. */
  viewKindIds: ReadonlySet<string>;
  /**
   * Slugs hidden by an extension that is switched off here (`off.hidden.kinds`
   * of the space's packs). Its home, records and views still name them.
   */
  hiddenKinds: ReadonlySet<string>;
  /** The kinds (slugs) every fact above could be read for. */
  toldKinds: "all" | ReadonlySet<string>;
}

export function kindRelevanceIn(
  kind: KindDecl,
  facts: SpaceKindFacts
): KindRelevance | null {
  const id = kind.id ?? "";
  // Before "own": such a kind is homed here and holds records here.
  if (facts.hiddenKinds.has(kind.slug)) return "other";
  if (
    kind.workspaceId === facts.workspaceId ||
    facts.grantedKindIds.has(id) ||
    facts.overlaidKindIds.has(id) ||
    facts.producedKinds.has(kind.slug) ||
    facts.playbookKinds.has(kind.slug)
  )
    return "own";
  if (
    facts.recordKinds.has(id) ||
    facts.recordKinds.has(kind.slug) ||
    facts.viewKindIds.has(id)
  )
    return "used";
  if (kind.profileKind === "role") return null;
  if (facts.toldKinds !== "all" && !facts.toldKinds.has(kind.slug)) return null;
  return "other";
}
