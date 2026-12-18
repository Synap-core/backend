/**
 * Google Calendar → Synap `event` (the `google`/`event` sync-kind handler).
 *
 * Owns only what is calendar-specific; the runner (`connection-sync.ts`) owns
 * leases, bounds, cursors, first-run proposal vs steady upsert and progress.
 *
 * READ and WRITE are declared, not coded: the `event/record` mapping in
 * `google-sync-mappings.ts` (or the one the tool row declares,
 * `metadata.sync.kinds.event.mapping`): `calendar_list`, one page per call per
 * configured calendar, bounded to `[now − windowDays, now + windowDays]`; a
 * steady run adds `updatedMin` = the last completed run so only changed events
 * come back. What stays code is the dedup policy below.
 *
 * DEDUP POLICY (in this order, never via the weak title-only identity path, which
 * would collapse recurring same-title events):
 *   - Layer-1: `entity_external_links (google, googleEventId)` — the runner's
 *     exact external-link match.
 *   - Layer-2 (`findExisting`): (normalized title, start-time bucket) against the
 *     OWNER's live events — hour bucket for timed events, DAY bucket for all-day —
 *     so an event another source already created (Cal.com booking, manual entry)
 *     is adopted, not duplicated. The runner registers the Google link on it.
 *   - A matched event gets its times/location refreshed (`refreshExisting`).
 */

import { db, entities, eq, and, isNull, drizzleSql } from "@synap/database";
import {
  normalizeEventTitle,
  startBucketWindow,
  GOOGLE_PROVIDER,
} from "./map-gcal-to-graph.js";
import type { SyncGraphEntity } from "./sync-graph.js";
import { eventRefreshPatch } from "./event-refresh.js";
import type { SyncKindContext, SyncWriteTx } from "./sync-kind-registry.js";
import { registerDeclaredSyncKind } from "./declared-sync-kind.js";
import { GOOGLE_EVENT_MAPPING } from "./google-sync-mappings.js";

// ── Layer-2 dedup ───────────────────────────────────────────────────────────────

/**
 * Layer-1b + Layer-2 in ONE read. An event created by approving the first-run
 * import carries `properties.googleEventId` but no external link yet, and a
 * steady run only re-reads CHANGED events — so a moved event would miss the
 * title+hour bucket. The exact Google id wins; the bucket is the cross-source
 * fallback.
 */
async function findExistingEvent(
  owner: string,
  googleEventId: string | null,
  title: string,
  startDate: string,
  isAllDay: boolean,
  /**
   * A series is found by its own id only: its date is one occurrence's, and
   * the title + hour bucket would adopt a single occurrence an older sync
   * imported as the series (founder default 4: those stay as they are).
   */
  recurring = false
): Promise<string | null> {
  const window = recurring ? null : startBucketWindow(startDate, isAllDay);
  if (!window && !googleEventId) return null;
  const inBucket = window
    ? drizzleSql`(${entities.properties}->>'startDate' IS NOT NULL
        AND (${entities.properties}->>'startDate')::timestamptz >= ${window.gte}
        AND (${entities.properties}->>'startDate')::timestamptz < ${window.lt})`
    : drizzleSql`false`;
  const byGoogleId = googleEventId
    ? drizzleSql`${entities.properties}->>'googleEventId' = ${googleEventId}`
    : drizzleSql`false`;
  const rows = await db.query.entities.findMany({
    where: and(
      eq(entities.type, "event"),
      eq(entities.userId, owner),
      isNull(entities.deletedAt),
      drizzleSql`(${byGoogleId} OR ${inBucket})`
    ),
    columns: { id: true, title: true, properties: true },
  });
  if (googleEventId) {
    const exact = rows.find(
      (r) =>
        (r.properties as Record<string, unknown> | null)?.googleEventId ===
        googleEventId
    );
    if (exact) return exact.id;
  }
  const target = normalizeEventTitle(title);
  for (const r of rows) {
    const props = (r.properties ?? {}) as Record<string, unknown>;
    const rowTitle =
      (typeof props.title === "string" && props.title) || r.title || "";
    if (normalizeEventTitle(rowTitle) === target) return r.id;
  }
  return null;
}

// ── Handler ─────────────────────────────────────────────────────────────────────

registerDeclaredSyncKind({
  provider: GOOGLE_PROVIDER,
  kind: "event",
  defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
  builtIn: GOOGLE_EVENT_MAPPING,
  async findExisting(entity: SyncGraphEntity, ctx: SyncKindContext) {
    if (entity.profileSlug !== "event") return null;
    const startDate = entity.properties.startDate;
    if (typeof startDate !== "string") return null;
    const googleEventId = entity.properties.googleEventId;
    return findExistingEvent(
      ctx.owner,
      typeof googleEventId === "string" ? googleEventId : null,
      entity.title,
      startDate,
      entity.properties.isAllDay === true,
      entity.properties.recurring === true
    );
  },
  async refreshExisting(
    entityId: string,
    entity: SyncGraphEntity,
    _ctx: SyncKindContext,
    tx: SyncWriteTx
  ) {
    if (entity.profileSlug !== "event") return false;
    const [row] = await tx
      .select({ properties: entities.properties })
      .from(entities)
      .where(eq(entities.id, entityId))
      .limit(1);
    const patch = eventRefreshPatch(
      (row?.properties ?? {}) as Record<string, unknown>,
      entity.properties
    );
    if (Object.keys(patch).length === 0) return false;
    // In the runner's transaction: the refresh's fact is owed with it.
    await tx
      .update(entities)
      .set({
        properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(entities.id, entityId));
    return true;
  },
});
