/**
 * WHICH KIND MAY LINK TO WHICH, by which relation type (founder decision D2,
 * pod session 171ed5f8): each listed kind's declared `profile_relations`, both
 * directions, as `GET /discover` gives them per kind, so an app draws a pod's
 * graph from its schema instead of hard-coding relation slugs.
 *
 * One batched read per call, never one per kind: the links of every listed
 * profile (`listForProfiles`), the relation defs they name, the property that
 * backs a link, and the other ends' profiles through THE profile read floor
 * (`getAccessibleProfiles`, `kindVisibleWhere`).
 *
 * A link is given only when BOTH its parts are visible to the reader:
 *  - its relation def resolves at this lens (the base layer, or the lens's own
 *    space): another space's overlay def is not this lens's vocabulary;
 *  - its other end is a kind the reader sees at this lens AND, for a key
 *    bounded by a grant, one it reads (`otherEndReadable`): a kind the grant
 *    does not read is never named through a link.
 */
import {
  getDb,
  inArray,
  ProfileRelationRepository,
  ProfileRepository,
} from "@synap/database";
import { propertyDefs, relationDefs } from "@synap/database/schema";

export interface DiscoverKindLink {
  /** The relation def's slug (what `create relation --type` takes). */
  relationType: string;
  /** `outgoing` = this kind is the source; `incoming` = the target. */
  direction: "outgoing" | "incoming";
  /** The kind at the other end (its slug). */
  kind: string;
  /** The property on the source kind whose value creates the link, if any. */
  property?: string;
  /** `metadata.cardinality` as declared (e.g. `many-to-one`), if any. */
  cardinality?: string;
}

export async function loadKindLinks(params: {
  userId: string;
  workspaceId: string | null;
  /** The listed profile rows (ids). */
  profileIds: readonly string[];
  /** For a key bounded by a grant: may it read the other end's kind? */
  otherEndReadable?: (p: {
    slug: string;
    profileKind: string;
    scope: string | null;
  }) => boolean;
}): Promise<Map<string, DiscoverKindLink[]>> {
  const out = new Map<string, DiscoverKindLink[]>();
  if (params.profileIds.length === 0) return out;
  const db = await getDb();
  const listed = new Set(params.profileIds);
  const rows = await new ProfileRelationRepository(db).listForProfiles([
    ...params.profileIds,
  ]);
  if (rows.length === 0) return out;

  const defIds = [...new Set(rows.map((r) => r.relationDefId))];
  const propIds = [
    ...new Set(
      rows.map((r) => r.propertyDefId).filter((id): id is string => !!id)
    ),
  ];
  const endIds = [
    ...new Set(rows.flatMap((r) => [r.sourceProfileId, r.targetProfileId])),
  ];
  const [defs, props, ends] = await Promise.all([
    db
      .select({
        id: relationDefs.id,
        slug: relationDefs.slug,
        workspaceId: relationDefs.workspaceId,
      })
      .from(relationDefs)
      .where(inArray(relationDefs.id, defIds)),
    propIds.length > 0
      ? db
          .select({ id: propertyDefs.id, slug: propertyDefs.slug })
          .from(propertyDefs)
          .where(inArray(propertyDefs.id, propIds))
      : Promise.resolve([] as Array<{ id: string; slug: string }>),
    new ProfileRepository(db).getAccessibleProfiles(
      params.userId,
      params.workspaceId ?? "",
      { ids: endIds }
    ),
  ]);
  const defById = new Map(defs.map((d) => [d.id, d]));
  const propById = new Map(props.map((p) => [p.id, p.slug]));
  const endById = new Map(
    ends.map((p) => [
      p.id,
      {
        slug: p.slug,
        profileKind: p.profileKind ?? "kind",
        scope: (p.scope as string | null) ?? null,
      },
    ])
  );

  const push = (profileId: string, link: DiscoverKindLink) => {
    const list = out.get(profileId) ?? [];
    if (
      !list.some(
        (l) =>
          l.relationType === link.relationType &&
          l.direction === link.direction &&
          l.kind === link.kind
      )
    )
      list.push(link);
    out.set(profileId, list);
  };

  for (const r of rows) {
    const def = defById.get(r.relationDefId);
    if (!def) continue;
    if (def.workspaceId !== null && def.workspaceId !== params.workspaceId)
      continue;
    const cardinality = (r.metadata as { cardinality?: unknown } | null)
      ?.cardinality;
    const extra = {
      ...(r.propertyDefId && propById.get(r.propertyDefId)
        ? { property: propById.get(r.propertyDefId)! }
        : {}),
      ...(typeof cardinality === "string" ? { cardinality } : {}),
    };
    for (const [self, other, direction] of [
      [r.sourceProfileId, r.targetProfileId, "outgoing"],
      [r.targetProfileId, r.sourceProfileId, "incoming"],
    ] as const) {
      if (!listed.has(self)) continue;
      const end = endById.get(other);
      if (!end) continue;
      if (params.otherEndReadable && !params.otherEndReadable(end)) continue;
      push(self, {
        relationType: def.slug,
        direction,
        kind: end.slug,
        ...extra,
      });
    }
  }
  return out;
}
