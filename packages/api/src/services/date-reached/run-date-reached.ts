/**
 * A record's declared date arrives: ONE owed `entity.date_reached` fact, which
 * event automations start on. A Wait (origin `date_reached`, subject the
 * record, part the field) until the date; its `record_date` effect owes the
 * fact in the fire's own transaction.
 *
 * WHICH DATES: the declared temporal roles (`loadTemporalLinks`) of a record's
 * KIND. A role's (facet's) dates are not covered.
 *
 * ARMED by the waits tick's `date_reached` coverage pass only, so no write
 * path has a hook: every date within a day either side of now. A date already
 * more than a day past is never armed (quiet on the first run, and a pod that
 * was off catches up one day at most).
 *
 * ONCE per record, field and value: one waiting Wait (`uq_waits_waiting`), a
 * waiting or fired one is not armed again, and the fact's dedupe key holds
 * against two passes racing a fire.
 */
import {
  and,
  asc,
  createWait,
  db,
  drizzleSql,
  entities,
  entityFactWorkspaceId,
  eq,
  getDb,
  inArray,
  isNull,
  personTimeZone,
  waits,
} from "@synap/database";
import { entityPropertyIndex, propertyDefs } from "@synap/database/schema";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { judgeWaitNow } from "@synap/jobs/workers/waits-wake.js";
import type { WaitEffectInTransaction } from "@synap/jobs/workers/waits.js";
import { isTerminalLifecycleCategory } from "@synap-core/types/lifecycle";
import type { LifecycleCategory } from "@synap-core/types/lifecycle";
import { DAY_MS } from "@synap-core/types/time";
import { DATE_REACHED_WAIT_ORIGIN, waitUntilOf } from "@synap-core/types/waits";
import { loadTemporalLinks } from "../time-window/read-time-window.js";

/** How long past its date a record still fires, and how far ahead it is armed. */
const LOOKBACK_MS = DAY_MS;
const LOOKAHEAD_MS = DAY_MS;
/**
 * The index stores a day at its UTC midnight (and a time with no offset as
 * UTC): the scan reaches this much further each side, then the owner's zone
 * decides.
 */
const ZONE_MARGIN_MS = 36 * 60 * 60_000;
/** Dated values one tick reads; the next tick goes on after the last one. */
const SCAN_CAP = 2000;

/** Keyset of the last value read when the cap was reached (per process). */
let cursor: { at: string; entityId: string; defId: string } | null = null;

const isFinished = (role: string, category: string | null) =>
  role === "due" &&
  isTerminalLifecycleCategory(category as LifecycleCategory | null);

