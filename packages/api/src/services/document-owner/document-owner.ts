/**
 * THE OWNER OF A DOCUMENT — which entity a document belongs to.
 *
 * A document has no `entityId` (removed): an entity points at its body with
 * `entities.document_id`. The join can return several live entities (the
 * column is indexed, not unique), so there is ONE rule, shared by the read
 * (`documents.get` → `owner`) and by the share and publish doors (a document
 * is shared or published as its owning entity), so the header never names an
 * owner the Share menu would not act on:
 *
 *   the owner is the OLDEST live entity whose body this document is
 *   (`created_at` ascending, then `id` ascending to break a tie);
 *   a trashed entity is never the owner.
 *
 * The oldest is the entity the body was written for; a later entity pointing
 * at the same document reuses it.
 *
 * THE READ IS FLOORED. {@link readDocumentOwner} picks the owner by the rule
 * above for EVERY reader, then answers it only when the reader may read that
 * entity (the registered `entities` visibility rule plus the key's grant,
 * through `scopedDb(...).predicate`). A reader who cannot read it gets `null`,
 * exactly as for a document with no owner: nothing of its id or kind leaves
 * the pod (preview-leak finding 9b7d81e1). It never falls through to a second
 * entity the reader can read: that would name an owner the share door does not
 * use. A FAILED read throws (an empty answer and a failed read are different
 * facts): it is never turned into `null`.
 */

import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { and, asc, db, drizzleSql, eq, isNull } from "@synap/database";
import { entities, profiles } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";

/** What `documents.get` says about the entity a document belongs to. */
export interface DocumentOwner {
  entityId: string;
  /** The owning entity's kind (its profile slug; the legacy `type` without one). */
  profileSlug: string;
}

/** The `entities` columns the rule reads: the table itself, or an alias of it. */
interface EntityColumns {
  id: AnyPgColumn;
  documentId: AnyPgColumn;
  deletedAt: AnyPgColumn;
  createdAt: AnyPgColumn;
}

/** The live entities whose body `documentId` is (the owner rule's candidates). */
export function owningEntityWhere(
  documentId: string,
  table: EntityColumns = entities
) {
  return and(eq(table.documentId, documentId), isNull(table.deletedAt));
}

/** The owner rule's order: the oldest first, the id breaks a tie. */
export function owningEntityOrder(table: EntityColumns = entities) {
  return [asc(table.createdAt), asc(table.id)] as const;
}

/**
 * The owner of `documentId` as `userId` may see it: `null` when the document
 * has no owner OR the reader may not read it (the same answer, on purpose).
 * ONE query: the pick and the floor run together. Throws when the read fails.
 */
export async function readDocumentOwner(
  userId: string,
  documentId: string
): Promise<DocumentOwner | null> {
  const pick = alias(entities, "owner_pick");
  const owner = db
    .select({ id: pick.id })
    .from(pick)
    .where(owningEntityWhere(documentId, pick))
    .orderBy(...owningEntityOrder(pick))
    .limit(1);
  const floor = scopedDb(AccessContext.operator({ userId })).predicate(
    entities
  );
  const [row] = await db
    .select({
      entityId: entities.id,
      profileSlug: drizzleSql<string>`coalesce(${profiles.slug}, ${entities.type})`,
    })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(and(drizzleSql`${entities.id} = (${owner})`, floor))
    .limit(1);
  return row ? { entityId: row.entityId, profileSlug: row.profileSlug } : null;
}
