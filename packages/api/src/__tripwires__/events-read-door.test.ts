/**
 * TRIPWIRE `events-read-door` (per-file ratchet): the `events` log is read
 * through ONE door, `readEvents` (`@synap/database/read-events`), and the
 * files that still read the table directly may only become fewer.
 *
 * WHY. Design "One event log that scales" (revision 2, pod document 4bf699b6,
 * option L1, phase P5; founder, 17-18 Dec 2026): the door makes the time
 * window required, and it is the seam that lets a stream move to its own
 * physical table later (option L2) by changing only the door and the writer.
 * Every direct reader left is a reader L2 would have to edit.
 *
 * WHAT IT SCANS (derived: `listScannedFiles` of `scripts/ci/read-patterns.mjs`,
 * every `.ts`/`.tsx` under `packages/<pkg>/src` and `apps/<app>/src` minus
 * tests, declarations and build output; comments stripped). A file is a
 * DIRECT READER when it holds:
 *   - a drizzle `.from(` / `.innerJoin(` / `.leftJoin(` / `.rightJoin(` /
 *     `.fullJoin(` whose first argument is the `events` table (`events`,
 *     `schema.events`, or the alias of an `events as X` import);
 *   - SQL text `FROM events` / `JOIN events` (`public.events`, `"events"`);
 *   - drizzle's relational API on the table: `query.events.findMany(` /
 *     `.findFirst(` (`db.query.events…`, `tx.query.events…`).
 * The door's own module is not a reader.
 *
 * WHAT IS REQUIRED.
 *   1. No file outside `events-read-door.allowlist.json` reads directly: use
 *      `readEvents`. A new direct reader is RED; never add a file to pass.
 *   2. An allowlisted file that no longer reads directly is a printed
 *      WARNING to remove its entry, never red (two PRs that each move one
 *      reader would otherwise eject each other from the merge queue). The
 *      list never grows past CEILING, its length: lower CEILING with every
 *      entry you remove; raise it only when the detector learns a shape it
 *      could not see before, by the files that shape finds.
 *   3. `EVENTS_EPOCH` (an all-history read) is used only on a line carrying,
 *      or right under a comment carrying, `// read-guard: <reason>`.
 *
 * WHAT IT DOES NOT SEE: a table passed through a variable or a helper
 * argument (`const t = events; db.select().from(t)`,
 * `scopedDb(…).findMany(events)`, a function given `events` to read), the
 * relational API reached through a variable (`const q = db.query;
 * q.events.findMany(…)`), and SQL built by string concatenation.
 */

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listScannedFiles } from "../../../../scripts/ci/read-patterns.mjs";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DOOR_FILE = "packages/database/src/events/read-events.ts";
const ALLOWLIST: { files: string[] } = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "events-read-door.allowlist.json"
    ),
    "utf8"
  )
);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The most files the allowlist may hold: its length (rule 2 above). Raised
 * from 50 to 52 when the detector learned `query.events.find…` (finding
 * 55840672: enrichment-projector.ts, metadata-projector.ts). Lowered to 43
 * when status-groups.ts and interaction-evidence.ts moved off the log, and
 * since then to the value below as more files left it.
 */
const CEILING = 33;

