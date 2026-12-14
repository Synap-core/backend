/**
 * The events SESSION floor (`eventSessionFloor`), rewritten from
 * `IN (SELECT id FROM focus_sessions WHERE <readable>)` to an EXISTS probe by
 * primary key (finding 3647bbd9: the IN form hashed every session the reader
 * may read on every events statement, 29% of the live pod's database time).
 *
 * Two promises, both checked on PGlite against the real predicate:
 *
 *  1. SAME RULE. For every reader (the owner, a seated room member, a
 *     workspace member who is not seated, a seat whose workspace membership is
 *     gone, an agent key), the floor admits exactly the events the previous IN
 *     form admitted, kept below as the reference, and the expected sets are
 *     spelled out so the two cannot agree on nothing.
 *  2. ONE SESSION PER PROBE. A read of one event touches at most the session
 *     it names, not every session of the reader: with 2,000 sessions owned by
 *     the reader, EXPLAIN ANALYZE counts the focus_sessions rows read. The IN
 *     form reads all 2,000 (the negative control).
 *  3. ONE SESSION ASKED, ONE CHECK (finding 0e616b68). A read narrowed to one
 *     session (`{ sessionId }`) admits exactly what the floor AND
 *     `session_id = S` admits, for every reader and session, and reads that
 *     session ONCE for 500 of its events: the per-row form probes or hashes
 *     every session (the negative control).
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client);
  return { ...actual, db, getDb: async () => db };
});

import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  getTableConfig,
  QueryBuilder,
  type PgTable,
} from "drizzle-orm/pg-core";
import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { events, focusSessions } from "@synap/database/schema";
import { eventSessionFloor } from "./event-visibility.js";
import { sessionReadableWhere } from "./session-visibility.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

/** The floor as it was before the fix: the reference the new one must equal. */
const qb = new QueryBuilder();
function previousSessionFloor(reader: {
  userId: string;
  roster: boolean;
}): SQL {
  const ids = qb
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(sessionReadableWhere(reader));
  const idsText = qb
    .select({ id: sql<string>`${focusSessions.id}::text`.as("id") })
    .from(focusSessions)
    .where(sessionReadableWhere(reader));
  return and(
    or(
      sql`${events.subjectType} IS DISTINCT FROM 'focus_session'`,
      inArray(events.subjectId, idsText)
    ),
    or(isNull(events.sessionId), inArray(events.sessionId, ids))
  )!;
}

const BOB = "bob-floor"; // owns the sessions
const ALICE = "alice-floor"; // seated on S_ROSTER's room, member of WS
const CAROL = "carol-floor"; // member of WS, not seated
const DAVE = "dave-floor"; // seated on S_ROSTER's room, NOT a member of WS
const WS = randomUUID();
const S_PRIVATE = randomUUID(); // Bob's, no room
const S_ROSTER = randomUUID(); // Bob's, its own room seats Alice and Dave
const S_ALICE = randomUUID(); // Alice's own
const ROOM = randomUUID();

const E = {
  PLAIN: randomUUID(),
  SUBJECT_PRIVATE: randomUUID(),
  SUBJECT_ROSTER: randomUUID(),
  SUBJECT_ALICE: randomUUID(),
  SUBJECT_JUNK: randomUUID(), // subject_type focus_session, id not a uuid
  SUBJECT_UPPER: randomUUID(), // S_ROSTER spelled in upper case
  SUBJECT_MISSING: randomUUID(), // a session that does not exist
  OTHER_TYPE_PRIVATE_ID: randomUUID(), // subject_type 'session', not a session event
  IN_PRIVATE: randomUUID(),
  IN_ROSTER: randomUUID(),
  IN_ALICE: randomUUID(),
  IN_MISSING: randomUUID(),
  SUBJECT_ROSTER_IN_PRIVATE: randomUUID(), // both floors must hold
};
const nameOf = new Map<string, string>(
  Object.entries(E).map(([k, v]) => [v, k])
);

const READERS = {
  "Bob, human door": { userId: BOB, roster: true },
  "Bob, agent key": { userId: BOB, roster: false },
  "Alice, seated, human door": { userId: ALICE, roster: true },
  "Alice, agent key": { userId: ALICE, roster: false },
  "Carol, member not seated": { userId: CAROL, roster: true },
  "Dave, seat without membership": { userId: DAVE, roster: true },
} as const;

