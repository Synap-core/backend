/**
 * HIDDEN FIELDS (team roles, step 5): what a role's `cannot_see` asks of the
 * rest of the pod when it changes.
 *
 *  - `assertRealFields`: each `kind.field` names a real field of a real kind
 *    (or role), refused in words otherwise: a typo would hide nothing.
 *  - `queueReindexForHiddenFields`: search text and AI recall are read by
 *    every person, so they leave out a field ANY role hides
 *    (`fieldsHiddenByAnyRole`). When what roles hide changes, every live
 *    record of the kinds it touches is queued again for its vector
 *    (`entity-embedding`) and its search body (`search-index`).
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  entities,
  entityFacets,
  eq,
  inArray,
  isNull,
  ProfileResolutionService,
  profiles,
  splitHiddenField,
} from "@synap/database";
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "hidden-fields-reindex" });

/** Refuse a `kind.field` that is not a real field of a real kind or role. */
export async function assertRealFields(
  specs: readonly string[]
): Promise<void> {
  const byKind = new Map<string, Set<string>>();
  for (const spec of specs) {
    const parts = splitHiddenField(spec);
    if (!parts)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `"${spec}" is not a field: write it as kind.field.`,
      });
    byKind.set(
      parts.kind,
      (byKind.get(parts.kind) ?? new Set()).add(parts.field)
    );
  }
  if (byKind.size === 0) return;
  const rows = await db
    .select({ id: profiles.id, slug: profiles.slug })
    .from(profiles)
    .where(inArray(profiles.slug, [...byKind.keys()]));
  const resolver = new ProfileResolutionService(db);
  for (const [kind, fields] of byKind) {
    const ids = rows.filter((r) => r.slug === kind).map((r) => r.id);
    if (ids.length === 0)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `There is no kind "${kind}" on this pod.`,
      });
    const known = new Set<string>();
    // Every space's fields of the kind: a role is given in any of them.
    for (const id of ids)
      for (const p of await resolver.getEffectiveProperties(id, undefined))
        known.add(p.slug);
    for (const field of fields)
      if (!known.has(field))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The kind "${kind}" has no field "${field}".`,
        });
  }
}

/** The kinds whose hidden fields differ between two `cannot_see` lists. */
export function changedHiddenFields(
  before: readonly string[],
  after: readonly string[]
): string[] {
  const a = new Set(before);
  const b = new Set(after);
  const changed = [
    ...before.filter((s) => !b.has(s)),
    ...after.filter((s) => !a.has(s)),
  ];
  return [
    ...new Set(
      changed.flatMap((s) => {
        const parts = splitHiddenField(s);
        return parts ? [parts.kind] : [];
      })
    ),
  ].sort();
}

/** What a change of hidden fields queued: the kinds, and the records. */
export interface HiddenFieldsReindex {
  kinds: string[];
  records: number;
  /** False when the queue could not be reached: the role is saved, the index is not. */
  queued: boolean;
}

/**
 * Queue every live record of `kinds` (its own kind, or a role it carries) for
 * its vector and its search body again. Never throws: the role is saved, so
 * a queue that cannot be reached is said (`queued: false`), and logged.
 */
export async function queueReindexForHiddenFields(
  kinds: readonly string[]
): Promise<HiddenFieldsReindex> {
  if (kinds.length === 0) return { kinds: [], records: 0, queued: true };
  try {
    const [own, carried] = await Promise.all([
      db
        .select({ id: entities.id, userId: entities.userId })
        .from(entities)
        .where(
          and(inArray(entities.type, [...kinds]), isNull(entities.deletedAt))
        ),
      db
        .select({ id: entities.id, userId: entities.userId })
        .from(entityFacets)
        .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
        .innerJoin(entities, eq(entities.id, entityFacets.entityId))
        .where(
          and(inArray(profiles.slug, [...kinds]), isNull(entities.deletedAt))
        ),
    ]);
    const records = new Map(
      [...own, ...carried].map((r) => [r.id, r.userId] as const)
    );
    const boss = getBoss();
    for (const [entityId, userId] of records) {
      await boss.send(
        "entity-embedding",
        { entityId, userId, action: "update" },
        { singletonKey: `entity-embedding:${entityId}`, singletonSeconds: 30 }
      );
      await boss.send("search-index", {
        collection: "entities",
        operation: "upsert",
        documentId: entityId,
        timestamp: Date.now(),
      });
    }
    return { kinds: [...kinds], records: records.size, queued: true };
  } catch (err) {
    logger.error(
      { err, kinds },
      "[hidden-fields] search and recall were NOT queued again after a role's hidden fields changed"
    );
    return { kinds: [...kinds], records: 0, queued: false };
  }
}
