/**
 * THE permanent delete of one entity: the row, the conversation it had
 * (archived, never deleted) and every document it owned with their storage.
 *
 * One body, two doors:
 *  - `entities.adminDelete` (pod admin, at their own controls);
 *  - the `entity/purge` approval (founder decision 3, 19 Dec 2026): an AI asks
 *    to delete something for good (`requestEntityPurge`), and the person's
 *    approval runs this, as them (`routers/proposals/executors/entity.ts`).
 *
 * Who may run it is each door's question (both: a pod admin). Here only the
 * decider's role in the record's space is asked: one that may never delete
 * may not delete for good either (`record-delete-answer.ts`).
 */
import {
  and,
  eq,
  getDb,
  eventRepository,
  EntityBodyService,
  isNotNull,
} from "@synap/database";
import { entities, resourceShares } from "@synap/database/schema";
import { archiveObjectChannels } from "../comments/object-channel.js";
import { reclaimableDocumentIds } from "../../utils/entity-reclaimable-documents.js";
import { assertRoleMayRemove } from "../../utils/record-delete-answer.js";

export interface PurgedEntity {
  id: string;
  type: string;
}

/**
 * Hard-delete the entity `entityId`. Resolves `null` when no row has that id
 * (already gone): the caller says "not found".
 */
export async function purgeEntityForGood(
  entityId: string,
  /** The person who decides it: their role must not forbid deleting. */
  deciderId: string
): Promise<PurgedEntity | null> {
  const database = await getDb();
  const [kept] = await database
    .select({ workspaceId: entities.workspaceId })
    .from(entities)
    .where(eq(entities.id, entityId));
  if (kept)
    await assertRoleMayRemove(deciderId, [
      { workspaceId: kept.workspaceId, entityId },
    ]);
  const [deleted] = await database
    .delete(entities)
    .where(eq(entities.id, entityId))
    .returning({
      id: entities.id,
      type: entities.type,
      documentId: entities.documentId,
      // Needed for the source-file half of the cascade — a provenance blob
      // lives in `properties.sourceFileDocumentId`, NOT in `document_id`.
      properties: entities.properties,
      // …and the media-copy half (`systemData.media`), owner-locked.
      userId: entities.userId,
      systemData: entities.systemData,
    });
  if (!deleted) return null;
  // Its share rows outlive it (no foreign key): a public link kept on one is
  // revoked for good, as `revokePublication` does, and its token goes with it.
  const now = new Date();
  await database
    .update(resourceShares)
    .set({
      revokedAt: now,
      state: "draft",
      tokenEncrypted: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(resourceShares.resourceType, "entity"),
        eq(resourceShares.resourceId, deleted.id),
        isNotNull(resourceShares.tokenEncrypted)
      )
    );
  // Its conversation outlives it, archived (Documents v2).
  await archiveObjectChannels("entity", [deleted.id]);
  // B1: a HARD delete reclaims EVERY document row the entity owned + ALL
  // their storage objects (current content + every version snapshot).
  // Resolving only `entities.document_id` missed the source-file document
  // whenever the entity already had a body — object AND `documents` row
  // survived the entity permanently. `ownedDocumentIds` is the one reader
  // of that key (it lives beside its writer). The entity row is already
  // gone, so we pass the captured ids directly.
  const bodyService = new EntityBodyService(database, eventRepository);
  for (const documentId of await reclaimableDocumentIds(database, deleted)) {
    await bodyService.deleteBody({ documentId });
  }
  return { id: deleted.id, type: deleted.type };
}
