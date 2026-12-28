/**
 * REAL-POSTGRES (PGlite) test for migration 0499 — waits (Waits plan W1):
 *   - the migration (twice: idempotent) and the baseline create the table
 *     with every column the drizzle schema declares and the five indexes it
 *     names (the boot check `findMissingIndexes` sees them, and sees them
 *     missing without the migration's index statements); the boot coherence
 *     list carries it; the state check refuses an unknown state;
 *   - the ONE door: a create is idempotent on the waiting-row key (NULLS NOT
 *     DISTINCT, one moment in two spellings is one key), a refused create
 *     writes nothing, every change appends its `wait.*` event in the SAME
 *     transaction (a rolled-back caller leaves neither), an end is a
 *     compare-and-set (the second end of a Wait is `conflict`, writes
 *     nothing), the owner floor holds, and an ended Wait never blocks the next.
 * NOTE: PGlite serializes its queries, so the "racing" cases prove the
 * outcome of the compare-and-set / the unique key, not a real interleaving.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { waitMet } from "@synap-core/types/waits";
import { waits } from "./schema/waits.js";
import { events } from "./schema/events.js";
import {
  findMissingIndexes,
  REQUIRED_COLUMNS,
} from "./utils/schema-coherence.js";
import {
  cancelWait,
  createWait,
  fireWait,
  lapseWait,
  registerWaitFactDoor,
  supersedeWait,
  type CreateWaitInput,
} from "./services/waits/waits-service.js";
import { historyWaitFactDoor } from "./testing/fact-doors.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0499_waits.sql";
const M0499 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const INDEXES = [
  "uq_waits_waiting",
  "idx_waits_until_ref",
  "idx_waits_until_at",
  "idx_waits_lapses_at",
  "idx_waits_subject",
];

/** This migration's own baseline block, up to the next block's header. */
function ownBlock(header: string): string {
  const from = BASELINE.indexOf(header);
  expect(from, `${header} block in the baseline`).toBeGreaterThan(-1);
  const rest = BASELINE.slice(from + header.length);
  const next = rest.search(/\n-- 0\d{3}[a-z]?:/);
  return BASELINE.slice(
    from,
    next === -1 ? undefined : from + header.length + next
  );
}

/** `events` as the drizzle schema declares it (the test door appends to it). */
const EVENTS_DDL = `CREATE TABLE events (${getTableConfig(events)
  .columns.map((c) => `"${c.name}" ${c.getSQLType()}`)
  .join(", ")})`;

let pg: PGlite;
let db: never;
beforeAll(async () => {
  registerWaitFactDoor(historyWaitFactDoor);
  pg = new PGlite();
  await pg.exec(M0499);
  await pg.exec(M0499);
  await pg.exec(EVENTS_DDL);
  db = drizzle(pg) as never;
}, 60_000);
afterAll(async () => {
  await pg.close();
});

const columns = async (client: PGlite) =>
  (
    await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'waits'`
    )
  ).rows.map((r) => r.column_name);

const queryOn =
  (client: PGlite) =>
  async (strings: TemplateStringsArray, ...values: unknown[]) =>
    (
      await client.query(
        strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
        values
      )
    ).rows;

const missingOn = async (client: PGlite) =>
  (await findMissingIndexes(queryOn(client) as never)).find(
    (m) => m.table === "waits"
  )?.missing ?? [];

describe("migration 0499 — waits", () => {
  it("creates every column the schema declares, and so does the baseline", async () => {
    const declared = getTableConfig(waits).columns.map((c) => c.name);
    // Non-vacuity: the columns the plan names are declared.
    for (const c of [
      "user_id",
      "workspace_id",
      "subject_type",
      "subject_id",
      "subject_part",
      "until_ref",
      "until_to",
      "until_at",
      "then",
      "lapses_at",
      "on_lapse",
      "since",
      "state",
      "settled_at",
      "settled_event_id",
      "outcome_code",
      "cause",
      "origin",
      "created_at",
      "updated_at",
    ])
      expect(declared).toContain(c);
    expect((await columns(pg)).sort()).toEqual([...declared].sort());
    const base = new PGlite();
    await base.exec(ownBlock("-- 0499"));
    expect((await columns(base)).sort()).toEqual([...declared].sort());
    expect(await missingOn(base)).toEqual([]);
    await base.close();
  });

  it("the boot check sees every index, and sees them missing without them", async () => {
    expect(
      getTableConfig(waits)
        .indexes.map((i) => i.config.name)
        .sort()
    ).toEqual([...INDEXES].sort());
    expect(await missingOn(pg)).toEqual([]);
    const bare = new PGlite();
    await bare.exec(M0499.slice(0, M0499.indexOf("CREATE UNIQUE INDEX")));
    expect((await missingOn(bare)).sort()).toEqual([...INDEXES].sort());
    await bare.close();
    expect(REQUIRED_COLUMNS).toContainEqual(
      expect.objectContaining({ table: "waits", addedBy: FILE })
    );
  });

  it("refuses a state outside the five", async () => {
    await expect(
      pg.query(
        `INSERT INTO waits (user_id, subject_type, subject_id, until_ref, "then", origin, state)
         VALUES ('u', 'entity', 'x', 'date:2026-12-15', '{"kind":"notify"}', 't', 'done')`
      )
    ).rejects.toThrow(/waits_state_check/);
  });
});

const OWNER = "user-1";
const S = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-09T12:00:00.000Z");
const input = (over: Partial<CreateWaitInput> = {}): CreateWaitInput => ({
  userId: OWNER,
  workspaceId: null,
  subjectType: "focus_session",
  subjectId: S,
  until: { moves: "pr:Synap-core/Backend#7" },
  then: { kind: "resume" },
  origin: "hold",
  ...over,
});
const count = async (table: "waits" | "events", where = "true") =>
  Number(
    (
      await pg.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`
      )
    ).rows[0]!.n
  );