const NOT_SESSION = ["OTHER_TYPE_PRIVATE_ID", "PLAIN"];
const EXPECTED: Record<keyof typeof READERS, string[]> = {
  "Bob, human door": [
    ...NOT_SESSION,
    "IN_PRIVATE",
    "IN_ROSTER",
    "SUBJECT_PRIVATE",
    "SUBJECT_ROSTER",
    "SUBJECT_ROSTER_IN_PRIVATE",
  ],
  "Bob, agent key": [
    ...NOT_SESSION,
    "IN_PRIVATE",
    "IN_ROSTER",
    "SUBJECT_PRIVATE",
    "SUBJECT_ROSTER",
    "SUBJECT_ROSTER_IN_PRIVATE",
  ],
  "Alice, seated, human door": [
    ...NOT_SESSION,
    "IN_ALICE",
    "IN_ROSTER",
    "SUBJECT_ALICE",
    "SUBJECT_ROSTER",
  ],
  "Alice, agent key": [...NOT_SESSION, "IN_ALICE", "SUBJECT_ALICE"],
  "Carol, member not seated": [...NOT_SESSION],
  "Dave, seat without membership": [...NOT_SESSION],
};

const visible = async (floor: SQL): Promise<string[]> => {
  const rows = await db
    .select({ id: events.id })
    .from(events)
    .where(and(inArray(events.id, Object.values(E)), floor));
  return rows.map((r) => nameOf.get(r.id) ?? r.id).sort();
};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));

  for (const u of [BOB, ALICE, CAROL, DAVE]) {
    await q(`insert into users (id, user_type) values ($1, 'human')`, [u]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'S', $2, '{}'::jsonb)`,
    [WS, BOB]
  );
  for (const [u, role] of [
    [BOB, "owner"],
    [ALICE, "editor"],
    [CAROL, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), WS, u, role]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
     values ($1, $2, $5, 'Private', 'active', '{}'::jsonb, '[]'::jsonb, null, now(), now(), now()),
            ($3, $2, $5, 'Shared', 'active', '{}'::jsonb, '[]'::jsonb, $6, now(), now(), now()),
            ($4, $7, $5, 'Alice', 'active', '{}'::jsonb, '[]'::jsonb, null, now(), now(), now())`,
    [S_PRIVATE, BOB, S_ROSTER, S_ALICE, WS, ROOM, ALICE]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
     values ($1, $2, $3, 'group', 'focus_session', $4, now(), now())`,
    [ROOM, BOB, WS, S_ROSTER]
  );
  for (const m of [BOB, ALICE, DAVE]) {
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
      [randomUUID(), ROOM, m]
    );
  }

  const ev = (
    id: string,
    subjectType: string,
    subjectId: string,
    sessionId: string | null = null
  ) =>
    q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, session_id)
       values ($1, now(), 'thing.done', $2, $3, '{}'::jsonb, $4, $5, $6)`,
      [id, subjectId, subjectType, BOB, WS, sessionId]
    );
  await ev(E.PLAIN, "entity", randomUUID());
  await ev(E.SUBJECT_PRIVATE, "focus_session", S_PRIVATE);
  await ev(E.SUBJECT_ROSTER, "focus_session", S_ROSTER);
  await ev(E.SUBJECT_ALICE, "focus_session", S_ALICE);
  await ev(E.SUBJECT_JUNK, "focus_session", "not-a-uuid");
  await ev(E.SUBJECT_UPPER, "focus_session", S_ROSTER.toUpperCase());
  await ev(E.SUBJECT_MISSING, "focus_session", randomUUID());
  await ev(E.OTHER_TYPE_PRIVATE_ID, "session", S_PRIVATE);
  await ev(E.IN_PRIVATE, "entity", randomUUID(), S_PRIVATE);
  await ev(E.IN_ROSTER, "entity", randomUUID(), S_ROSTER);
  await ev(E.IN_ALICE, "entity", randomUUID(), S_ALICE);
  await ev(E.IN_MISSING, "entity", randomUUID(), randomUUID());
  await ev(E.SUBJECT_ROSTER_IN_PRIVATE, "focus_session", S_ROSTER, S_PRIVATE);
});

describe("eventSessionFloor: the same rule as the IN form", () => {
  for (const [label, reader] of Object.entries(READERS)) {
    it(`${label}: the same events, and the expected ones`, async () => {
      const now = await visible(eventSessionFloor(reader));
      const before = await visible(previousSessionFloor(reader));
      expect(now).toEqual(before);
      expect(now).toEqual([...EXPECTED[label as keyof typeof READERS]].sort());
    });
  }
});

