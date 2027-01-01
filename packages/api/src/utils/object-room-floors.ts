/**
 * Object-room read floors — who may see an object's ONE linked channel.
 *
 * Founder model (Documents v2, 2026-09-25): every document / entity has one
 * conversation, its "object room", and that room is visible EXACTLY when the
 * object is. The channel predicate lives in `@synap/database`
 * (`channelVisibilityWhere`, branch 5), below the access layer, so the floors
 * are REGISTERED from here — built from the objects' own registered
 * VisibilityRules, never a hand-written copy:
 *
 *   - document → the `documents` rule, widened by the `views` rule for a
 *     view-owned document (a canvas) — the SAME two gates `loadReadableDocument`
 *     applies (`document-edit-access.ts`), as SQL;
 *   - entity   → the `entities` rule (`scopedDb(entities)`'s floor).
 *
 * Importing this module registers them all. It is imported by
 * `utils/channel-visibility.ts` (every api channel read) and by
 * `document-edit-access.ts`, so the `@synap/api/document-access` entry the
 * realtime server bundles registers them in that process too.
 *
 * The same import registers what a key's grant allows on a matched record
 * (`matchVerdicts`), so no process judges a match with the floors and without
 * the grant.
 */

import { QueryBuilder, type AnyPgColumn } from "drizzle-orm/pg-core";
import {
  and,
  eq,
  exists,
  isNull,
  or,
  sql as drizzleSql,
  type SQL,
} from "drizzle-orm";
import {
  documents,
  entities,
  focusSessions,
  projectTracks,
  views,
} from "@synap/database/schema";
import { registerObjectRoomFloor } from "@synap/database/channel-visibility";
import { registerGrantChangeCheck } from "@synap/database/grant-change-check";
import { grantRequestKey, grantRequestKeys } from "@synap/governance-policy";
import { permits } from "@synap/governance-policy/grants";
// The access index (not its leaf modules): importing it runs the registry, so
// the `documents` / `views` / `entities` rules exist whenever a floor runs.
import {
  AccessContext,
  getVisibilityEntry,
  visibilityPredicate,
} from "../access/index.js";
import { sessionReadableWhere } from "../access/session-visibility.js";

const qb = new QueryBuilder();

function ruleFor(table: object, userId: string): SQL | undefined {
  // Lazy: the registry registers on first import of `access/index.js`; this
  // runs at QUERY time, never at module load, so the import order is free.
  return visibilityPredicate(
    getVisibilityEntry(table).rule,
    AccessContext.operator({ userId })
  );
}

/**
 * The document read floor as SQL, correlated to `documentId` — true exactly
 * when `loadReadableDocument(userId, documentId)` would return the row, but for
 * a session's report opened through its session: that one's conversation is the
 * session's own room.
 */
export function documentReadableWhere(
  userId: string,
  documentId: AnyPgColumn | SQL
): SQL {
  return or(
    exists(
      qb
        .select({ one: drizzleSql`1` })
        .from(documents)
        .where(and(eq(documents.id, documentId), ruleFor(documents, userId)))
    ),
    // A view-owned document is readable when its view is (loadReadableDocument
    // gate 1's widening).
    and(
      exists(
        qb
          .select({ one: drizzleSql`1` })
          .from(views)
          .where(and(eq(views.documentId, documentId), ruleFor(views, userId)))
      ),
      exists(
        qb
          .select({ one: drizzleSql`1` })
          .from(documents)
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      )
    )
  )!;
}

/** The entity read floor as SQL, correlated to `entityId`. */
export function entityReadableWhere(
  userId: string,
  entityId: AnyPgColumn | SQL
): SQL {
  return exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(entities)
      .where(and(eq(entities.id, entityId), ruleFor(entities, userId)))
  );
}

/** The goal read floor (the `project_tracks` rule), correlated to `trackId`. */
export function goalReadableWhere(
  userId: string,
  trackId: AnyPgColumn | SQL
): SQL {
  return exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(projectTracks)
      .where(and(eq(projectTracks.id, trackId), ruleFor(projectTracks, userId)))
  );
}

registerObjectRoomFloor("document", (userId, objectId) =>
  documentReadableWhere(userId, objectId as AnyPgColumn)
);
registerObjectRoomFloor("entity", (userId, objectId) =>
  entityReadableWhere(userId, objectId as AnyPgColumn)
);
registerObjectRoomFloor("track", (userId, objectId) =>
  goalReadableWhere(userId, objectId as AnyPgColumn)
);
// A session: a person's rule (its owner, or a seat in its room). It opens no
// channel, a session's room being its roster's.
registerObjectRoomFloor("focus_session", (userId, objectId) =>
  exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, objectId),
          sessionReadableWhere({ userId, roster: true })
        )
      )
  )
);

// A change to the record where it stands: any one scope permits the whole
// request, under the action or the door's own name, as the write gate asks.
registerGrantChangeCheck((grant, row) => {
  const { subject, action } = grantRequestKey("entity", "update");
  const actions = grantRequestKeys("entity", "update").map((k) => k.action);
  const request = {
    subject,
    qualifier: row.kind,
    action,
    workspaceId: row.workspaceId,
    entityId: row.id,
    projectIds: row.projectIds ? [...row.projectIds] : null,
  };
  return grant.scopes.some((scope) =>
    actions.some((each) => permits(scope, { ...request, action: each }))
  );
});