const reset = () => pg.exec(`DELETE FROM waits; DELETE FROM events;`);

describe("the one door — create", () => {
  it("makes one Wait per waiting key, with its event; a second create returns it and writes nothing", async () => {
    await reset();
    const first = await createWait(db, input(), NOW);
    expect(first.status).toBe("created");
    if (first.status !== "created") return;
    expect(first.wait).toMatchObject({
      state: "waiting",
      untilRef: "pr:synap-core/backend#7",
      untilTo: null,
      subjectPart: null,
      since: NOW,
      origin: "hold",
    });
    const again = await createWait(
      db,
      input({ until: { moves: "pr:synap-core/backend#7" } }),
      NOW
    );
    expect(again).toEqual({ status: "exists", wait: first.wait });
    expect(await count("waits")).toBe(1);
    expect(await count("events")).toBe(1);
    const ev = (
      await pg.query<{
        id: string;
        type: string;
        subject_type: string;
        subject_id: string;
        user_id: string;
      }>(`SELECT id, type, subject_type, subject_id, user_id FROM events`)
    ).rows[0]!;
    expect(ev).toEqual({
      id: first.eventId,
      type: "wait.created",
      subject_type: "wait",
      subject_id: first.wait.id,
      user_id: OWNER,
    });
  });

  it("another part, another `to` or another subject is another Wait; one moment in two spellings is one", async () => {
    await reset();
    await createWait(db, input(), NOW);
    expect(
      (await createWait(db, input({ subjectPart: "plan" }), NOW)).status
    ).toBe("created");
    expect(
      (await createWait(db, input({ subjectPart: "plan" }), NOW)).status
    ).toBe("exists");
    expect(
      (
        await createWait(
          db,
          input({ until: { moves: "pr:synap-core/backend#7", to: "closed" } }),
          NOW
        )
      ).status
    ).toBe("created");
    expect(
      (await createWait(db, input({ subjectType: "entity" }), NOW)).status
    ).toBe("created");
    const dated = await createWait(
      db,
      input({ until: { moves: "date:2026-12-15T17:00:00+01:00" } }),
      NOW
    );
    expect(dated.status === "created" && dated.wait).toMatchObject({
      untilRef: "date:2026-12-15T16:00:00.000Z",
      untilAt: new Date("2026-12-15T16:00:00.000Z"),
    });
    expect(
      (
        await createWait(
          db,
          input({ until: { date: "2026-12-15T16:00:00Z" } }),
          NOW
        )
      ).status
    ).toBe("exists");
    expect(await count("waits")).toBe(5);
    expect(await count("events")).toBe(5);
  });

  it("the effect kind is part of the key: two effects on one fact are two Waits; the same effect is one", async () => {
    await reset();
    const release = await createWait(
      db,
      input({ then: { kind: "release_link" } }),
      NOW
    );
    const resume = await createWait(
      db,
      input({ then: { kind: "resume" } }),
      NOW
    );
    expect(release.status).toBe("created");
    expect(resume.status).toBe("created");
    const again = await createWait(
      db,
      input({
        then: {
          kind: "release_link",
          target: { subjectType: "entity", subjectId: "e1" },
        },
      }),
      NOW
    );
    expect(again.status).toBe("exists");
    expect(again.status === "exists" && again.wait.then.kind).toBe(
      "release_link"
    );
    expect(await count("waits")).toBe(2);
    expect(await count("events")).toBe(2);
  });

  it("a refused create writes nothing", async () => {
    await reset();
    for (const [bad, why] of [
      [input({ until: { moves: "nothing" } }), /wait\.until\.moves must be/],
      [
        input({ until: { moves: "date:2026-02-30" } }),
        /'date:' must be followed/,
      ],
      [input({ subjectType: "thing" as never }), /subjectType must be one of/],
      [
        input({ then: { kind: "explode" } as never }),
        /wait\.then must be one effect/,
      ],
      [input({ onLapse: { kind: "notify" } }), /needs wait\.lapsesAt/],
      [input({ origin: " " }), /wait\.origin/],
      [input({ subjectId: "" }), /subjectId is required/],
      [input({ workspaceId: "not-a-uuid" }), /workspaceId.*must be a uuid/],
    ] as const) {
      const r = await createWait(db, bad, NOW);
      expect(r.status).toBe("invalid");
      expect(r.status === "invalid" && r.message).toMatch(why);
    }
    expect(await count("waits")).toBe(0);
    expect(await count("events")).toBe(0);
  });

  it("the event commits with the row: a caller that rolls back leaves neither", async () => {
    await reset();
    await expect(
      (
        db as unknown as {
          transaction: (f: (tx: never) => Promise<void>) => Promise<void>;
        }
      ).transaction(async (tx) => {
        const r = await createWait(tx, input(), NOW);
        expect(r.status).toBe("created");
        throw new Error("the caller's own write failed");
      })
    ).rejects.toThrow(/caller's own write failed/);
    expect(await count("waits")).toBe(0);
    expect(await count("events")).toBe(0);
  });
});

describe("the one door — each end a compare-and-set", () => {
  it("fires once; a second end of any kind is a conflict that writes nothing", async () => {
    await reset();
    const made = await createWait(db, input(), NOW);
    if (made.status !== "created") throw new Error("fixture");
    const id = made.wait.id;
    const fired = await fireWait(db, { id, settledEventId: S }, NOW);
    expect(fired.status === "settled" && fired.wait).toMatchObject({
      state: "fired",
      outcomeCode: "met",
      settledEventId: S,
      settledAt: NOW,
    });
    for (const end of [lapseWait, cancelWait, supersedeWait, fireWait]) {
      expect(await end(db, { id }, NOW)).toEqual({
        status: "conflict",
        state: "fired",
      });
    }
    expect(
      (
        await pg.query<{ type: string }>(
          `SELECT type FROM events ORDER BY type`
        )
      ).rows.map((r) => r.type)
    ).toEqual(["wait.created", "wait.fired"]);
  });

  // PGlite runs one query at a time, so these "races" are serialized: they
  // prove the compare-and-set's outcome, not a real interleaving (CI's
  // Postgres suites and the unique index are what hold under real concurrency).
  it("two racing ends: exactly one wins", async () => {
    await reset();
    const made = await createWait(db, input(), NOW);
    if (made.status !== "created") throw new Error("fixture");
    const id = made.wait.id;
    const results = await Promise.all([
      fireWait(db, { id }, NOW),
      cancelWait(db, { id }, NOW),
      lapseWait(db, { id }, NOW),
    ]);
    expect(results.filter((r) => r.status === "settled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "conflict")).toHaveLength(2);
    expect(await count("events", `type <> 'wait.created'`)).toBe(1);
  });

  it("only the owner may end it the owner's way; an unknown Wait is not found", async () => {
    await reset();
    const made = await createWait(db, input(), NOW);
    if (made.status !== "created") throw new Error("fixture");
    const id = made.wait.id;
    expect(await cancelWait(db, { id, ownerId: "someone-else" }, NOW)).toEqual({
      status: "not_found",
    });
    expect(await count("waits", `state = 'waiting'`)).toBe(1);
    expect(
      (
        await cancelWait(
          db,
          { id, ownerId: OWNER, outcomeCode: "owner_stopped" },
          NOW
        )
      ).status
    ).toBe("settled");
    expect(
      await fireWait(db, { id: "55555555-5555-4555-8555-555555555555" }, NOW)
    ).toEqual({ status: "not_found" });
  });

  it("an ended Wait never blocks the next one on the same key", async () => {
    await reset();
    const made = await createWait(db, input(), NOW);
    if (made.status !== "created") throw new Error("fixture");
    await lapseWait(db, { id: made.wait.id }, NOW);
    const next = await createWait(db, input(), NOW);
    expect(next.status).toBe("created");
    expect(await count("waits")).toBe(2);
  });

  it("a stored Wait is what the evaluator reads", async () => {
    await reset();
    const made = await createWait(
      db,
      input({ until: { moves: "date:2026-12-10" }, timeZone: "Europe/Paris" }),
      NOW
    );
    if (made.status !== "created") throw new Error("fixture");
    expect(made.wait.untilAt).toEqual(new Date("2026-12-09T23:00:00.000Z"));
    expect(
      waitMet(made.wait, {
        now: new Date("2026-12-09T23:30:00Z"),
        timeZone: "Europe/Paris",
      })
    ).toMatchObject({ by: "date" });
    expect(
      waitMet(made.wait, {
        now: new Date("2026-12-09T22:30:00Z"),
        timeZone: "Europe/Paris",
      })
    ).toBeNull();
  });
});
