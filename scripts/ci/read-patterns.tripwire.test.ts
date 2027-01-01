/**
 * TRIPWIRE (per-file ratchet) — four slow read patterns and one wrong one are
 * never written again.
 *
 * The pod-latency wave (founder, 27 Nov 2026) fixed each one by hand on a
 * live pod; this makes a NEW occurrence fail CI. The detector is the one
 * module `./read-patterns.mjs` (TypeScript AST for the code shape, regex only
 * on SQL text); its header says what each pattern is and what it cannot see.
 *
 * - `events-unbounded`: a read of the `events` hypertable with no constant
 *   `timestamp` bound plans over every chunk (backend#1347).
 * - `key-cast-to-text`: `<pk>::text = <value>` defeats the primary-key index
 *   (backend#1341; cast the value with `uuidFromTextSql`).
 * - `proposal-data-whole`: a list or aggregate read selects the whole
 *   `proposals.data` (backend#1345; project the key the caller reads).
 * - `document-working-state`: a read loads the whole `documents` row, with
 *   `working_state` (the live room's base64 Y.Doc, megabytes) in it; name the
 *   columns (`documentReadColumns`) or `columns: { workingState: false }`.
 * - `subquery-unqualified-column`: in a single-table select drizzle prints a
 *   selected template's columns bare, so `${outer.id}` inside a subquery over
 *   a table reads the INNER table's `id` (finding 6046b8d0, backend#1791;
 *   spell it `${outer}.${drizzleSql.identifier(outer.id.name)}`).
 *
 * Scanned set: DERIVED, every `.ts`/`.tsx` under `packages/<pkg>/src` and
 * `apps/<app>/src` minus tests, declarations and build output.
 *
 * Ratchet: `read-patterns.allowlist.json` lists today's offenders per pattern
 * per file (count, and a reason once reviewed), taken at main ac1ba6f0. A file
 * above its count, or a new file with a site, is RED. A file BELOW its count
 * (or with no site left) is a printed WARNING to lower or remove its entry,
 * never red: two PRs that each remove a site in one file would otherwise eject
 * each other from the merge queue. Never raise a count or add a file to pass.
 *
 * Escape hatch: a justified site carries `// read-guard: <reason>` on its line
 * or in the comment block right above it (above `.from(events)`, the selected
 * `data: proposals.data`, the `findMany`, or the line a SQL template starts
 * on). Every justified site is printed below; an empty reason or a marker that
 * justifies no site is RED.
 *
 * Granularity is the FILE: a file that fixes one site and adds another at a
 * flat count stays green (by construction: the count is all the ratchet
 * compares; not measured with a mutation).
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PATTERNS,
  type ReadPattern,
  findReadPatternSites,
  listScannedFiles,
  mayHoldSite,
  scanReadPatterns,
} from "./read-patterns.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..", "..");
const ALLOWLIST = join(here, "read-patterns.allowlist.json");

const keyOf = (abs: string) => relative(REPO, abs).split(sep).join("/");

/**
 * What an entry cost on a live pod when it was last reviewed (rule
 * read-performance, 13 Dec 2026: a "likely false positive" entry hid a 27.7 s
 * statement). `window` is the pg_stat_statements window read (`<from>..<to>`,
 * ISO dates). `seen: false` = no statement of the file's sites ran in the
 * window (rare, or never: not proven cheap).
 */
type MeasuredCost =
  | {
      window: string;
      seen: true;
      calls: number;
      meanMs: number;
      totalS: number;
      sharePct: number;
    }
  | { window: string; seen: false };

type AllowlistEntry = {
  count: number;
  reason: string;
  measured: MeasuredCost;
  /** ISO date: measure again by then (a past date is a printed warning, never red). */
  reviewBy: string;
};

type Allowlist = {
  taken: string;
  owner: string;
  patterns: Record<ReadPattern, Record<string, AllowlistEntry>>;
};

/**
 * The ratchet of one pattern: a file above its allowlisted count (or a new
 * file with a site) is red; a file below it, or with no site left, is only a
 * warning to lower or remove its entry.
 */
function ratchet(
  listed: Record<string, AllowlistEntry>,
  current: Record<string, number>
): { red: string[]; warn: string[] } {
  const red: string[] = [];
  const warn: string[] = [];
  for (const [file, n] of Object.entries(current)) {
    const allowed = listed[file]?.count ?? 0;
    if (n > allowed)
      red.push(
        `NEW ${file}: ${n} site(s), allowlist ${allowed}. Fix the read (see read-patterns.mjs for the fix of each pattern), or mark a justified one with \`// read-guard: <reason>\`. Never raise the allowlist.`
      );
    else if (n < allowed)
      warn.push(
        `FEWER ${file}: ${n} site(s), allowlist ${allowed}. Lower its "count" to ${n} in read-patterns.allowlist.json: the debt went down.`
      );
  }
  for (const file of Object.keys(listed))
    if (!(file in current))
      warn.push(
        `GONE ${file}: no site left. Remove its entry from read-patterns.allowlist.json.`
      );
  return { red, warn };
}

/** Sites of one pattern in a source text (the detector on a fixture). */
const sitesIn = (src: string, pattern: ReadPattern) =>
  findReadPatternSites("fixture.ts", src).sites.filter(
    (s) => s.pattern === pattern
  );

const IMPORTS = `import { automationRuns, documents, events, focusSessions, links, proposals, secrets } from "@synap/database";
import { and, eq, gte, inArray } from "drizzle-orm";
import { sql as drizzleSql } from "drizzle-orm";
`;

