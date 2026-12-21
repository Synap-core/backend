/**
 * SESSION INTERACTIONS — the session→session relations nobody DECLARED, derived
 * from what already happened on the pod.
 *
 * `spawned_from` and `blocked_by` are the only stored session→session edges,
 * and on the live pod 48 of the last 50 sessions declare neither (measured
 * 2026-09-22). But sessions still act on each other, and the pod records it:
 *
 *   triggered — B is an automation/playbook RUN fired by a data event, and that
 *               event was written by session A. Chain: B's
 *               `metadata.automationRunId` → `automation_runs.trigger_event_id`
 *               (or B's `metadata.automationChainContext.triggerEventId`, the
 *               playbook-run stamp) → `events.session_id` = A.
 *   updated   — session B wrote to something session A PRODUCED: an `events`
 *               row with `session_id` = B whose subject is the `to` end of an
 *               `A --produced--> X` link. Type-agnostic on purpose — an edit, a
 *               relation, a status change all count as "B acted on A's output";
 *               A's own create event is excluded by A ≠ B.
 *
 * DERIVED, NEVER STORED — the same reason blocked-ness is derived
 * (`session-blocked-by.ts`): a copy of a conclusion the ledgers already imply
 * is a copy that can be wrong. Nothing here writes.
 *
 * ── SCOPE: BOTH ENDS ON THE PAGE ────────────────────────────────────────────
 * The caller's page is already owner-floored (`sessionListConditions` floors on
 * `userId`), and the only consumer — the work map — draws a line only between
 * two sessions it shows. So BOTH endpoints are constrained to the page ids:
 * that is the owner floor for free, and it bounds each query by an index
 * (`idx_events_session_id`, the `links` from/to indexes) instead of scanning
 * the event log. A relation to a session off the page is not reported — the
 * map says it is showing a window, and this read shares that window.
 *
 * ── A FAILED READ IS NOT AN EMPTY ONE ───────────────────────────────────────
 * `readSessionInteractions` throws; `attachSessionInteractions` turns a throw
 * into `{ status: "unavailable" }` on every row, never `items: []`. "No line"
 * and "could not look" must not render the same.
 */

