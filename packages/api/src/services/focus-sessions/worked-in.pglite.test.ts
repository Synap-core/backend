/**
 * A work names the conversations that worked it (`workedIn`, migration 0468)
 * — on PGlite, with the REAL migration file (its functions, its triggers and
 * its backfill), the REAL `spawned_from` producer (`recordSessionSpawn`) and
 * the REAL lineage read (`getParentSessionId`), both routed onto the same
 * PGlite, so the edges the triggers walk are the ones the pod writes.
 *
 * Sessions are inserted with plain SQL on purpose: the triggers catch EVERY
 * writer of `focus_sessions`, and the test drives them at that seam.
 *
 * Each test names the rule it rules out:
 *   - a lane (no clientKey of its own, as `decideNewSessionClientKey` leaves
 *     it) or a grandchild lane NOT walking up to its lead's conversation, or
 *     a lane read before its edge exists claiming a conversation;
 *   - "the last session INSERTED wins" instead of the newest STARTED;
 *   - folding "no session" (absent) and "no conversation recorded" (null)
 *     into one, or writing an empty list;
 *   - a re-pointed subject keeping its old work's stamp;
 *   - a lead re-attached to a new conversation leaving its lanes' works stale;
 *   - a removed edge leaving the lane's work on the lead's conversation;
 *   - another person's session writing its conversation onto a work, or a
 *     lane walking up to another owner's session;
 *   - a cycle of spawn edges looping;
 *   - an unrelated session write recomputing the work;
 *   - an entity write that re-sends the bag it read BEFORE a stamp landed
 *     erasing that stamp (the update door's read-merge-write), and any
 *     writer setting, deleting or inserting the keys;
 *   - a failed refresh failing the session write or blanking the value;
 *   - the SQL client-key grammar drifting from `parseRunnerClientKey`;
 *   - the backfill leaving works stamped before the trigger existed bare.
 * Not covered here: the view door itself (the stored key is what
 * `ViewFilterCompiler` and the kanban read: see the migration header), and
 * two refreshes racing (the lock order is read, not driven: PGlite is one
 * connection).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    // `recordSessionSpawn` / `getParentSessionId` live inside @synap/database
    // and import `db` from its client module: route it onto this PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { recordSessionSpawn, getParentSessionId } from "@synap/database";
import { parseRunnerClientKey } from "./session-runners.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0468 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0468_work_worked_in.sql"),
  "utf8"
);

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const API_KEY = "3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A client key naming a Claude Code conversation, as the bridge sends it. */
const ck = (conversation: string) =>
  `key:${API_KEY}|conv:claude-code:${conversation}`;

async function work(owner = OWNER): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, properties)
     values ($1, $2, 'devplane_feature', 'A work', '{"change":"feature"}'::jsonb)`,
    [id, owner]
  );
  return id;
}

async function session(p: {
  subject?: string | null;
  clientKey?: string | null;
  owner?: string;
  startedAt?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, status, subject_entity_id, metadata, started_at, created_at)
     values ($1, $2, 'active', $3, $4::jsonb, coalesce($5::timestamptz, now()), now())`,
    [
      id,
      p.owner ?? OWNER,
      p.subject ?? null,
      JSON.stringify(p.clientKey ? { clientKey: p.clientKey } : {}),
      p.startedAt ?? null,
    ]
  );
  return id;
}

async function spawn(child: string, parent: string): Promise<void> {
  const res = await recordSessionSpawn({
    childSessionId: child,
    parentSessionId: parent,
    userId: OWNER,
  });
  expect(res).toMatchObject({ linked: true });
  // The edge the triggers walk is the one the lineage read sees.
  expect(await getParentSessionId(child)).toBe(parent);
}

async function props(entityId: string): Promise<Record<string, unknown>> {
  const { rows } = await q<{ properties: Record<string, unknown> }>(
    `select properties from entities where id = $1`,
    [entityId]
  );
  return rows[0]!.properties;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The DDL helper emits no index; the spawn producer's ON CONFLICT needs
  // the real one (0000_baseline_schema.sql).
  await h.client!.exec(`
    CREATE UNIQUE INDEX idx_links_unique_edge
      ON links (from_type, from_id, to_type, to_id, link_type);
  `);
  await h.client!.exec(M0468);
}, 120_000);