/** Whether a source file reads the `events` table directly. */
function readsEventsDirectly(source: string): boolean {
  const text = stripComments(source, "ts");
  const spellings = ["events", "schema.events"];
  for (const m of text.matchAll(/\bevents\s+as\s+(\w+)/g))
    spellings.push(m[1]!);
  const drizzle = new RegExp(
    String.raw`\.(?:from|innerJoin|leftJoin|rightJoin|fullJoin)\(\s*(?:${spellings
      .map(esc)
      .join("|")})\s*[,)]`
  );
  const rawSql = /\b(?:FROM|JOIN)\s+(?:public\.)?(?:events|"events")(?![\w.])/;
  const relational = /\bquery\s*\.\s*events\s*\.\s*find(?:First|Many)\s*\(/;
  return drizzle.test(text) || rawSql.test(text) || relational.test(text);
}

/** Lines using EVENTS_EPOCH without a `read-guard:` reason on or above them. */
function unguardedEpochLines(source: string): number[] {
  const lines = source.split("\n");
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (!/\bEVENTS_EPOCH\b/.test(line)) return;
    if (
      /^\s*(?:import|export)\b/.test(line) ||
      /^\s*[\w,\s{}]*\bEVENTS_EPOCH,?\s*$/.test(line)
    )
      return; // an import or re-export list, not a use
    const guarded = (l: string) => /read-guard:\s*\S/.test(l);
    if (guarded(line)) return;
    for (let j = i - 1; j >= 0 && /^\s*(\/\/|\*|\/\*)/.test(lines[j]!); j--)
      if (guarded(lines[j]!)) return;
    out.push(i + 1);
  });
  return out;
}

const scanned = listScannedFiles(REPO_ROOT).map((abs) => ({
  rel: relative(REPO_ROOT, abs),
  source: readFileSync(abs, "utf8"),
}));

describe("events-read-door", () => {
  it("scans the repository (not an empty set)", () => {
    expect(scanned.length).toBeGreaterThan(1000);
    expect(scanned.some((f) => f.rel === DOOR_FILE)).toBe(true);
  });

  const direct = scanned
    .filter((f) => f.rel !== DOOR_FILE && readsEventsDirectly(f.source))
    .map((f) => f.rel);
  const allowed = new Set(ALLOWLIST.files);

  it("no new file reads `events` directly (use readEvents)", () => {
    expect(direct.filter((f) => !allowed.has(f))).toEqual([]);
  });

  it("an allowlisted file that moved to the door is only a warning", () => {
    const stale = ALLOWLIST.files.filter((f) => !direct.includes(f));
    if (stale.length)
      console.warn(
        `events-read-door: remove these from events-read-door.allowlist.json (no direct read left):\n  ${stale.join("\n  ")}`
      );
    expect(ALLOWLIST.files.length).toBeLessThanOrEqual(CEILING);
  });

  it("EVENTS_EPOCH is used only under a read-guard reason", () => {
    const bad = scanned.flatMap((f) =>
      unguardedEpochLines(f.source).map((l) => `${f.rel}:${l}`)
    );
    expect(bad).toEqual([]);
  });

  it("the detector sees each direct shape (self-test)", () => {
    expect(readsEventsDirectly("db.select().from(events).where(x)")).toBe(true);
    expect(readsEventsDirectly("db.select().from(schema.events)")).toBe(true);
    expect(
      readsEventsDirectly(
        "import { events as ev } from '@synap/database';\ndb.select().from(ev)"
      )
    ).toBe(true);
    expect(readsEventsDirectly("q.innerJoin(events, eq(a, b))")).toBe(true);
    expect(readsEventsDirectly("sql`SELECT 1 FROM events e WHERE`")).toBe(true);
    expect(readsEventsDirectly('sql`SELECT 1 FROM public."events"`')).toBe(
      true
    );
    expect(
      readsEventsDirectly(
        "readEvents({ since }, (ev) => db.select().from(ev.from).where(ev.where))"
      )
    ).toBe(false);
    expect(readsEventsDirectly("db.select().from(eventOutbox)")).toBe(false);
    expect(
      readsEventsDirectly(
        "const rows = await db.query.events.findMany({ where })"
      )
    ).toBe(true);
    expect(readsEventsDirectly("tx.query.events\n  .findFirst({})")).toBe(true);
    expect(readsEventsDirectly("db.query.eventOutbox.findMany({})")).toBe(
      false
    );
    expect(readsEventsDirectly("// .from(events)\nconst a = 1;")).toBe(false);
    expect(
      unguardedEpochLines("readEvents({ since: EVENTS_EPOCH }, b)")
    ).toEqual([1]);
    expect(
      unguardedEpochLines(
        "// read-guard: the export needs every row\nreadEvents({ since: EVENTS_EPOCH }, b)"
      )
    ).toEqual([]);
  });
});
