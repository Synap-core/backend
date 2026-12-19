/**
 * Every `events` read the needs-you clock renders for a reader that COMPARES
 * the clock carries a CONSTANT lower time bound (`<alias>.timestamp >= $n`,
 * a bound parameter): `events` is a hypertable, and a read with no constant
 * `timestamp` predicate plans every chunk (rule read-performance; the
 * needs-you predicate was 5.9% of the founder's database time, 219,585
 * calls at 80 ms over 7-13 Dec 2026).
 *
 * The bound is the earliest instant the answer compares the clock with, so it
 * cuts no row the answer can tell from: the Stopped cutoff for a class (the
 * PGlite parity test, `needs-you-predicate.parity.pglite.test.ts`, runs every
 * fixture bounded against the rule), the turn's start for a turn's judgment.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the page clocks bounded (the count's and the owed page's form): ONE
 *    events read, from the cutoff (rules out the old second arm, a session
 *    with no start read with an upper bound only);
 *  - the class with no page clocks (per-row reads) and the reaper's Stopped
 *    arm: every events read from the cutoff (rules out a per-row
 *    `max(timestamp)` over all time);
 *  - a turn's judgment: from the turn's start, its microseconds kept;
 *  - the page clocks unbounded (the readers that SHOW the clock): no events
 *    read at all, the projection `session_agent_clock` (0550) instead
 *    (rules out the per-page scan of every chunk, plan 108 ms + exec 98 ms
 *    for one session on the founder's pod, 19 Dec 2026).
 *
 * Cannot see: the plan on a real hypertable (no TimescaleDB here).
 */

import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { NEEDS_YOU_STOPPED_AFTER_MS } from "@synap-core/types/needs-you/rule";
import {
  needsYouClassSince,
  needsYouSessionClassSql,
  needsYouSlotClassSql,
  sessionAgentEventClocks,
  sessionLastAgentMarkSql,
  sessionLastAgentWriteSql,
  sessionStoppedOnItsAsksWhere,
} from "./needs-you-predicate.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const CUTOFF = new Date(
  NOW.getTime() - NEEDS_YOU_STOPPED_AFTER_MS
).toISOString();
const SESSION = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const dialect = new PgDialect();

/** Each `FROM events <alias>` of the rendered SQL, with its lower bound's value (null: none). */
function eventsReads(q: SQL): Array<{ alias: string; since: unknown }> {
  const { sql: text, params } = dialect.sqlToQuery(q);
  return [...text.matchAll(/\bFROM\s+events\s+(\w+)/gi)].map((m) => {
    const alias = m[1]!;
    const bound = new RegExp(
      String.raw`\b${alias}\.timestamp\s*>=\s*\$(\d+)::timestamptz`
    ).exec(text);
    return { alias, since: bound ? params[Number(bound[1]) - 1] : null };
  });
}

/** Every events read of `q` bounded from `since`, and at least one read. */
function expectAllFrom(q: SQL, since: string) {
  const reads = eventsReads(q);
  expect(reads.length).toBeGreaterThan(0);
  expect(reads).toEqual(reads.map(({ alias }) => ({ alias, since })));
}

describe("the needs-you clock reads events from a constant instant", () => {
  it("the page clocks, bounded: one events read, from the cutoff", () => {
    const clocks = sessionAgentEventClocks(
      "fs",
      [SESSION],
      needsYouClassSince(NOW)
    );
    expect(eventsReads(clocks.table)).toEqual([
      { alias: "ny_ev_ee", since: CUTOFF },
    ]);
  });

  it("the page clocks, unbounded: no events read, the projection instead", () => {
    const clocks = sessionAgentEventClocks("fs", [SESSION]);
    expect(eventsReads(clocks.table)).toEqual([]);
    expect(dialect.sqlToQuery(clocks.table).sql).toMatch(
      /\bFROM\s+session_agent_clock\s+\w+/
    );
  });

  it("the class with no page clocks: every per-row read from the cutoff", () => {
    expectAllFrom(needsYouSessionClassSql("fs", NOW), CUTOFF);
    expectAllFrom(needsYouSlotClassSql("fs", NOW), CUTOFF);
  });

  it("the reaper's Stopped arm: every read from the cutoff", () => {
    expectAllFrom(sessionStoppedOnItsAsksWhere(NOW, "fs"), CUTOFF);
  });

  it("a turn's judgment: from the turn's start, microseconds kept", () => {
    const since = "2026-12-16T11:00:00.123456Z";
    expectAllFrom(sessionLastAgentMarkSql("fs", { since }), since);
    expectAllFrom(sessionLastAgentWriteSql("fs", { since }), since);
  });
});