describe("workedIn: the conversation a work's sessions ran in (0468)", () => {
  it("a lead's own conversation names its work", async () => {
    const w = await work();
    await session({ subject: w, clientKey: ck("lead-a") });
    const p = await props(w);
    expect(p.workedIn).toBe("claude-code:lead-a");
    expect(p.workedInAll).toEqual(["claude-code:lead-a"]);
    // The work's own fields are kept.
    expect(p.change).toBe("feature");
  });

  it("a lane and a grandchild lane (no clientKey) walk up to their lead's conversation", async () => {
    const lead = await session({ clientKey: ck("lead-b") });
    const laneWork = await work();
    const lane = await session({ subject: laneWork });
    // Before its edge exists the lane names no conversation: worked, not recorded.
    expect(await props(laneWork)).toMatchObject({ workedIn: null });
    expect(await props(laneWork)).not.toHaveProperty("workedInAll");

    await spawn(lane, lead);
    expect(await props(laneWork)).toMatchObject({
      workedIn: "claude-code:lead-b",
      workedInAll: ["claude-code:lead-b"],
    });

    const grandWork = await work();
    const grand = await session({ subject: grandWork });
    await spawn(grand, lane);
    expect((await props(grandWork)).workedIn).toBe("claude-code:lead-b");
  });

  it("a lane that names its own conversation keeps it (the NEAREST bound session wins)", async () => {
    const lead = await session({ clientKey: ck("lead-c") });
    const w = await work();
    const lane = await session({ subject: w, clientKey: ck("own-lane") });
    await spawn(lane, lead);
    expect((await props(w)).workedInAll).toEqual(["claude-code:own-lane"]);
  });

  it("two conversations: both listed, the newest STARTED first (not the last inserted)", async () => {
    const w = await work();
    await session({
      subject: w,
      clientKey: ck("later"),
      startedAt: "2026-11-30T10:00:00Z",
    });
    await session({
      subject: w,
      clientKey: ck("earlier"),
      startedAt: "2026-11-29T10:00:00Z",
    });
    // A second session in the SAME conversation does not duplicate it.
    await session({
      subject: w,
      clientKey: ck("earlier"),
      startedAt: "2026-11-28T10:00:00Z",
    });
    const p = await props(w);
    expect(p.workedIn).toBe("claude-code:later");
    expect(p.workedInAll).toEqual(["claude-code:later", "claude-code:earlier"]);
  });

  it("no session: both keys absent; a session naming no conversation: workedIn null, no list", async () => {
    const never = await work();
    const unrecorded = await work();
    await session({ subject: unrecorded });
    // A key-scoped client (no `conv:`) and a pod-minted MCP id name none either.
    await session({ subject: unrecorded, clientKey: `key:${API_KEY}` });
    await session({
      subject: unrecorded,
      clientKey: `key:${API_KEY}|conv:4f0c3e2a-mcp-minted`,
    });

    const n = await props(never);
    expect(n).not.toHaveProperty("workedIn");
    expect(n).not.toHaveProperty("workedInAll");

    const u = await props(unrecorded);
    expect(u).toHaveProperty("workedIn", null);
    expect(u).not.toHaveProperty("workedInAll");
  });

  it("a re-pointed subject moves the stamp: the old work loses it, the new one gains it", async () => {
    const from = await work();
    const to = await work();
    const s = await session({ subject: from, clientKey: ck("moved") });
    expect((await props(from)).workedIn).toBe("claude-code:moved");

    await q(`update focus_sessions set subject_entity_id = $2 where id = $1`, [
      s,
      to,
    ]);
    expect(await props(from)).not.toHaveProperty("workedIn");
    expect((await props(to)).workedIn).toBe("claude-code:moved");
  });

  it("a lead re-attached to a new conversation re-derives its lanes' works", async () => {
    const lead = await session({ clientKey: ck("before") });
    const w = await work();
    const lane = await session({ subject: w });
    await spawn(lane, lead);
    expect((await props(w)).workedIn).toBe("claude-code:before");

    await q(
      `update focus_sessions
       set metadata = metadata || jsonb_build_object('clientKey', $2::text)
       where id = $1`,
      [lead, ck("after")]
    );
    expect((await props(w)).workedIn).toBe("claude-code:after");
  });

  it("a removed spawn edge un-derives the lane's work", async () => {
    const lead = await session({ clientKey: ck("edge") });
    const w = await work();
    const lane = await session({ subject: w });
    await spawn(lane, lead);
    expect((await props(w)).workedIn).toBe("claude-code:edge");

    await q(
      `delete from links where from_type = 'session' and from_id = $1 and link_type = 'spawned_from'`,
      [lane]
    );
    expect(await props(w)).toHaveProperty("workedIn", null);
  });

  it("another person's session never writes its conversation onto a work", async () => {
    const w = await work(OWNER);
    await session({ subject: w, clientKey: ck("theirs"), owner: OTHER });
    expect(await props(w)).not.toHaveProperty("workedIn");
  });

  it("a lane never walks up to ANOTHER owner's session", async () => {
    // recordSessionSpawn refuses a cross-owner parent; a raw edge is the
    // defence-in-depth case.
    const theirs = await session({ clientKey: ck("their-lead"), owner: OTHER });
    const w = await work();
    const lane = await session({ subject: w });
    await q(
      `insert into links (from_type, from_id, to_type, to_id, link_type, created_by)
       values ('session', $1, 'session', $2, 'spawned_from', $3)`,
      [lane, theirs, OWNER]
    );
    expect(await props(w)).toHaveProperty("workedIn", null);
  });

  it("a cycle of spawn edges ends (null), never loops", async () => {
    const w = await work();
    const a = await session({ subject: w });
    const b = await session({});
    await spawn(a, b);
    await spawn(b, a);
    expect(await props(w)).toHaveProperty("workedIn", null);
  });

  it("a write that changes neither subject nor clientKey leaves the work alone", async () => {
    const w = await work();
    const s = await session({ subject: w, clientKey: ck("steady") });
    // Put a sentinel through the refresh's own write path: only a relevant
    // session transition may recompute (and so overwrite) it.
    await h.client!.exec(`
      BEGIN;
      SELECT set_config('synap.worked_in_refresh', 'on', true);
      UPDATE entities SET properties = properties || '{"workedIn":"sentinel"}'::jsonb
      WHERE id = '${w}';
      COMMIT;
    `);
    expect((await props(w)).workedIn).toBe("sentinel");
    await q(
      `update focus_sessions set metadata = metadata || '{"progressNote":"x"}'::jsonb, status = 'paused' where id = $1`,
      [s]
    );
    expect((await props(w)).workedIn).toBe("sentinel");
  });

  it("an entity write that re-sends a stale bag keeps the stamp (no lost update)", async () => {
    const w = await work();
    // The entity update door READS the bag...
    const stale = await props(w);
    // ...a session on the work lands and is stamped...
    await session({ subject: w, clientKey: ck("raced") });
    expect((await props(w)).workedIn).toBe("claude-code:raced");
    // ...then the door WRITES the whole bag it read, plus its own edit.
    await q(`update entities set properties = $2::jsonb where id = $1`, [
      w,
      JSON.stringify({ ...stale, note: "edited" }),
    ]);
    const p = await props(w);
    expect(p.note).toBe("edited");
    expect(p.workedIn).toBe("claude-code:raced");
    expect(p.workedInAll).toEqual(["claude-code:raced"]);
  });

  it("no other writer can set or delete the keys: an update keeps them, an insert drops them", async () => {
    const w = await work();
    await session({ subject: w, clientKey: ck("real") });
    await q(
      `update entities set properties = properties || '{"workedIn":"claude-code:forged"}'::jsonb where id = $1`,
      [w]
    );
    expect((await props(w)).workedIn).toBe("claude-code:real");
    await q(
      `update entities set properties = properties - 'workedIn' - 'workedInAll' where id = $1`,
      [w]
    );
    expect((await props(w)).workedInAll).toEqual(["claude-code:real"]);

    const forged = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties)
       values ($1, $2, 'devplane_feature', 'Imported', '{"workedIn":"claude-code:x","keep":1}'::jsonb)`,
      [forged, OWNER]
    );
    expect(await props(forged)).toEqual({ keep: 1 });
  });

  it("a refresh that fails never fails the session write, and leaves the last value", async () => {
    const w = await work();
    await session({ subject: w, clientKey: ck("kept") });
    await h.client!.exec(`
      CREATE OR REPLACE FUNCTION synap_refresh_worked_in(p_entity_ids uuid[])
      RETURNS void LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'boom'; END; $$;
    `);
    try {
      const s = await session({ subject: w, clientKey: ck("new") });
      const { rows } = await q<{ n: number }>(
        `select count(*)::int as n from focus_sessions where id = $1`,
        [s]
      );
      expect(rows[0]!.n).toBe(1);
      expect((await props(w)).workedIn).toBe("claude-code:kept");
    } finally {
      // Restore the real function (and re-derive: the backfill runs too).
      await h.client!.exec(M0468);
    }
    expect((await props(w)).workedIn).toBe("claude-code:new");
  });

  it("the backfill stamps works whose sessions predate the trigger", async () => {
    await h.client!.exec(`
      DROP TRIGGER trg_focus_sessions_worked_in_insert ON focus_sessions;
    `);
    const w = await work();
    await session({ subject: w, clientKey: ck("old") });
    expect(await props(w)).not.toHaveProperty("workedIn");
    // Re-running the migration re-creates the triggers and runs its backfill.
    await h.client!.exec(M0468);
    expect((await props(w)).workedIn).toBe("claude-code:old");
  });
});

describe("the SQL client-key grammar equals parseRunnerClientKey", () => {
  // Each row is one the two rules could disagree on.
  const CASES = [
    ck("abc"),
    `KEY:${API_KEY.toUpperCase()}|CONV:claude-code:abc`,
    `key:${API_KEY}|conv:Claude-Code:abc`,
    // Only the FIRST letter upper-case: a charset loosened on the first
    // character alone is caught here (Claude-Code fails on its second C).
    `key:${API_KEY}|conv:Claude:abc`,
    `key:${API_KEY}|conv:claude-code:`,
    `key:${API_KEY}|conv:claude-code:a:b:c`,
    `key:${API_KEY}|conv:abc`,
    `key:${API_KEY}`,
    `key:${API_KEY}|conv:claude-code:abc\nx`,
    `key:${API_KEY}|conv:claude-code:abc\u2028`,
    `key:not-a-uuid|conv:claude-code:abc`,
    `key:${API_KEY}|conv:${"h".repeat(33)}:abc`,
    `key:${API_KEY}|conv:${"h".repeat(32)}:abc`,
    `key:${API_KEY}|conv:9harness:abc`,
    ` key:${API_KEY}|conv:claude-code:abc`,
    "",
  ];

  it("answers the same conversation (or none) for every case", async () => {
    for (const key of CASES) {
      const { rows } = await q<{ c: string | null }>(
        `select synap_conversation_of_client_key($1) as c`,
        [key]
      );
      const parsed = parseRunnerClientKey(key);
      expect(
        { key, sql: rows[0]!.c },
        "SQL grammar drifted from parseRunnerClientKey"
      ).toEqual({
        key,
        sql: parsed ? `${parsed.harness}:${parsed.conversationId}` : null,
      });
    }
    // Non-vacuity: the table holds both answers.
    expect(CASES.filter((k) => parseRunnerClientKey(k)).length).toBeGreaterThan(
      2
    );
    expect(
      CASES.filter((k) => !parseRunnerClientKey(k)).length
    ).toBeGreaterThan(4);
  });
});