import {
  db,
  and,
  eq,
  ne,
  count,
  max,
  inArray,
  drizzleSql,
  links,
  focusSessions,
  automationRuns,
  uuidFromTextSql,
  min,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { DAY_MS } from "@synap-core/types/time";
import { SESSION_FACT_LEAD_DAYS } from "./session-changes.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "session-interactions" });

export type SessionInteractionType = "triggered" | "updated";

export interface SessionInteraction {
  type: SessionInteractionType;
  /** triggered: the session whose write fired the run. updated: the producer. */
  fromSessionId: string;
  /** triggered: the run it fired. updated: the session that wrote to the output. */
  toSessionId: string;
  /** How many events back this relation (updated can be many writes). */
  count: number;
  /** The latest of them, ISO. */
  lastAt: string | null;
}

export type SessionInteractionsSection =
  | { status: "ok"; items: SessionInteraction[] }
  | { status: "unavailable"; reason: string };

const iso = (d: Date | string | null | undefined): string | null =>
  d ? new Date(d).toISOString() : null;

/**
 * Every derived interaction whose BOTH endpoints are in `ids`. Two indexed
 * queries for the page, whatever its size. Throws on a failed read.
 */
export async function readSessionInteractions(
  ids: readonly string[],
  database: typeof db = db
): Promise<SessionInteraction[]> {
  if (ids.length < 2) return [];
  const page = [...ids];

  // TRIGGERED — run B ← its triggering event ← the session that wrote it.
  // Both run stamps are read: the automation executor's `automationRunId`
  // (→ `automation_runs.trigger_event_id`) and the playbook-run step's nested
  // `automationChainContext.triggerEventId`. Both keys are probed as uuids
  // (`uuidFromTextSql`), never `pk::text = <text>`: casting the key hides the
  // primary-key index, so every probe scanned `automation_runs` and every
  // chunk of `events`. A malformed metadata value is NULL there, a non-match,
  // never a uuid cast error: the same rows the text compare matched.
  //
  // TWO steps, so `events` is read only for a run that names its trigger:
  // first the page's runs and the event each names (focus_sessions and
  // automation_runs by primary key), then those events by id. The default
  // map leaves out every session an automation opened (decision 90897bca),
  // so its page holds no run and `events` is not read at all; joined in one
  // statement, the planner hashed every page session's events (~395 ms a
  // call on the live pod, 0 rows, finding cf5143ee).
  // THE TIME BOUND on `events`: both reads select events stamped with a
  // session of the page (`events.session_id` IN page). A session's own write
  // cannot precede the session (measured 14 Dec: 0 of 231,249), but a dev
  // fact whose `session_id` the observation door DERIVED (a PR or CI event of
  // the session's branch) can: up to 3.03 days measured. So the bound is the
  // OLDEST page session's `created_at` less `SESSION_FACT_LEAD_DAYS`, the lead
  // session-changes already reads those facts with: an interaction between
  // two long-lived sessions is still found, and a derived fact is never hidden.
  const [oldest] = await database
    .select({ at: min(focusSessions.createdAt) })
    .from(focusSessions)
    .where(inArray(focusSessions.id, page));
  // No page session row (every one deleted): no event can be theirs to show.
  if (!oldest?.at) return [];
  const since = new Date(
    new Date(oldest.at).getTime() - SESSION_FACT_LEAD_DAYS * DAY_MS
  );
  const triggerEventText = drizzleSql<string>`coalesce(${automationRuns.triggerEventId}::text, ${focusSessions.metadata}->'automationChainContext'->>'triggerEventId')`;
  const triggerEvent = uuidFromTextSql(triggerEventText);
  const runIdText = drizzleSql<string>`${focusSessions.metadata}->>'automationRunId'`;
  const triggered = (async () => {
    const runs = await database
      .select({
        to: focusSessions.id,
        trigger: drizzleSql<string>`${triggerEvent}`,
      })
      .from(focusSessions)
      .leftJoin(
        automationRuns,
        eq(automationRuns.id, uuidFromTextSql(runIdText))
      )
      .where(
        and(
          inArray(focusSessions.id, page),
          drizzleSql`${triggerEvent} IS NOT NULL`
        )
      );
    if (runs.length === 0) return [];
    const fired = await readEvents({ since }, (ev) =>
      database
        .select({ id: ev.c.id, from: ev.c.sessionId, at: ev.c.timestamp })
        .from(ev.from)
        .where(
          and(
            inArray(ev.c.id, [...new Set(runs.map((r) => r.trigger))]),
            ev.where,
            inArray(ev.c.sessionId, page)
          )
        )
    );
    const byId = new Map(fired.map((e) => [String(e.id), e]));
    // One row per (writer, run), as the grouped join counted them.
    const pairs = new Map<
      string,
      { from: string; to: string; n: number; last: Date | null }
    >();
    for (const r of runs) {
      const e = byId.get(String(r.trigger));
      if (!e?.from || e.from === r.to) continue;
      const key = `${e.from}|${r.to}`;
      const at = e.at ? new Date(e.at) : null;
      const seen = pairs.get(key);
      if (seen) {
        seen.n += 1;
        if (at && (!seen.last || at > seen.last)) seen.last = at;
      } else {
        pairs.set(key, { from: e.from, to: r.to, n: 1, last: at });
      }
    }
    return [...pairs.values()];
  })();

  // UPDATED — B's writes on the outputs A produced.
  const updated = readEvents({ since }, (ev) =>
    database
      .select({
        from: links.fromId,
        to: ev.c.sessionId,
        n: count(),
        last: max(ev.c.timestamp),
      })
      .from(ev.from)
      .innerJoin(
        links,
        and(
          eq(links.toId, ev.c.subjectId),
          eq(links.toType, ev.c.subjectType),
          eq(links.linkType, "produced"),
          eq(links.fromType, "session")
        )
      )
      .where(
        and(
          ev.where,
          inArray(ev.c.sessionId, page),
          inArray(links.fromId, page),
          ne(links.fromId, drizzleSql`${ev.c.sessionId}::text`)
        )
      )
      .groupBy(links.fromId, ev.c.sessionId)
  );

  const [triggeredRows, updatedRows] = await Promise.all([triggered, updated]);
  const out: SessionInteraction[] = [];
  for (const r of triggeredRows) {
    if (!r.from) continue;
    out.push({
      type: "triggered",
      fromSessionId: String(r.from),
      toSessionId: String(r.to),
      count: Number(r.n),
      lastAt: iso(r.last),
    });
  }
  for (const r of updatedRows) {
    if (!r.to) continue;
    out.push({
      type: "updated",
      fromSessionId: String(r.from),
      toSessionId: String(r.to),
      count: Number(r.n),
      lastAt: iso(r.last),
    });
  }
  return out;
}

/**
 * Attach, to every row, the interactions it is an endpoint of. One read for
 * the page; a failure marks EVERY row `unavailable` (logged, fixed sentence).
 */
export async function attachSessionInteractions<T extends { id: string }>(
  rows: readonly T[],
  database: typeof db = db
): Promise<Array<T & { interactions: SessionInteractionsSection }>> {
  let all: SessionInteraction[];
  try {
    all = await readSessionInteractions(
      rows.map((r) => r.id),
      database
    );
  } catch (err) {
    logger.warn({ err }, "session interactions: read failed");
    const unavailable: SessionInteractionsSection = {
      status: "unavailable",
      reason: "Interactions between sessions could not be read.",
    };
    return rows.map((r) => ({ ...r, interactions: unavailable }));
  }
  return rows.map((r) => ({
    ...r,
    interactions: {
      status: "ok",
      items: all.filter(
        (i) => i.fromSessionId === r.id || i.toSessionId === r.id
      ),
    },
  }));
}