// ── the detector, on fixtures where the right and wrong forms DIFFER ────────
describe("read-patterns: the detector", () => {
  describe("events-unbounded", () => {
    it("flags backend#1347's correlated count with no time bound (the code it replaced)", () => {
      const before = `${IMPORTS}
const rows = await db.select({
  closeEvents: drizzleSql<number>\`(
    SELECT count(*)::int FROM \${events} AS ev
    WHERE ev.type = \${T}
      AND ev.subject_id = "focus_sessions"."id"::text
  )\`,
}).from(focusSessions);`;
      expect(sitesIn(before, "events-unbounded")).toHaveLength(1);
      // The key cast there is against a COLUMN: not the key-cast pattern.
      expect(sitesIn(before, "key-cast-to-text")).toHaveLength(0);
    });

    it("passes backend#1347's bounded grouped read (the fix)", () => {
      const after = `${IMPORTS}
const rows = await database
  .select({ subjectId: events.subjectId, n: drizzleSql<number>\`count(*)::int\` })
  .from(events)
  .where(
    and(
      eq(events.type, T),
      inArray(events.subjectId, ids),
      drizzleSql\`\${events.timestamp} >= \${since.toISOString()}\`
    )
  )
  .groupBy(events.subjectId);`;
      expect(sitesIn(after, "events-unbounded")).toHaveLength(0);
    });

    it("flags a builder read with no bound, and follows a same-file where builder", () => {
      expect(
        sitesIn(
          `${IMPORTS}await db.select().from(events).where(eq(events.subjectId, id));`,
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          `${IMPORTS}const where = and(eq(events.userId, u), gte(events.timestamp, since));
await db.select().from(events).where(where);`,
          "events-unbounded"
        )
      ).toHaveLength(0);
      // A bound on ANOTHER table's timestamp is not a bound on events.
      expect(
        sitesIn(
          `${IMPORTS}await db.select().from(events).innerJoin(messages, eq(messages.id, events.subjectId)).where(gte(messages.timestamp, since));`,
          "events-unbounded"
        )
      ).toHaveLength(1);
    });

    it("needs a constant LOWER bound: an upper bound alone is no bound (rule read-performance)", () => {
      const read = (bound: string) =>
        `${IMPORTS}await db.select({ s: events.sessionId }).from(events).where(and(inArray(events.sessionId, ids), ${bound})).groupBy(events.sessionId);`;
      const at = (src: string) => sitesIn(src, "events-unbounded");
      // upper only: refused (lt and lte)
      expect(at(read("lt(events.timestamp, until)"))).toHaveLength(1);
      expect(at(read("lte(events.timestamp, until)"))).toHaveLength(1);
      // lower: accepted (gte, gt)
      expect(at(read("gte(events.timestamp, since)"))).toHaveLength(0);
      expect(at(read("gt(events.timestamp, since)"))).toHaveLength(0);
      // both: accepted
      expect(
        at(read("gte(events.timestamp, since), lt(events.timestamp, until)"))
      ).toHaveLength(0);
      // SQL text, both spellings of each side
      const tpl = (bound: string) =>
        `${IMPORTS}const p = drizzleSql\`EXISTS (SELECT 1 FROM events e WHERE e.subject_id = \${id} AND ${bound})\`;`;
      expect(at(tpl("e.timestamp < ${until}"))).toHaveLength(1);
      expect(at(tpl("e.timestamp <= now()"))).toHaveLength(1);
      expect(at(tpl("${since} > e.timestamp"))).toHaveLength(1);
      expect(at(tpl("e.timestamp >= ${since}"))).toHaveLength(0);
      expect(at(tpl("${since} <= e.timestamp"))).toHaveLength(0);
      expect(
        at(tpl("e.timestamp >= ${since} AND e.timestamp < ${until}"))
      ).toHaveLength(0);
      // relational API
      expect(
        at(
          `${IMPORTS}await db.query.events.findMany({ where: (e, { lt }) => lt(e.timestamp, until) });`
        )
      ).toHaveLength(1);
      // a justified upper-only read carries a read-guard reason
      const guarded = `${IMPORTS}// read-guard: the table is pruned to the last day by retention
await db.select().from(events).where(lt(events.timestamp, until));`;
      expect(at(guarded)).toMatchObject([{ justified: true }]);
    });

    it("a bound on one branch of a ternary is no bound (the work graph's liveness read)", () => {
      const read = (bound: string) =>
        `${IMPORTS}await db.select({ s: events.sessionId }).from(events).where(and(inArray(events.sessionId, ids), ${bound})).groupBy(events.sessionId);`;
      expect(
        sitesIn(
          read("since ? gte(events.timestamp, since) : undefined"),
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          read("...(since ? [gte(events.timestamp, since)] : [])"),
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(read("gte(events.timestamp, floor)"), "events-unbounded")
      ).toHaveLength(0);
      // An optional upper bound beside a constant lower bound is still bounded.
      expect(
        sitesIn(
          read(
            "gte(events.timestamp, from), until ? lt(events.timestamp, until) : undefined"
          ),
          "events-unbounded"
        )
      ).toHaveLength(0);
    });

    it("sees an aliased import, a join, the relational API and a plain SQL string", () => {
      expect(
        sitesIn(
          `import { events as eventsTable } from "@synap/database/schema";
await db.select().from(eventsTable).where(eq(eventsTable.id, id)).limit(1);`,
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          `${IMPORTS}await db.select().from(focusSessions).innerJoin(events, eq(events.sessionId, focusSessions.id));`,
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          `${IMPORTS}await db.query.events.findMany({ where: eq(events.type, t) });`,
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          `${IMPORTS}await db.query.events.findMany({ where: (e, { gte }) => gte(e.timestamp, since) });`,
          "events-unbounded"
        )
      ).toHaveLength(0);
      expect(
        sitesIn(
          `await client.query("SELECT * FROM events WHERE subject_id = $1", [id]);`,
          "events-unbounded"
        )
      ).toHaveLength(1);
    });

    it("counts a constant SQL bound, not a correlated one or the clock; ignores a DELETE", () => {
      const tpl = (bound: string) =>
        `${IMPORTS}const p = drizzleSql\`EXISTS (SELECT 1 FROM events e WHERE e.subject_id = \${id} AND ${bound})\`;`;
      // The clock is no constant to the planner: every chunk is planned and
      // dropped only at startup (176 ms against 1.2 ms bound by a parameter,
      // founder's pod, 19 Dec 2026).
      for (const clock of [
        "e.timestamp >= now() - interval '1 day'",
        "e.timestamp >= NOW() - (${days}::int * interval '1 day')",
        "e.timestamp > current_timestamp - interval '1 hour'",
        "e.timestamp >= (now() - make_interval(days => 7))",
      ])
        expect(sitesIn(tpl(clock), "events-unbounded"), clock).toHaveLength(1);
      expect(
        sitesIn(tpl("e.timestamp >= ${since}"), "events-unbounded")
      ).toHaveLength(0);
      expect(
        sitesIn(tpl("e.timestamp >= fs.created_at"), "events-unbounded")
      ).toHaveLength(1);
      expect(
        sitesIn(
          tpl("e.timestamp >= ${focusSessions.createdAt}"),
          "events-unbounded"
        )
      ).toHaveLength(1);
      expect(
        sitesIn(
          `${IMPORTS}await db.execute(drizzleSql\`DELETE FROM events WHERE subject_id = \${id}\`);`,
          "events-unbounded"
        )
      ).toHaveLength(0);
    });
  });

  describe("events-unbounded: the clock in every form (backend#2251 review)", () => {
    const tpl = (bound: string) =>
      `${IMPORTS}const p = drizzleSql\`EXISTS (SELECT 1 FROM events e WHERE e.subject_id = \${id} AND ${bound})\`;`;
    const chain = (bound: string) =>
      `${IMPORTS}await db.select({ s: events.id }).from(events).where(and(eq(events.subjectId, id), ${bound}));`;
    const at = (src: string) => sitesIn(src, "events-unbounded");

    // Each of these read the clock, so TimescaleDB plans every chunk. Under
    // the detector of main 2a68a20b every one of them was counted as bounded.
    const CLOCK_FORMS = [
      // 1. the reversed form
      "now() - interval '1 day' < e.timestamp",
      "(now() - interval '1 day') <= e.timestamp",
      "date_trunc('day', now()) <= e.timestamp",
      // 2. nested parentheses
      "e.timestamp >= ((now() - interval '1 day'))",
      "e.timestamp >= (((now()) - interval '1 day'))",
      // 3. a clock inside a function, or the quoted spelling
      "e.timestamp >= date_trunc('day', now())",
      "e.timestamp >= date_trunc('day', now() AT TIME ZONE 'UTC') - interval '2 day'",
      "e.timestamp >= greatest(now() - interval '1 day', ${floor})",
      "e.timestamp >= greatest(${floor}, now() - interval '1 day')",
      "e.timestamp >= coalesce(${since}, now())",
      "e.timestamp >= 'now'::timestamptz - interval '1 day'",
      "e.timestamp >= ('now'::timestamptz - interval '1 day')",
      // the other quoted special values the clock pattern lists
      "e.timestamp >= 'today'::date",
      "e.timestamp >= date_trunc('day', 'tomorrow'::timestamptz)",
      "'yesterday'::timestamptz <= e.timestamp",
    ];
    it.each(CLOCK_FORMS)("flags a clock bound: %s", (bound) => {
      expect(at(tpl(bound)), bound).toHaveLength(1);
    });

    it("flags every clock spelling, bare or wrapped", () => {
      for (const clock of [
        "now()",
        "current_timestamp",
        "CURRENT_TIMESTAMP(3)",
        "localtimestamp",
        "clock_timestamp()",
        "statement_timestamp()",
        "transaction_timestamp()",
        "current_date",
      ]) {
        expect(at(tpl(`e.timestamp >= ${clock}`)), clock).toHaveLength(1);
        expect(
          at(tpl(`e.timestamp >= date_trunc('day', ${clock})`)),
          clock
        ).toHaveLength(1);
        expect(at(tpl(`${clock} <= e.timestamp`)), clock).toHaveLength(1);
      }
    });

    it("flags a quoted 'now' bound written in a drizzle chain", () => {
      expect(
        at(
          chain(
            "drizzleSql`timestamp >= 'now'::timestamptz - interval '1 day'`"
          )
        )
      ).toHaveLength(1);
    });

    it("does NOT flag a constant bound, in any of those shapes", () => {
      for (const bound of [
        "e.timestamp >= ${since}",
        "${since} <= e.timestamp",
        "${since} < e.timestamp",
        "(${since}) <= e.timestamp",
        "e.timestamp >= ((${since}))",
        "e.timestamp >= date_trunc('day', ${since}::timestamptz)",
        "e.timestamp >= date_trunc('day', '2026-01-01'::timestamptz)",
        "e.timestamp >= greatest(${a}, ${b})",
        "date_trunc('day', ${since}) <= e.timestamp",
        // the clock on ANOTHER clause is not the bound's operand
        "e.timestamp >= ${since} AND e.created_at < now()",
        "now() > e.created_at AND e.timestamp >= ${since}",
      ])
        expect(at(tpl(bound)), bound).toHaveLength(0);
      expect(at(chain("gte(events.timestamp, since)"))).toHaveLength(0);
      expect(
        at(chain("drizzleSql`timestamp >= '2026-01-01'::timestamptz`"))
      ).toHaveLength(0);
    });

    // The blind spots read-patterns.mjs's header lists, pinned as they are
    // today: each one reads the clock, yet is counted as bounded. Closing one
    // turns its line red here: then move it out of the header's "does NOT
    // see" list and into CLOCK_FORMS.
    it("the stated blind spots are still counted as bounded (header (a), (b), (c), OR)", () => {
      const blind: Array<[string, string]> = [
        [
          "(a) a clock in a drizzle chain",
          chain("gte(events.timestamp, drizzleSql`now() - interval '1 day'`)"),
        ],
        [
          "(a) a clock in a chained template",
          chain("drizzleSql`${events.timestamp} >= now() - interval '1 day'`"),
        ],
        [
          "(b) a clock held in a TS variable",
          `${IMPORTS}const cutoff = drizzleSql\`now() - interval '1 day'\`;\nconst p = drizzleSql\`EXISTS (SELECT 1 FROM events e WHERE e.subject_id = \${id} AND e.timestamp >= \${cutoff})\`;`,
        ],
        [
          "(c) pg_catalog.now()",
          tpl("e.timestamp >= pg_catalog.now() - interval '1 day'"),
        ],
        [
          "(c) CAST('now' AS timestamptz)",
          tpl("e.timestamp >= CAST('now' AS timestamptz) - interval '1 day'"),
        ],
        [
          "a constant bound on one side of OR",
          tpl("(e.timestamp >= ${since} OR e.type = 'x')"),
        ],
      ];
      for (const [name, src] of blind) expect(at(src), name).toHaveLength(0);
    });

    it("does NOT flag now() on a column that is not the events hypertable", () => {
      const other = (where: string) =>
        `${IMPORTS}const p = drizzleSql\`SELECT 1 FROM focus_sessions fs WHERE ${where}\`;`;
      for (const where of [
        "fs.created_at >= now() - interval '1 day'",
        "now() - interval '1 day' < fs.created_at",
        "fs.created_at >= date_trunc('day', now())",
        "fs.timestamp >= ((now() - interval '1 day'))",
      ])
        expect(at(other(where)), where).toHaveLength(0);
    });

    it("flags a clock hidden in a CASE branch, in both directions", () => {
      for (const bound of [
        "e.timestamp >= CASE WHEN ${x} THEN ${a} ELSE now() END",
        "e.timestamp >= CASE WHEN ${x} THEN now() ELSE ${a} END",
        "e.timestamp >= CASE WHEN ${x} THEN ${a} ELSE (CASE WHEN ${y} THEN ${b} ELSE now() END) END",
        "CASE WHEN ${x} THEN ${a} ELSE now() END <= e.timestamp",
        "CASE WHEN ${x} THEN now() ELSE ${a} END < e.timestamp",
      ])
        expect(at(tpl(bound)), bound).toHaveLength(1);
      // a CASE of constants, with a clock on ANOTHER clause, is a bound
      for (const bound of [
        "e.timestamp >= CASE WHEN ${x} THEN ${a} ELSE ${b} END AND e.created_at < now()",
        "CASE WHEN ${x} THEN ${a} ELSE ${b} END <= e.timestamp",
      ])
        expect(at(tpl(bound)), bound).toHaveLength(0);
    });

    it("an apostrophe or a now() inside a SQL comment changes nothing", () => {
      const sql = (body: string) =>
        `${IMPORTS}const p = drizzleSql\`SELECT 1 FROM events e WHERE e.subject_id = \${id}\n AND ${body}\`;`;
      for (const body of [
        // quote parity: the apostrophe must not swallow the later now()
        "e.timestamp >= ${since} -- don't widen\n AND e.created_at < now()",
        "e.timestamp >= ${since} /* don't */ AND e.created_at < now()",
        // a comment that names the old clock bound
        "e.timestamp >= ${since} -- was now() - interval '1 day'",
        "e.timestamp >= ${since} /* was now() */",
        "e.timestamp >= /* was now() */ ${since}",
        // the reverse direction
        "e.created_at < now() AND -- don't\n ${since} <= e.timestamp",
        "e.created_at < now() AND /* don't */ ${since} <= e.timestamp",
        "-- now() was here\n ${since} <= e.timestamp",
      ])
        expect(at(sql(body)), body).toHaveLength(0);
      // a comment does not hide a real clock bound
      for (const body of [
        "e.timestamp >= now() -- ok\n - interval '1 day'",
        "e.timestamp >= /* c */ now() - interval '1 day'",
        "now() /* don't */ - interval '1 day' < e.timestamp",
      ])
        expect(at(sql(body)), body).toHaveLength(1);
    });

    it("a constant bound ends at GROUP / ORDER / LIMIT / HAVING", () => {
      for (const tail of [
        "GROUP BY date_trunc('day', now())",
        "ORDER BY now()",
        "LIMIT greatest(1, extract(epoch from now())::int)",
        "GROUP BY 1 HAVING max(e.created_at) < now()",
      ])
        expect(
          at(
            `${IMPORTS}const p = drizzleSql\`SELECT 1 FROM events e WHERE e.subject_id = \${id} AND e.timestamp >= \${since} ${tail}\`;`
          ),
          tail
        ).toHaveLength(0);
    });

    it("sees the genuine site the old detector missed (summarizeAgentRuns' nested date_trunc bound)", () => {
      const src = `${IMPORTS}const q = \`
        SELECT 1 FROM events
        WHERE type = 'x' AND user_id = $1
          AND timestamp >= ((date_trunc('day', now() AT TIME ZONE 'UTC')
                             - make_interval(days => $2::int - 1)) AT TIME ZONE 'UTC')\${wsClause}
        GROUP BY 1\`;`;
      expect(at(src)).toHaveLength(1);
    });
  });

  describe("key-cast-to-text", () => {
    it("flags backend#1341's ended-run probe (the code it replaced)", () => {
      const before = `${IMPORTS}
const ended = drizzleSql\`EXISTS (
  SELECT 1 FROM automation_runs ar
  WHERE ar.id::text = \${focusSessions.metadata} ->> 'automationRunId'
)\`;`;
      expect(sitesIn(before, "key-cast-to-text")).toHaveLength(1);
    });

    it("passes backend#1341's uuidFromTextSql probe (the fix)", () => {
      const after = `${IMPORTS}
const ended = drizzleSql\`EXISTS (
  SELECT 1 FROM automation_runs ar
  WHERE ar.id = \${uuidFromTextSql(drizzleSql\`\${focusSessions.metadata} ->> 'automationRunId'\`)}
)\`;`;
      expect(sitesIn(after, "key-cast-to-text")).toHaveLength(0);
    });

    it("a key compared with a VALUE is flagged; with a COLUMN it is a join-order choice", () => {
      const one = (sqlText: string) =>
        sitesIn(
          `${IMPORTS}const p = drizzleSql\`${sqlText}\`;`,
          "key-cast-to-text"
        ).length;
      expect(one("${secrets.id}::text = ${input.connectionId}")).toBe(1);
      expect(one("x.r->>'viewId' = v.id::text")).toBe(1);
      expect(one("CAST(v.id AS text) = x.r->>'viewId'")).toBe(1);
      expect(one("${focusSessions.id}::text IN (SELECT 1)")).toBe(1);
      expect(one("l.from_id = s.id::text")).toBe(0);
      expect(one("${links.fromId} = ${focusSessions.id}::text")).toBe(0);
      expect(one("p.id::text = b.subject_id")).toBe(0);
      expect(one("SELECT ar.id::text AS run_id FROM automation_runs ar")).toBe(
        0
      );
    });

    it("sees the eq(sql`pk::text`, …) builder form", () => {
      expect(
        sitesIn(
          `${IMPORTS}q.leftJoin(automationRuns, eq(drizzleSql\`\${automationRuns.id}::text\`, drizzleSql\`\${focusSessions.metadata}->>'automationRunId'\`));`,
          "key-cast-to-text"
        )
      ).toHaveLength(1);
    });

    // 22 Dec 2026: `.from(links).innerJoin(focusSessions, <pk::text = link
    // column>)` probes the JOINED table by a cast key, a scan of every session
    // per probe (the parent-session read: 43 ms, 0.1 ms as a key probe).
    it("flags a join that probes focus_sessions by its key cast to text", () => {
      const n = (code: string) =>
        sitesIn(`${IMPORTS}${code}`, "key-cast-to-text").length;
      expect(
        n(
          "q.from(links).innerJoin(focusSessions, eq(drizzleSql`${focusSessions.id}::text`, links.fromId));"
        )
      ).toBe(1);
      expect(
        n(
          "q.from(links).innerJoin(focusSessions, drizzleSql`${links.fromId} = ${focusSessions.id}::text`);"
        )
      ).toBe(1);
      // The condition written in a `const`, resolved in its own scope: a
      // fixed `join` in another function does not hide the bad one.
      expect(
        n(`function a() {
  const join = eq(focusSessions.id, uuidFromTextSql(drizzleSql\`\${links.fromId}\`));
  return q.from(links).innerJoin(focusSessions, join);
}
function b() {
  const join = eq(drizzleSql\`\${focusSessions.id}::text\`, links.toId);
  return q.from(links).innerJoin(focusSessions, join);
}`)
      ).toBe(1);
      expect(
        n(
          "const u = drizzleSql`SELECT 1 FROM ${links} JOIN ${focusSessions} ON ${focusSessions.id}::text = ${links.fromId} WHERE 1 = 1`;"
        )
      ).toBe(1);
    });

    it("passes the key-probe fix and a cast on the DRIVING table", () => {
      const n = (code: string) =>
        sitesIn(`${IMPORTS}${code}`, "key-cast-to-text").length;
      expect(
        n(
          "q.from(links).innerJoin(focusSessions, eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`)));"
        )
      ).toBe(0);
      expect(
        n(
          "const u = drizzleSql`SELECT 1 FROM ${links} JOIN ${focusSessions} ON ${focusSessions.id} = ${uuidFromTextSql(drizzleSql`${links.fromId}`)}`;"
        )
      ).toBe(0);
      // `links` is probed by its own (from_type, from_id) index here.
      expect(
        n(
          "q.from(focusSessions).innerJoin(links, eq(links.fromId, drizzleSql`${focusSessions.id}::text`));"
        )
      ).toBe(0);
    });

    // Scope, measured: only focus_sessions (JOINED_KEY_CAST_TABLES). The same
    // join into a small table (tools, skills, …) is not reported.
    it("does not report a joined-key cast on a table outside the scope", () => {
      expect(
        sitesIn(
          `${IMPORTS}q.from(links).innerJoin(tools, eq(drizzleSql\`\${tools.id}::text\`, links.toId));`,
          "key-cast-to-text"
        )
      ).toHaveLength(0);
    });
  });

  describe("proposal-data-whole", () => {
    it("flags backend#1345's list read of the whole data (the code it replaced)", () => {
      const before = `${IMPORTS}
await db
  .select({ status: proposals.status, data: proposals.data })
  .from(proposals)
  .where(and(eq(proposals.userId, u), inArray(proposals.status, s)));`;
      expect(sitesIn(before, "proposal-data-whole")).toHaveLength(1);
    });

    it("passes backend#1345's projection of one key (the fix)", () => {
      const after = `${IMPORTS}
await db
  .select({
    status: proposals.status,
    data: drizzleSql<unknown>\`jsonb_build_object('dispositions', \${proposals.data} -> 'dispositions')\`,
  })
  .from(proposals)
  .where(and(eq(proposals.userId, u), inArray(proposals.status, s)));`;
      expect(sitesIn(after, "proposal-data-whole")).toHaveLength(0);
    });

    it("a single-row read and a write's returning are not list reads", () => {
      const n = (src: string) =>
        sitesIn(`${IMPORTS}${src}`, "proposal-data-whole").length;
      expect(
        n(
          "await db.select({ data: proposals.data }).from(proposals).where(eq(proposals.id, id));"
        )
      ).toBe(0);
      expect(
        n(
          "await db.select({ data: proposals.data }).from(proposals).where(eq(proposals.sessionId, s)).limit(1);"
        )
      ).toBe(0);
      expect(
        n(
          "await db.update(proposals).set({ status: s }).returning({ id: proposals.id, data: proposals.data });"
        )
      ).toBe(0);
      expect(
        n(
          "await db.query.proposals.findFirst({ where: eq(proposals.id, id) });"
        )
      ).toBe(0);
    });

    it("sees select(), a join, a same-file column object and the relational API", () => {
      const n = (src: string) =>
        sitesIn(`${IMPORTS}${src}`, "proposal-data-whole").length;
      expect(
        n(
          "await db.select().from(proposals).where(eq(proposals.status, 'pending'));"
        )
      ).toBe(1);
      expect(
        n(
          "await db.select({ id: focusSessions.id, data: proposals.data }).from(focusSessions).innerJoin(proposals, eq(proposals.sessionId, focusSessions.id));"
        )
      ).toBe(1);
      expect(
        n(
          "const COLS = { id: proposals.id, data: proposals.data } as const;\nawait db.select(COLS).from(proposals).where(eq(proposals.status, s));"
        )
      ).toBe(1);
      expect(n("await db.query.proposals.findMany({ where: w });")).toBe(1);
      expect(
        n(
          "await db.query.proposals.findMany({ columns: { id: true, data: true } });"
        )
      ).toBe(1);
      expect(
        n(
          "await db.query.proposals.findMany({ columns: { id: true, status: true } });"
        )
      ).toBe(0);
      expect(
        n("await db.query.proposals.findMany({ columns: { data: false } });")
      ).toBe(0);
    });
  });

  describe("document-working-state", () => {
    const n = (src: string) =>
      sitesIn(`${IMPORTS}${src}`, "document-working-state").length;

    it("flags a whole-row read: select(), a whole-table property, getTableColumns, the relational API", () => {
      expect(
        n(
          "await db.select().from(documents).where(eq(documents.id, id)).limit(1);"
        )
      ).toBe(1);
      expect(
        n(
          "await db.select().from(focusSessions).innerJoin(documents, eq(documents.id, focusSessions.id));"
        )
      ).toBe(1);
      expect(n("await db.select({ doc: documents }).from(documents);")).toBe(1);
      expect(
        n(
          "await db.select({ ...getTableColumns(documents), n: x }).from(documents);"
        )
      ).toBe(1);
      expect(
        n(
          "await db.query.documents.findFirst({ where: eq(documents.id, id) });"
        )
      ).toBe(1);
      expect(
        n(
          "await db.query.documents.findMany({ columns: { id: true, workingState: true } });"
        )
      ).toBe(1);
      expect(
        n(
          "await db.update(documents).set({ title: t }).where(eq(documents.id, id)).returning();"
        )
      ).toBe(1);
      expect(
        sitesIn(
          "await client.query(`SELECT * FROM documents WHERE id = $1`, [id]);",
          "document-working-state"
        )
      ).toHaveLength(1);
    });

    it("passes a named column list, the shared read columns, and a column left out", () => {
      expect(
        n(
          "await db.select({ id: documents.id, title: documents.title }).from(documents);"
        )
      ).toBe(0);
      expect(n("await db.select(documentReadColumns).from(documents);")).toBe(
        0
      );
      expect(
        n(
          "const COLS = { id: documents.id } as const;\nawait db.select(COLS).from(documents);"
        )
      ).toBe(0);
      expect(
        n(
          "await db.query.documents.findFirst({ where: w, columns: { workingState: false } });"
        )
      ).toBe(0);
      expect(
        n(
          "await db.query.documents.findFirst({ where: w, columns: { id: true, title: true } });"
        )
      ).toBe(0);
      expect(
        n(
          "await db.update(documents).set({ title: t }).returning(documentReadColumns);"
        )
      ).toBe(0);
      // A new row has no live state: an insert's returning is not a read of it.
      expect(n("await db.insert(documents).values(v).returning();")).toBe(0);
      // Another table is not documents.
      expect(
        n(
          "await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);"
        )
      ).toBe(0);
    });

    it("a marker justifies the room load that needs the value", () => {
      const r = findReadPatternSites(
        "fixture.ts",
        `${IMPORTS}
// read-guard: the room load reads the saved Y.Doc
const doc = await db.query.documents.findFirst({ where: w });`
      );
      expect(r.sites).toMatchObject([
        { pattern: "document-working-state", justified: true },
      ]);
    });
  });

  describe("subquery-unqualified-column", () => {
    // backend#1791's handedAt, as it was: a const used as a field of a
    // single-table select of focus_sessions.
    const BEFORE_1791 = `${IMPORTS}
const handedAt = drizzleSql<Date | string | null>\`greatest(
  (SELECT (pr.holder ->> 'assignedAt')::timestamptz FROM playbook_runs pr
    WHERE pr.session_id = \${focusSessions.id}
    ORDER BY pr.started_at DESC NULLS LAST LIMIT 1),
  (SELECT max(cm.created_at) FROM channel_members cm
    WHERE cm.channel_id = \${focusSessions.channelId}),
  coalesce(\${focusSessions.startedAt}, \${focusSessions.createdAt}))\`;
const rows = await database
  .select({ id: focusSessions.id, handedAt })
  .from(focusSessions)
  .where(inArray(focusSessions.id, ids));`;

    it("flags backend#1791's handedAt (the code it replaced), not the column outside a subquery", () => {
      const sites = sitesIn(BEFORE_1791, "subquery-unqualified-column");
      expect(sites.map((s) => s.what)).toEqual([
        expect.stringContaining("${focusSessions.id}"),
        expect.stringContaining("${focusSessions.channelId}"),
      ]);
      // Reported on the line the template starts on, where a marker can sit.
      expect(new Set(sites.map((s) => s.line))).toEqual(new Set([5]));
    });

    it("passes backend#1791's qualified spellings (the fix)", () => {
      const outerFn = BEFORE_1791.replace(
        "const handedAt",
        "const outer = (c: { name: string }) => drizzleSql`${focusSessions}.${drizzleSql.identifier(c.name)}`;\nconst handedAt"
      )
        .replace("= ${focusSessions.id}", "= ${outer(focusSessions.id)}")
        .replace(
          "= ${focusSessions.channelId}",
          "= ${outer(focusSessions.channelId)}"
        );
      expect(outerFn).not.toBe(BEFORE_1791);
      expect(sitesIn(outerFn, "subquery-unqualified-column")).toHaveLength(0);
      const inline = `${IMPORTS}
await db.select({
  onThings: drizzleSql<string[]>\`ARRAY(SELECT x FROM unnest(\${ids}::text[]) AS x
    WHERE EXISTS (SELECT 1 FROM \${links} bl
      WHERE bl.from_id = \${focusSessions}.\${drizzleSql.identifier(focusSessions.id.name)}::text
        AND bl.to_id = "focus_sessions"."subject_entity_id"))\`,
}).from(focusSessions);`;
      expect(sitesIn(inline, "subquery-unqualified-column")).toHaveLength(0);
      // The same read with the bare placeholder is the owed-outputs bug.
      const bare = inline.replace(
        "${focusSessions}.${drizzleSql.identifier(focusSessions.id.name)}",
        "${focusSessions.id}"
      );
      expect(bare).not.toBe(inline);
      expect(sitesIn(bare, "subquery-unqualified-column")).toHaveLength(1);
    });

    it("a join keeps columns qualified; a nested template keeps its own columns qualified", () => {
      const joined = BEFORE_1791.replace(
        ".from(focusSessions)",
        ".from(focusSessions).leftJoin(projects, eq(projects.id, focusSessions.projectId))"
      );
      expect(joined).not.toBe(BEFORE_1791);
      expect(sitesIn(joined, "subquery-unqualified-column")).toHaveLength(0);
      const nested = `${IMPORTS}
const cond = drizzleSql\`pr.session_id = \${focusSessions.id}\`;
await db.select({
  run: drizzleSql\`(SELECT pr.id FROM playbook_runs pr WHERE \${cond} LIMIT 1)\`,
}).from(focusSessions);`;
      expect(sitesIn(nested, "subquery-unqualified-column")).toHaveLength(0);
    });

    it("a subquery over a function or a derived table names its own columns: not reported", () => {
      const fn = `${IMPORTS}
await db.select({
  stage: drizzleSql<string>\`(select s ->> 'name' from jsonb_array_elements(\${focusSessions.stages}) s
    where s ->> 'key' = \${focusSessions.currentStage} limit 1)\`,
  move: drizzleSql\`(select m from (select \${focusSessions.metadata} -> 'move' as m) as mv)\`,
}).from(focusSessions);`;
      expect(sitesIn(fn, "subquery-unqualified-column")).toHaveLength(0);
      // The same column over a TABLE is reported.
      const table = fn.replace(
        "from jsonb_array_elements(${focusSessions.stages}) s",
        "from playbooks s"
      );
      expect(table).not.toBe(fn);
      expect(sitesIn(table, "subquery-unqualified-column")).toHaveLength(1);
    });

    it("sees .as(), .mapWith(), a const field object and a write's returning", () => {
      const sub =
        "(SELECT count(*) FROM ${links} l WHERE l.from_id = ${focusSessions.id}::text)";
      const forms = [
        `await db.select({ n: drizzleSql<number>\`${sub}\`.mapWith(Number) }).from(focusSessions);`,
        `await db.select({ n: drizzleSql\`${sub}\`.as("n") }).from(focusSessions);`,
        `const fields = { n: drizzleSql\`${sub}\` } as const;\nawait db.select(fields).from(focusSessions);`,
        `await db.update(focusSessions).set({ title: t }).where(eq(focusSessions.id, id)).returning({ n: drizzleSql\`${sub}\` });`,
      ];
      for (const f of forms)
        expect(
          sitesIn(`${IMPORTS}${f}`, "subquery-unqualified-column"),
          f
        ).toHaveLength(1);
      // An update with a FROM is multi-table: drizzle keeps the qualifier.
      expect(
        sitesIn(
          `${IMPORTS}await db.update(focusSessions).set({ title: t }).from(projects).returning({ n: drizzleSql\`${sub}\` });`,
          "subquery-unqualified-column"
        )
      ).toHaveLength(0);
    });

    it("a marker above the template justifies it", () => {
      const marked = BEFORE_1791.replace(
        "const handedAt",
        "// read-guard: neither inner table has these columns\nconst handedAt"
      );
      const r = findReadPatternSites("fixture.ts", marked);
      expect(
        r.sites.filter((s) => s.pattern === "subquery-unqualified-column")
      ).toMatchObject([{ justified: true }, { justified: true }]);
      expect(r.unusedMarkers).toHaveLength(0);
    });
  });

  describe("the read-guard marker", () => {
    it("justifies the site it sits on or above; an empty or orphan marker is reported", () => {
      const src = `${IMPORTS}
await db
  .select({
    // The review card renders every change in the payload.
    // read-guard: renders the whole payload, one page of 20
    data: proposals.data,
  })
  .from(proposals)
  .where(eq(proposals.status, s));
// read-guard:
const a = 1;

// read-guard: nothing here
const b = 2;`;
      const r = findReadPatternSites("fixture.ts", src);
      expect(r.sites).toHaveLength(1);
      expect(r.sites[0]).toMatchObject({
        pattern: "proposal-data-whole",
        justified: true,
        reason: "renders the whole payload, one page of 20",
      });
      expect(r.emptyMarkers).toHaveLength(1);
      expect(r.unusedMarkers).toHaveLength(1);
    });

    it("a marker separated from the site by code does not justify it", () => {
      const src = `${IMPORTS}
// read-guard: far away
const x = 1;
await db.select().from(events).where(eq(events.id, id));`;
      const r = findReadPatternSites("fixture.ts", src);
      expect(r.sites).toMatchObject([{ justified: false }]);
      expect(r.unusedMarkers).toHaveLength(1);
    });
  });
});

// ── the real tree ───────────────────────────────────────────────────────────
const files = listScannedFiles(REPO);
const scan = scanReadPatterns(files, keyOf);
const allowlist = JSON.parse(readFileSync(ALLOWLIST, "utf8")) as Allowlist;

/**
 * Each wave fix, on the REAL file: today it holds no site, and undoing the fix
 * in memory makes the scan see one. This is the seam test that the scanned
 * set, the pre-check and the detector all still reach the code that was fixed.
 */
const FIXED: Array<{
  pattern: ReadPattern;
  file: string;
  fixed: string;
  regressed: string;
}> = [
  {
    pattern: "events-unbounded",
    file: "packages/jobs/src/utils/playbook-scorecard.ts",
    fixed: "gte(events.timestamp, since)",
    regressed: "undefined",
  },
  {
    pattern: "key-cast-to-text",
    file: "packages/api/src/services/focus-sessions/session-lifecycle-sweep.ts",
    fixed:
      "ar.id = ${uuidFromTextSql(drizzleSql`${focusSessions.metadata} ->> 'automationRunId'`)}",
    regressed: "ar.id::text = ${focusSessions.metadata} ->> 'automationRunId'",
  },
  {
    // The packet's session edges probed the session key cast to text: a seq
    // scan of every session per page (MEASURED 13 Dec 2026, founder's pod:
    // 124,720 calls at 124 ms, 5.2% of all statement time; 3 ms as a probe).
    pattern: "key-cast-to-text",
    file: "packages/api/src/services/focus-sessions/session-path-sections.ts",
    fixed: "eq(focusSessions.id, uuidFromTextSql(drizzleSql`${other}`))",
    regressed: "eq(drizzleSql`${focusSessions.id}::text`, other)",
  },
  {
    pattern: "key-cast-to-text",
    file: "packages/api/src/services/runs/run-blocked-ask.ts",
    fixed: "ar.id = ${uuidFromTextSql(drizzleSql`${m} ->> 'automationRunId'`)}",
    regressed: "ar.id::text = ${m} ->> 'automationRunId'",
  },
  {
    pattern: "key-cast-to-text",
    file: "packages/api/src/services/focus-sessions/session-interactions.ts",
    // The triggering events are probed by the ids the runs named (a value
    // list, no cast); the run itself is still probed through its key.
    fixed: "eq(automationRuns.id, uuidFromTextSql(runIdText))",
    regressed: "eq(drizzleSql`${automationRuns.id}::text`, runIdText)",
  },
  {
    pattern: "proposal-data-whole",
    file: "packages/api/src/services/diagnose/review-queue.ts",
    fixed:
      "drizzleSql<unknown>`jsonb_build_object('dispositions', ${proposals.data} -> 'dispositions')`",
    regressed: "proposals.data",
  },
  {
    pattern: "proposal-data-whole",
    file: "packages/api/src/services/intake/quality-by-prompt-version.ts",
    fixed:
      "drizzleSql<unknown>`jsonb_build_object('dispositions', ${proposals.data} -> 'dispositions')`",
    regressed: "proposals.data",
  },
  {
    pattern: "document-working-state",
    file: "packages/jobs/src/workers/snapshot-worker.ts",
    fixed: "columns: { workingState: false },",
    regressed: "",
  },
  {
    pattern: "document-working-state",
    file: "packages/api/src/routers/file-upload.ts",
    fixed: ".select(documentReadColumns)",
    regressed: ".select()",
  },
  {
    pattern: "document-working-state",
    file: "packages/database/src/repositories/document-repository.ts",
    // The update's; the create returns the same columns (0618) and is no site.
    fixed:
      ".where(and(eq(documents.id, id), eq(documents.userId, userId)))\n      .returning(documentReadColumns)",
    regressed:
      ".where(and(eq(documents.id, id), eq(documents.userId, userId)))\n      .returning()",
  },
  {
    pattern: "document-working-state",
    file: "packages/search/src/services/indexing-service.ts",
    fixed: "columns: { workingState: false },",
    regressed: "",
  },
  // nobody-running.ts was pinned here (backend#1791) until backend#1867 took
  // its selected `handedAt` subqueries out: the field is now
  // `sessionHandedAtSql` (@synap/database utils/session-started-by.ts), built
  // in another module, which the scan does not see (header "Not seen"); it
  // names the session's columns qualified (`focusSessionColumnSql`). No
  // selected subquery is left in nobody-running.ts to pin.
  {
    pattern: "subquery-unqualified-column",
    file: "packages/api/src/services/focus-sessions/owed-outputs.ts",
    fixed:
      "bl.from_id = ${focusSessions}.${drizzleSql.identifier(focusSessions.id.name)}::text",
    regressed: "bl.from_id = ${focusSessions.id}::text",
  },
];

/** One real offender per pattern the scan must keep seeing (fix it: pin another). */
const KNOWN_POSITIVE: Record<ReadPattern, string> = {
  // event-repository.ts was the pin until the events read door (batch B1) moved
  // its readers; hold-resume.ts is the last batch's (E), so it stays.
  "events-unbounded": "packages/jobs/src/workers/hold-resume.ts",
  // session-interactions.ts was the pin until backend#1381 fixed it (now in FIXED).
  "key-cast-to-text":
    "packages/api/src/services/diagnose/automation-dispatch.ts",
  "proposal-data-whole":
    "packages/database/src/repositories/proposal-repository.ts",
  // The room load is the one justified reader of `working_state` (a marker).
  "document-working-state": "packages/realtime/src/yjs-server.ts",
  // Correct by luck: focus_sessions has no `session_id` (allowlisted with
  // why). expire-lapsed-proposals.ts was the pin until its Later read became
  // a join (fix/access-refusals-lifetime).
  "subquery-unqualified-column":
    "packages/jobs/src/utils/automation-parent-settle.ts",
};

describe("read-patterns: the scan reaches the tree (non-vacuity)", () => {
  it("scans a plausible number of files, tests excluded", () => {
    // 3,223 files on 2026-11-27 (main ac1ba6f0).
    expect(files.length).toBeGreaterThan(2500);
    const keys = files.map(keyOf);
    expect(keys).toEqual(
      expect.arrayContaining([
        "apps/api/src/index.ts",
        "packages/api/src/index.ts",
        ...FIXED.map((f) => f.file),
        ...Object.values(KNOWN_POSITIVE),
      ])
    );
    expect(keys.some((k) => /\.test\.tsx?$|__tests__\//.test(k))).toBe(false);
  });

  it.each(FIXED)(
    "$file: the $pattern fix holds no site, and undoing it in memory makes one",
    ({ pattern, file, fixed, regressed }) => {
      const text = readFileSync(join(REPO, file), "utf8");
      expect(text, `${file} no longer holds the fix text: re-pin`).toContain(
        fixed
      );
      const now = findReadPatternSites(file, text).sites.filter(
        (s) => s.pattern === pattern
      );
      expect(now).toHaveLength(0);
      const undone = text.replace(fixed, regressed);
      expect(undone).not.toBe(text);
      expect(mayHoldSite(undone)).toBe(true);
      const after = findReadPatternSites(file, undone).sites.filter(
        (s) => s.pattern === pattern
      );
      expect(after.length).toBeGreaterThanOrEqual(1);
    }
  );

  it.each(PATTERNS)("still sees the pinned real %s offender", (pattern) => {
    const file = KNOWN_POSITIVE[pattern];
    const text = readFileSync(join(REPO, file), "utf8");
    expect(mayHoldSite(text)).toBe(true);
    expect(
      findReadPatternSites(file, text).sites.filter(
        (s) => s.pattern === pattern
      ).length
    ).toBeGreaterThanOrEqual(1);
    const marked = scan.justified.filter(
      (j) => j.startsWith(`${file}:`) && j.includes(`[${pattern}]`)
    ).length;
    expect((scan.counts[pattern][file] ?? 0) + marked).toBeGreaterThanOrEqual(
      1
    );
  });
});

// ── the ratchet, one test per pattern so a red names its pattern ───────────
describe("read-patterns: no new slow read (per-file ratchet)", () => {
  it("only a rise is red; a drop or a gone file is a warning", () => {
    const listed = { "a.ts": { count: 2 }, "b.ts": { count: 1 } };
    // Two PRs each removed a site of a.ts and the last of b.ts: never red.
    expect(ratchet(listed, { "a.ts": 1 })).toEqual({
      red: [],
      warn: [
        expect.stringMatching(/^FEWER a\.ts/),
        expect.stringMatching(/^GONE b\.ts/),
      ],
    });
    expect(ratchet(listed, { "a.ts": 2, "b.ts": 1 })).toEqual({
      red: [],
      warn: [],
    });
    const rose = ratchet(listed, { "a.ts": 3, "c.ts": 1 });
    expect(rose.red).toEqual([
      expect.stringMatching(/^NEW a\.ts: 3 site/),
      expect.stringMatching(/^NEW c\.ts: 1 site/),
    ]);
  });

  it.each(PATTERNS)("%s: no file is above its allowlisted count", (pattern) => {
    const { red, warn } = ratchet(
      allowlist.patterns[pattern],
      scan.counts[pattern]
    );
    if (warn.length)
      console.warn(`read-patterns ${pattern}:\n  ${warn.join("\n  ")}`);
    expect(red, red.join("\n")).toEqual([]);
  });

  // An entry with no `reason` is debt nobody has reviewed yet; a reviewed one
  // says why in a non-empty `reason`.
  // Rule read-performance (13 Dec 2026): an entry is debt with a price, so it
  // says what it cost on a live pod (measured) and when to look again
  // (reviewBy). A past reviewBy is a printed warning, never red: a date
  // check that turns red by itself is a time bomb.
  it("every allowlist entry is a positive count with a reason, its measured live cost and a review date", () => {
    const bad: string[] = [];
    const due: string[] = [];
    const isoDate = /^\d{4}-\d{2}-\d{2}$/;
    const num = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0;
    for (const pattern of PATTERNS) {
      expect(allowlist.patterns[pattern], pattern).toBeDefined();
      for (const [file, e] of Object.entries(allowlist.patterns[pattern])) {
        const m = e.measured as Partial<Record<string, unknown>> | undefined;
        const measuredOk =
          !!m &&
          typeof m.window === "string" &&
          /^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(m.window) &&
          (m.seen === false ||
            (m.seen === true &&
              num(m.calls) &&
              num(m.meanMs) &&
              num(m.totalS) &&
              num(m.sharePct)));
        if (
          !(e.count > 0) ||
          !(typeof e.reason === "string" && e.reason.trim()) ||
          !measuredOk ||
          !(typeof e.reviewBy === "string" && isoDate.test(e.reviewBy))
        )
          bad.push(`${pattern} ${file}`);
        else if (e.reviewBy < new Date().toISOString().slice(0, 10))
          due.push(`${pattern} ${file} (review was due ${e.reviewBy})`);
      }
    }
    if (due.length)
      console.warn(
        `read-patterns: measure these entries again (pg_stat_statements on a live pod) and update measured + reviewBy:\n  ${due.join("\n  ")}`
      );
    expect(Object.keys(allowlist.patterns).sort()).toEqual(
      [...PATTERNS].sort()
    );
    expect(bad).toEqual([]);
  });

  it("every read-guard marker has a reason and justifies a site", () => {
    const totals = PATTERNS.map(
      (p) =>
        `${p}: ${Object.values(scan.counts[p]).reduce((a, b) => a + b, 0)} allowlisted in ${Object.keys(scan.counts[p]).length} file(s)`
    );
    console.log(
      `read-patterns: ${files.length} files scanned; ${totals.join("; ")}; ${scan.justified.length} justified by a marker${scan.justified.length ? ":\n  " + scan.justified.join("\n  ") : ""}`
    );
    expect(scan.emptyMarkers, "a `// read-guard:` with no reason").toEqual([]);
    expect(
      scan.unusedMarkers,
      "a `// read-guard:` that justifies no site (move it onto the site's line or the comment block above it, or delete it)"
    ).toEqual([]);
  });
});