/** THE `date_reached` COVERAGE PASS (the waits tick, every 5 minutes). */
export async function coverDateReachedWaits(
  now: Date = new Date()
): Promise<{ checked: number; armed: number }> {
  const { links } = await loadTemporalLinks(await getDb());
  const linkOf = new Map(
    links
      .filter((l) => l.profileKind === "kind")
      .map((l) => [`${l.profileId}:${l.defId}`, l])
  );
  if (linkOf.size === 0) return { checked: 0, armed: 0 };

  const idx = entityPropertyIndex;
  const from = new Date(now.getTime() - LOOKBACK_MS - ZONE_MARGIN_MS);
  const to = new Date(now.getTime() + LOOKAHEAD_MS + ZONE_MARGIN_MS);
  // One range scan of `entity_property_index (property_def_id, value_ts)`: a
  // value that is no date has no `value_ts`, so nothing is cast here.
  const rows = await db
    .select({
      entityId: idx.entityId,
      defId: idx.propertyDefId,
      at: drizzleSql<string>`${idx.valueTs}::text`,
      value: drizzleSql<
        string | null
      >`${entities.properties} ->> ${propertyDefs.slug}`,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
      profileId: entities.profileId,
      statusCategory: entities.statusCategory,
    })
    .from(idx)
    .innerJoin(entities, eq(entities.id, idx.entityId))
    .innerJoin(propertyDefs, eq(propertyDefs.id, idx.propertyDefId))
    .where(
      and(
        inArray(idx.propertyDefId, [
          ...new Set([...linkOf.values()].map((l) => l.defId)),
        ]),
        drizzleSql`${idx.valueTs} >= ${from.toISOString()}::timestamptz`,
        drizzleSql`${idx.valueTs} <= ${to.toISOString()}::timestamptz`,
        cursor
          ? drizzleSql`(${idx.valueTs}, ${idx.entityId}, ${idx.propertyDefId}) > (${cursor.at}::timestamptz, ${cursor.entityId}::uuid, ${cursor.defId}::uuid)`
          : undefined,
        isNull(entities.deletedAt)
      )
    )
    .orderBy(asc(idx.valueTs), asc(idx.entityId), asc(idx.propertyDefId))
    .limit(SCAN_CAP);
  const last = rows.length === SCAN_CAP ? rows[rows.length - 1]! : null;
  cursor = last
    ? { at: last.at, entityId: last.entityId, defId: last.defId }
    : null;
  if (rows.length === 0) return { checked: 0, armed: 0 };

  const known = await db
    .select({
      entityId: waits.subjectId,
      field: waits.subjectPart,
      untilRef: waits.untilRef,
    })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "entity"),
        inArray(waits.subjectId, [...new Set(rows.map((r) => r.entityId))]),
        eq(waits.origin, DATE_REACHED_WAIT_ORIGIN),
        inArray(waits.state, ["waiting", "fired"])
      )
    );
  const has = new Set(
    known.map((w) => `${w.entityId} ${w.field} ${w.untilRef}`)
  );

  const zones = new Map<string, string>();
  let armed = 0;
  for (const r of rows) {
    const link = linkOf.get(`${r.profileId}:${r.defId}`);
    if (!link || !r.value) continue;
    if (link.defWorkspaceId && link.defWorkspaceId !== r.workspaceId) continue;
    if (isFinished(link.role, r.statusCategory)) continue;
    let timeZone = zones.get(r.userId);
    if (!timeZone) {
      timeZone = await personTimeZone(db, r.userId);
      zones.set(r.userId, timeZone);
    }
    const until = waitUntilOf({ date: r.value }, { timeZone });
    const due = until?.at?.getTime();
    if (due === undefined) continue;
    if (due < now.getTime() - LOOKBACK_MS) continue;
    if (due > now.getTime() + LOOKAHEAD_MS) continue;
    if (has.has(`${r.entityId} ${link.slug} ${until!.ref}`)) continue;
    const made = await createWait(
      db,
      {
        userId: r.userId,
        workspaceId: r.workspaceId,
        subjectType: "entity",
        subjectId: r.entityId,
        subjectPart: link.slug,
        until: { date: r.value },
        then: { kind: "record_date", params: { role: link.role } },
        origin: DATE_REACHED_WAIT_ORIGIN,
        timeZone,
      },
      now
    );
    if (made.status !== "created") continue;
    armed += 1;
    if (due <= now.getTime()) await judgeWaitNow(made.wait.id);
  }
  return { checked: rows.length, armed };
}

/** The `record_date` effect (`registerWaitEffect`, apps/api). */
export const dateReachedWaitEffect: WaitEffectInTransaction = {
  origins: [DATE_REACHED_WAIT_ORIGIN],
  moves: false,
  async apply(executor, { wait, effect, cause, now }) {
    const tx = executor as typeof db;
    const field = wait.subjectPart!;
    const role = String(effect.params?.role);
    const [record] = await tx
      .select({
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        homeWorkspaceId: entities.homeWorkspaceId,
        profileSlug: entities.type,
        statusCategory: entities.statusCategory,
        value: drizzleSql<
          string | null
        >`${entities.properties} ->> ${field}::text`,
      })
      .from(entities)
      .where(and(eq(entities.id, wait.subjectId), isNull(entities.deletedAt)))
      .limit(1);
    if (!record) return { status: "lost", outcomeCode: "record_gone" };
    const until = record.value
      ? waitUntilOf(
          { date: record.value },
          { timeZone: await personTimeZone(tx, record.userId) }
        )
      : null;
    if (!until?.at || until.ref !== wait.untilRef) {
      return { status: "lost", outcomeCode: "date_moved" };
    }
    if (until.at.getTime() < now.getTime() - LOOKBACK_MS) {
      return { status: "lost", outcomeCode: "missed" };
    }
    if (isFinished(role, record.statusCategory)) {
      return { status: "lost", outcomeCode: "finished" };
    }
    const owed: OwedEvent = await oweEvent(tx, {
      subjectType: "entity",
      action: "date_reached",
      subjectId: wait.subjectId,
      userId: record.userId,
      workspaceId: entityFactWorkspaceId(record),
      data: {
        profileSlug: record.profileSlug,
        field,
        role,
        date: record.value,
      },
      dedupeKey: `date_reached:${wait.subjectId}:${field}:${until.ref}`,
      cause,
      delivery: "full",
    });
    return {
      status: "applied",
      afterCommit: async () => {
        await dispatchOwed(owed);
      },
    };
  },
};
