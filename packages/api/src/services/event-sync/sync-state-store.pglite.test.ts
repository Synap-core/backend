/**
 * The connection sync store (`sync-state-store.ts`) on a real Postgres, where
 * the SQL decides: each connection's run state and intake rules live in
 * `connection_sync_state` (migration 0547, run here as written), one record
 * per tool × kind × connection, and NEVER on the shared provider tool row
 * (finding b2c546a4).
 *
 *  - `setKindIntake` replaces only this connection's rules; its run state,
 *    every other connection and the tool row stay as they are;
 *  - a run-state write keeps the rules; a disconnect's clear keeps them too,
 *    and deletes a record left with neither;
 *  - the lease is taken once, held, and taken over once expired, and hands the
 *    runner the connection's record (state and rules);
 *  - the migration moves every existing state and rule set off the tool rows,
 *    drops a gone connection's leftovers, keeps the kinds' config, and a
 *    second run changes nothing.
 *
 * ENGINE: PGlite; `tools` and `secrets` are created from their drizzle
 * definitions (enums mapped to text, constraints dropped), then the migration
 * file itself creates `connection_sync_state` (its key and foreign key).
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const holder = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { db: undefined as unknown };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { tools, secrets } from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import {
  acquireLease,
  clearConnectionSyncState,
  patchKindState,
  readConnectionSync,
  readToolKindStates,
  renewLease,
  rereadKindFrom,
  rereadState,
  setKindIntake,
  setKindLandingSpace,
} from "./sync-state-store.js";
import { declaredRecordRowsWhere } from "./declared-record-kinds.js";

const MIGRATION = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0547_connection_sync_state.sql"
  ),
  "utf8"
);

const SAVED_FOR_EXISTING = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0623_intake_rules_saved_for_existing.sql"
  ),
  "utf8"
);

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteTableDdl(tools as never));
  await client.exec(pgliteTableDdl(secrets as never));
  await client.exec(MIGRATION);
  holder.db = drizzle(client);
}, 120_000);

beforeEach(async () => {
  await client.exec(
    `delete from connection_sync_state; delete from tools; delete from secrets;`
  );
});

async function tool(metadata: unknown): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into tools (id, name, metadata) values ($1, 'google', $2::jsonb)`,
    [id, JSON.stringify(metadata)]
  );
  return id;
}

/** A connection registry row (`secrets`), owned by `userId`. */
async function connection(userId = "owner-a"): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag)
     values ($1, $2, 'google', 'api_key', '', '', '')`,
    [id, userId]
  );
  return id;
}

async function toolMetadata(id: string): Promise<Record<string, any>> {
  const r = await client.query<{ metadata: Record<string, any> }>(
    `select metadata from tools where id = $1`,
    [id]
  );
  return r.rows[0]!.metadata;
}

async function records(): Promise<
  Array<{ kind: string; connection_id: string; state: any; intake: any }>
> {
  const r = await client.query<{
    kind: string;
    connection_id: string;
    state: any;
    intake: any;
  }>(
    `select kind, connection_id, state, intake from connection_sync_state
     order by kind, connection_id`
  );
  return r.rows;
}

const PROMOS = {
  exclude: [
    {
      key: "promotions",
      label: "Promotions",
      when: [
        { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
      ],
    },
  ],
};

const CONFIG = {
  sync: {
    enabled: true,
    kinds: {
      "email.thread": { enabled: true, windowDays: 30 },
      event: { enabled: true },
    },
  },
};

describe("the space chosen for a declared kind (`intake.space`)", () => {
  const SPACE = "11111111-1111-4111-8111-111111111111";
  const key = (toolId: string, connectionId: string) => ({
    toolId,
    kind: "record.playlist",
    connectionId,
  });

  it("is stored in the connection's own record, with no rules lost", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    await setKindIntake(key(toolId, conn), PROMOS as never);
    await expect(setKindLandingSpace(key(toolId, conn), SPACE)).resolves.toBe(
      true
    );
    const mine = await readConnectionSync(toolId, conn);
    expect(mine.get("record.playlist")?.intake).toEqual({
      ...PROMOS,
      space: SPACE,
    });
    expect(await toolMetadata(toolId)).toEqual(CONFIG);
  });

  it("can be chosen before any rule exists, and cleared, with no rule saved", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    await setKindLandingSpace(key(toolId, conn), SPACE);
    expect(
      (await readConnectionSync(toolId, conn)).get("record.playlist")?.intake
    ).toEqual({ space: SPACE });
    await setKindLandingSpace(key(toolId, conn), null);
    expect(
      (await readConnectionSync(toolId, conn)).get("record.playlist")?.intake
    ).toEqual({});
  });

  it("clearing it keeps the rules", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    await setKindIntake(key(toolId, conn), PROMOS as never);
    await setKindLandingSpace(key(toolId, conn), SPACE);
    await setKindLandingSpace(key(toolId, conn), null);
    expect(
      (await readConnectionSync(toolId, conn)).get("record.playlist")?.intake
    ).toEqual(PROMOS);
  });

  it("editing the rules never drops it", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    await setKindLandingSpace(key(toolId, conn), SPACE);
    await setKindIntake(key(toolId, conn), PROMOS as never);
    expect(
      (await readConnectionSync(toolId, conn)).get("record.playlist")?.intake
    ).toEqual({ ...PROMOS, space: SPACE });
  });

  it("another connection of the same row keeps its own", async () => {
    const toolId = await tool(CONFIG);
    const a = await connection();
    const b = await connection("owner-b");
    await setKindLandingSpace(key(toolId, a), SPACE);
    expect(
      (await readConnectionSync(toolId, b)).get("record.playlist")
    ).toBeUndefined();
  });

  it("says false when the tool row does not exist", async () => {
    const conn = await connection();
    await expect(
      setKindLandingSpace(key(randomUUID(), conn), SPACE)
    ).resolves.toBe(false);
  });
});

describe("declaredRecordRowsWhere: the tool rows that run declared records", () => {
  const rowsMatching = async () => {
    const out = await (holder.db as ReturnType<typeof drizzle>)
      .select({ id: tools.id })
      .from(tools)
      .where(declaredRecordRowsWhere);
    return out.map((r) => r.id).sort();
  };

  it("only a row with sync on and a record. key; a malformed row never breaks the read", async () => {
    const on = await tool({
      sync: { enabled: true, kinds: { "record.playlist": {}, event: {} } },
    });
    await tool({ sync: { enabled: false, kinds: { "record.playlist": {} } } });
    await tool({ sync: { enabled: true, kinds: { event: {}, contact: {} } } });
    await tool({ sync: { enabled: true, kinds: "record.playlist" } });
    await tool({ sync: { enabled: true, kinds: ["record.playlist"] } });
    await tool({ sync: { enabled: true } });
    await tool({ sync: "on" });
    await tool({});
    const second = await tool({
      sync: { enabled: true, kinds: { "record.track": { mapping: {} } } },
    });
    expect(await rowsMatching()).toEqual([on, second].sort());
  });
});

describe("setKindIntake", () => {
  it("stores this connection's rules in its record; the tool row is untouched", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    await expect(
      setKindIntake(
        { toolId, kind: "email.thread", connectionId: conn },
        PROMOS
      )
    ).resolves.toBe(true);
    expect(await toolMetadata(toolId)).toEqual(CONFIG);
    expect(await records()).toEqual([
      {
        kind: "email.thread",
        connection_id: conn,
        state: null,
        intake: PROMOS,
      },
    ]);
    const mine = await readConnectionSync(toolId, conn);
    expect(mine.get("email.thread")).toEqual({ state: {}, intake: PROMOS });
  });

  it("replaces only this connection's rules; its run state and another connection's rules stay", async () => {
    const toolId = await tool(CONFIG);
    const mine = await connection();
    const theirs = await connection("owner-b");
    const THEIRS = { exclude: [{ key: "theirs", label: "T", when: [] }] };
    await patchKindState(
      { toolId, kind: "email.thread", connectionId: mine },
      { cursor: "2026-12-01T00:00:00.000Z" }
    );
    await setKindIntake({ toolId, kind: "email.thread", connectionId: mine }, {
      exclude: [{ key: "old", label: "Old", when: [] }],
    } as never);
    await setKindIntake(
      { toolId, kind: "email.thread", connectionId: theirs },
      THEIRS as never
    );
    await setKindIntake(
      { toolId, kind: "email.thread", connectionId: mine },
      PROMOS as never
    );
    const byConn = new Map((await records()).map((r) => [r.connection_id, r]));
    expect(byConn.get(mine)).toMatchObject({
      state: { cursor: "2026-12-01T00:00:00.000Z" },
      intake: PROMOS,
    });
    expect(byConn.get(theirs)).toMatchObject({ state: null, intake: THEIRS });
  });

  it("says false when the tool row does not exist", async () => {
    const conn = await connection();
    await expect(
      setKindIntake(
        { toolId: randomUUID(), kind: "event", connectionId: conn },
        { exclude: [] }
      )
    ).resolves.toBe(false);
    expect(await records()).toEqual([]);
  });
});

describe("run state", () => {
  it("a run-state write merges and keeps the rules; a disconnect's clear keeps the rules and deletes an empty record", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    const other = await connection("owner-b");
    await setKindIntake(
      { toolId, kind: "email.thread", connectionId: conn },
      PROMOS as never
    );
    await patchKindState(
      { toolId, kind: "email.thread", connectionId: conn },
      { phase: "synced", cursor: "2026-12-02T00:00:00.000Z" }
    );
    await patchKindState(
      { toolId, kind: "email.thread", connectionId: conn },
      { error: null }
    );
    await patchKindState(
      { toolId, kind: "event", connectionId: conn },
      { phase: "failed" }
    );
    await patchKindState(
      { toolId, kind: "event", connectionId: other },
      { phase: "synced" }
    );
    let thread = (await readConnectionSync(toolId, conn)).get("email.thread");
    expect(thread).toEqual({
      // `error: null` clears `failure` with it (`normalizeKindStatePatch`).
      state: {
        phase: "synced",
        cursor: "2026-12-02T00:00:00.000Z",
        error: null,
        failure: null,
      },
      intake: PROMOS,
    });
    const states = await readToolKindStates(toolId);
    expect(states.get("event")?.get(conn)).toEqual({ phase: "failed" });
    expect(states.get("event")?.get(other)).toEqual({ phase: "synced" });

    await clearConnectionSyncState([conn]);
    thread = (await readConnectionSync(toolId, conn)).get("email.thread");
    expect(thread).toEqual({ state: {}, intake: PROMOS });
    // The event record of `conn` held only run state: gone. `other` stays.
    expect(await records()).toEqual([
      {
        kind: "email.thread",
        connection_id: conn,
        state: null,
        intake: PROMOS,
      },
      {
        kind: "event",
        connection_id: other,
        state: { phase: "synced" },
        intake: null,
      },
    ]);
    // A cleared state is not a connection that ran.
    expect((await readToolKindStates(toolId)).get("email.thread")).toBe(
      undefined
    );
    expect(await toolMetadata(toolId)).toEqual(CONFIG);
  });

  it("a connection removed mid-run: its state is cleared, and a late write brings no ghost row back (Sources wave 9783abbc, A7)", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    const key = { toolId, kind: "event", connectionId: conn };
    await expect(patchKindState(key, { phase: "fetching" })).resolves.toBe(
      true
    );
    // The disconnect: run state cleared, then the registry row soft-deleted.
    await clearConnectionSyncState([conn]);
    await client.query(`update secrets set deleted_at = now() where id = $1`, [
      conn,
    ]);
    // The run, still reading, advances and renews: nothing is written.
    await expect(patchKindState(key, { phase: "mapping" })).resolves.toBe(
      false
    );
    await expect(renewLease(key)).resolves.toBe(false);
    expect(await records()).toEqual([]);
  });

  it("the lease is taken once, held, taken over once expired, and hands over the record", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    const key = { toolId, kind: "email.thread", connectionId: conn };
    await setKindIntake(key, PROMOS as never);
    await patchKindState(key, { cursor: "2026-12-01T00:00:00.000Z" });

    const first = await acquireLease(key);
    expect(first?.intake).toEqual(PROMOS);
    expect(first?.state.cursor).toBe("2026-12-01T00:00:00.000Z");
    expect(Date.parse(first!.state.leaseUntil!)).toBeGreaterThan(Date.now());

    await expect(acquireLease(key)).resolves.toBeNull();

    await patchKindState(key, {
      leaseUntil: new Date(Date.now() - 1000).toISOString(),
    });
    const again = await acquireLease(key);
    expect(again?.state.cursor).toBe("2026-12-01T00:00:00.000Z");

    // A connection that never ran: the lease creates its record.
    const fresh = await connection();
    const created = await acquireLease({ ...key, connectionId: fresh });
    expect(Object.keys(created!.state)).toEqual(["leaseUntil"]);
    expect(created!.intake).toBeUndefined();
  });
});

describe("migration 0547 moves the state off the tool rows", () => {
  it("copies each connection's state and rules, drops a gone connection's leftovers, keeps config, and runs twice", async () => {
    const live = await connection();
    const rulesOnly = await connection("owner-b");
    const gone = randomUUID(); // no registry row
    const old = {
      other: 1,
      sync: {
        enabled: true,
        kinds: {
          "email.thread": {
            enabled: true,
            windowDays: 30,
            suggestedRules: { forums: { label: "Forums", when: [] } },
            connections: {
              [live]: { phase: "synced", cursor: "2026-12-01" },
              [gone]: { phase: "failed", error: "token revoked" },
              "not-a-uuid": { phase: "synced" },
            },
            intake: { [live]: PROMOS, [rulesOnly]: PROMOS },
          },
          event: { enabled: false, connections: {} },
          contact: "not an object",
        },
      },
    };
    const toolId = await tool(old);
    const untouched = await tool(CONFIG);

    await client.exec(MIGRATION);
    const moved = await records();
    await client.exec(MIGRATION);
    expect(await records()).toEqual(moved);

    expect(moved).toEqual(
      [
        {
          kind: "email.thread",
          connection_id: live,
          state: { phase: "synced", cursor: "2026-12-01" },
          intake: PROMOS,
        },
        {
          kind: "email.thread",
          connection_id: rulesOnly,
          state: null,
          intake: PROMOS,
        },
      ].sort((a, b) => (a.connection_id < b.connection_id ? -1 : 1))
    );
    expect(await toolMetadata(toolId)).toEqual({
      other: 1,
      sync: {
        enabled: true,
        kinds: {
          "email.thread": {
            enabled: true,
            windowDays: 30,
            suggestedRules: { forums: { label: "Forums", when: [] } },
          },
          event: { enabled: false },
          contact: "not an object",
        },
      },
    });
    expect(await toolMetadata(untouched)).toEqual(CONFIG);
  });
});

describe("bring a kind in again from a date (Sources wave 9783abbc S-B)", () => {
  const SINCE = "2026-12-10T00:00:00.000Z";
  const SAMPLE = { externalId: "t1", at: "2026-12-18T10:00:00.000Z" };
  const RUN = {
    phase: "synced",
    cursor: "2026-12-18T09:00:00.000Z",
    runStartedAt: "2026-12-18T09:00:00.000Z",
    pageToken: "p-7",
    recordsSince: null,
    lastRunAt: "2026-12-18T09:30:00.000Z",
    counts: { fetched: 100, created: 17, merged: 0, skipped: 83 },
    skipSamples: {
      "intake_rule:promotions": [SAMPLE],
      nothing_to_write: [{ ...SAMPLE, externalId: "t2" }],
    },
  };

  it("moves only the run position back to the date; the rules and every other record stay", async () => {
    const toolId = await tool(CONFIG);
    const mine = await connection();
    const theirs = await connection("owner-b");
    const key = { toolId, kind: "email.thread", connectionId: mine };
    await patchKindState(key, RUN as never);
    await setKindIntake(key, PROMOS as never);
    await patchKindState(
      { toolId, kind: "email.thread", connectionId: theirs },
      RUN as never
    );
    await patchKindState(
      { toolId, kind: "event", connectionId: mine },
      { cursor: RUN.cursor }
    );

    const out = await rereadKindFrom(key, SINCE);

    expect(out.ok).toBe(true);
    const byKey = new Map(
      (await records()).map((r) => [`${r.kind}|${r.connection_id}`, r])
    );
    expect(byKey.get(`email.thread|${mine}`)).toEqual({
      kind: "email.thread",
      connection_id: mine,
      state: {
        ...RUN,
        cursor: SINCE,
        recordsSince: SINCE,
        // The next run reads every item dated from here, edited or not.
        rereadFrom: SINCE,
        pageToken: null,
        runStartedAt: null,
        // A rule's samples are its evidence; a cause the read decided goes.
        skipSamples: { "intake_rule:promotions": [SAMPLE] },
      },
      // The person's rules: untouched.
      intake: PROMOS,
    });
    // Another connection of the same kind, and another kind: untouched.
    expect(byKey.get(`email.thread|${theirs}`)!.state).toEqual(RUN);
    expect(byKey.get(`event|${mine}`)!.state).toEqual({ cursor: RUN.cursor });
    expect(await toolMetadata(toolId)).toEqual(CONFIG);
  });

  it("a kind with no completed run is not moved (its first import comes first)", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    const key = { toolId, kind: "email.thread", connectionId: conn };
    await setKindIntake(key, PROMOS as never);
    await expect(rereadKindFrom(key, SINCE)).resolves.toEqual({
      ok: false,
      reason: "never_ran",
    });
    expect((await records())[0]!.state).toBeNull();
  });

  it("a run holding the kind: nothing is written", async () => {
    const toolId = await tool(CONFIG);
    const conn = await connection();
    const key = { toolId, kind: "email.thread", connectionId: conn };
    await patchKindState(key, RUN as never);
    const held = await acquireLease(key);
    expect(held).not.toBeNull();
    const before = (await records())[0]!.state;
    await expect(rereadKindFrom(key, SINCE)).resolves.toEqual({
      ok: false,
      reason: "busy",
    });
    expect((await records())[0]!.state).toEqual(before);
  });

  it("clears the first import's truncation only when the date reaches back over its window", () => {
    const now = Date.parse("2026-12-19T12:00:00.000Z");
    const truncated = {
      ...RUN,
      firstImportTruncated: { itemLimit: 100, windowDays: 30 },
    } as never;
    expect(
      rereadState(truncated, "2026-11-19T12:00:00.000Z", now)
        .firstImportTruncated
    ).toBeNull();
    expect(
      rereadState(truncated, "2026-12-10T00:00:00.000Z", now)
        .firstImportTruncated
    ).toEqual({ itemLimit: 100, windowDays: 30 });
  });
});

describe("migration 0623: existing connections keep what they bring", () => {
  it("saves an empty rule list where none is saved (SQL or json null, or an object without one), keeps saved lists, the space and any other value, and runs twice", async () => {
    const toolId = await tool(CONFIG);
    const [bare, jsonNull, spaced, ruled, broken] = [
      await connection(),
      await connection("owner-n"),
      await connection("owner-b"),
      await connection("owner-c"),
      await connection("owner-x"),
    ];
    const SPACE = "11111111-1111-4111-8111-111111111111";
    // `raw` is the intake as json text; null = SQL NULL.
    const insert = (conn: string, raw: string | null) =>
      client.query(
        `insert into connection_sync_state (tool_id, kind, connection_id, state, intake)
         values ($1, 'email.thread', $2, '{}'::jsonb, $3::jsonb)`,
        [toolId, conn, raw]
      );
    await insert(bare, null);
    await insert(jsonNull, "null");
    await insert(spaced, JSON.stringify({ space: SPACE }));
    await insert(ruled, JSON.stringify(PROMOS));
    await insert(broken, JSON.stringify(["not rules"]));

    await client.exec(SAVED_FOR_EXISTING);
    const once = await records();
    await client.exec(SAVED_FOR_EXISTING);
    expect(await records()).toEqual(once);

    const intakeOf = (conn: string) =>
      once.find((r) => r.connection_id === conn)?.intake;
    expect(intakeOf(bare)).toEqual({ exclude: [] });
    expect(intakeOf(jsonNull)).toEqual({ exclude: [] });
    expect(intakeOf(broken)).toEqual(["not rules"]);
    expect(intakeOf(spaced)).toEqual({ space: SPACE, exclude: [] });
    expect(intakeOf(ruled)).toEqual(PROMOS);
  });
});
