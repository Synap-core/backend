/**
 * A DROPPED BLOCKER IS RELEASED, NOT DELETED (links plan L5, decision
 * 0180ee35), through the REAL session blocker doors (`addSessionBlocker`,
 * `removeSessionBlocker`) and the REAL dependency read (`readDependencyState`)
 * on one PGlite built from every schema table, with the partial unique edge
 * (0521) the release needs. Only the log writer and the owed dispatch are
 * captured.
 *
 * Each case rules a wrong door out:
 *   - a drop keeps the row, released, with who, when and why, and the session
 *     no longer reads as blocked (a door that deletes again leaves no row:
 *     the negative control);
 *   - the pair links again as a NEW active row beside the released one;
 *   - a drop that names no reason (the older remove argument) is a release
 *     with the default words, never a delete;
 *   - a `replaces` edge dropped through the same door is released too.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));

import {
  addSessionBlocker,
  removeSessionBlocker,
} from "../../focus-sessions/session-blocked-by.js";
import {
  dropDependencyEdge,
  DROPPED_WITHOUT_REASON,
  readDependencyState,
} from "../dependency-links.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";

const USER = "user-l5";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status) values ($1, $2, 'work', 'active')`,
    [id, USER]
  );
  return id;
}

type Row = {
  id: string;
  state: string;
  released_by: string | null;
  released_at: string | null;
  release_reason: string | null;
};
const rowsOf = (from: string, to: string, type = "blocked_by") =>
  q<Row>(
    `select id, state, released_by, released_at, release_reason from links
       where from_id = $1 and to_id = $2 and link_type = $3
       order by created_at`,
    [from, to, type]
  ).then((r) => r.rows);

const blocked = (sessionId: string) =>
  readDependencyState({ kind: "session", id: sessionId }, USER).then(
    (s) => s.blocked
  );

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0521, held until 0495 ships in a release): a
  // released pair can be linked again. The DDL helper emits no index.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
}, 120_000);

describe("a dropped blocker is released, not deleted (L5)", () => {
  it("keeps the row with who, when and why; the session no longer waits on it", async () => {
    const [a, b] = [await session(), await session()];
    await expect(
      addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toMatchObject({ linked: true });
    expect(await blocked(a)).toBe(true);

    await expect(
      removeSessionBlocker({
        sessionId: a,
        blockerSessionId: b,
        userId: USER,
        reason: "Not needed after the re-plan",
      })
    ).resolves.toEqual({ removed: true });

    const rows = await rowsOf(a, b);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "released",
      released_by: USER,
      release_reason: "Not needed after the re-plan",
    });
    expect(rows[0]!.released_at).not.toBeNull();
    expect(await blocked(a)).toBe(false);
    // A second drop finds nothing holding: absent, never a second release.
    await expect(
      removeSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toEqual({ removed: false, reason: "no_edge" });
  });

  it("links the pair again as a new row; the released one stays", async () => {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "Paused for now",
    });
    await expect(
      addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toMatchObject({ linked: true, inserted: 1 });
    expect((await rowsOf(a, b)).map((r) => r.state)).toEqual([
      "released",
      "active",
    ]);
    expect(await blocked(a)).toBe(true);
  });

  it("a drop with no reason (the older remove argument) is a release in default words", async () => {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: DROPPED_WITHOUT_REASON,
      }),
    ]);
  });

  it("a replaces edge dropped through the same door is released too", async () => {
    const [retry, failed] = [await session(), await session()];
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
         values ($1, 'session', $2, 'session', $3, 'replaces', '{}'::jsonb, 'active', now())`,
      [randomUUID(), retry, failed]
    );
    await expect(
      dropDependencyEdge({
        edge: {
          fromType: "session",
          fromId: retry,
          toType: "session",
          toId: failed,
          linkType: "replaces",
        },
        userId: USER,
        reason: "The retry was abandoned",
      })
    ).resolves.toEqual({ removed: 1 });
    expect(await rowsOf(retry, failed, "replaces")).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: "The retry was abandoned",
      }),
    ]);
  });
});