describe("eventSessionFloor narrowed to one session: the same rule", () => {
  const SESSIONS = {
    S_PRIVATE,
    S_ROSTER,
    S_ALICE,
    MISSING: "00000000-0000-4000-8000-000000000000",
  };
  for (const [label, reader] of Object.entries(READERS)) {
    for (const [name, sessionId] of Object.entries(SESSIONS)) {
      it(`${label}, ${name}: the floor AND session_id = it`, async () => {
        const narrowed = await visible(
          eventSessionFloor(reader, { sessionId })
        );
        const reference = await visible(
          and(eventSessionFloor(reader), eq(events.sessionId, sessionId))!
        );
        expect(narrowed).toEqual(reference);
      });
    }
  }

  it("non-vacuity: the owner reads his private session's events, an outsider none", async () => {
    const bob = { userId: BOB, roster: false };
    expect(
      await visible(eventSessionFloor(bob, { sessionId: S_PRIVATE }))
    ).toEqual(["IN_PRIVATE", "SUBJECT_ROSTER_IN_PRIVATE"]);
    const carol = { userId: CAROL, roster: true };
    expect(
      await visible(eventSessionFloor(carol, { sessionId: S_ROSTER }))
    ).toEqual([]);
  });
});

/** Rows read from `focus_sessions` by every plan node, loops included. */
function sessionRowsRead(node: Record<string, unknown>): number {
  const here =
    node["Relation Name"] === "focus_sessions"
      ? Number(node["Actual Rows"] ?? 0) * Number(node["Actual Loops"] ?? 1)
      : 0;
  const kids = (node["Plans"] as Array<Record<string, unknown>>) ?? [];
  return kids.reduce((sum, k) => sum + sessionRowsRead(k), here);
}

describe("eventSessionFloor: a probe by primary key, not a hash of every session", () => {
  const BULK = 2000;

  beforeAll(async () => {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, created_at, updated_at, started_at)
       select gen_random_uuid(), $1, $2, 'bulk', 'active', '{}'::jsonb, '[]'::jsonb, now(), now(), now()
       from generate_series(1, ${BULK})`,
      [BOB, WS]
    );
    await h.client!.exec(`analyze focus_sessions; analyze events;`);
  });

  const rowsReadFor = async (floor: SQL, eventId: string) => {
    const query = db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.id, eventId), floor))
      .toSQL();
    const { rows } = await q(
      `explain (analyze, format json) ${query.sql}`,
      query.params as unknown[]
    );
    const plan = (rows[0] as Record<string, unknown>)["QUERY PLAN"];
    const root = (
      (typeof plan === "string" ? JSON.parse(plan) : plan) as Array<{
        Plan: Record<string, unknown>;
      }>
    )[0]!.Plan;
    return sessionRowsRead(root);
  };

  it("an event inside one session reads that session only", async () => {
    const reader = { userId: BOB, roster: false };
    const read = await rowsReadFor(eventSessionFloor(reader), E.IN_PRIVATE);
    expect(read).toBeLessThanOrEqual(2);
    // The IN form reads every session the reader owns: what the fix removes.
    const before = await rowsReadFor(
      previousSessionFloor(reader),
      E.IN_PRIVATE
    );
    expect(before).toBeGreaterThan(BULK);
  });

  it("500 events of one session asked: the narrowed floor reads that session once", async () => {
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, session_id)
       select gen_random_uuid(), now(), 'thing.done', gen_random_uuid()::text, 'entity', '{}'::jsonb, $1, $2, $3
       from generate_series(1, 500)`,
      [BOB, WS, S_PRIVATE]
    );
    await h.client!.exec(`analyze events;`);
    const reader = { userId: BOB, roster: false };
    const rowsRead = async (floor: SQL) => {
      const query = db
        .select({ id: events.id })
        .from(events)
        // The session arm alone: S_PRIVATE also holds an event ABOUT another
        // session (SUBJECT_ROSTER_IN_PRIVATE), and the subject arm (kept
        // as-is) checks that one per row, so it is left out of this count.
        .where(
          and(
            eq(events.sessionId, S_PRIVATE),
            eq(events.subjectType, "entity"),
            floor
          )
        )
        .toSQL();
      const { rows } = await q(
        `explain (analyze, format json) ${query.sql}`,
        query.params as unknown[]
      );
      const plan = (rows[0] as Record<string, unknown>)["QUERY PLAN"];
      const root = (
        (typeof plan === "string" ? JSON.parse(plan) : plan) as Array<{
          Plan: Record<string, unknown>;
        }>
      )[0]!.Plan;
      return sessionRowsRead(root);
    };
    expect(
      await rowsRead(eventSessionFloor(reader, { sessionId: S_PRIVATE }))
    ).toBeLessThanOrEqual(2);
    // The per-row form: a probe per event, or a hash of every session.
    expect(await rowsRead(eventSessionFloor(reader))).toBeGreaterThan(100);
  });

  it("an event about one session reads that session only", async () => {
    const reader = { userId: BOB, roster: false };
    const read = await rowsReadFor(
      eventSessionFloor(reader),
      E.SUBJECT_PRIVATE
    );
    expect(read).toBeLessThanOrEqual(2);
  });
});
