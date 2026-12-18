/**
 * The Data map's bubbles: `data.spaces` (frame contract 40) on PGlite,
 * through the REAL frame read table (`runFrameReadOp` → `readDataSpaces`)
 * and the real floors (`entityLensWhere`, `listableEntityWhere`, the
 * `relations` visibility rule, `userVisibleWhere` for the spaces).
 *
 *   W1, W2   Alice's spaces (W1 holds 2 notes and a task, W2 a note).
 *   W3       Alice's, archived, empty.
 *   WB       Bob's alone: Alice has no role there.
 *   P        Alice's pod-wide person (no space).
 *
 * Links: a W1 note → the W2 note (relation), the W2 note → the W1 task (a
 * field naming it), a W1 note → the W1 task (inside one space), the W1 task
 * → P (pod-wide), Bob's WB thing → Alice's W1 note (Bob's relation in WB).
 *
 * Rows, each ruling out a wrong outcome:
 *  - Alice pod-wide: W1 (3: note 2, task 1), W2 (1), the pod-wide bucket
 *    (1), W3 at 0 and archived (rules out "an empty space vanishes"); WB and
 *    its thing are absent (rules out "the map shows a space the viewer
 *    cannot read"); W1–W2 counts 2 (a relation and a field: rules out "a
 *    field link is not counted"; Bob's pod-wide relation and W2's overlay
 *    field are not: rules out "the relation floor or the field scope is
 *    skipped"), W1–pod-wide 1, the link inside W1 none, Bob's link none; no
 *    id of a thing crosses;
 *  - narrowed to no space at all: nothing (rules out "an empty list reads
 *    as the whole floor");
 *  - narrowed to W2 (`inSpaces`, a granted key): W2 alone, no link (its far
 *    end is not listed), no pod-wide bucket (rules out "a granted key sees
 *    the pod-wide things");
 *  - in W1's lens: W1 alone;
 *  - a viewer with no user: refused.
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; the
 * event repository (no-op); the read-only and audit middlewares.
 * Not seen: production Postgres plans (measured on the live pod, PR body).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";
import type { DataSpacesAnswer } from "@synap-core/types/cell-bridge";

const ALICE = randomUUID();
const BOB = randomUUID();
const W1 = randomUUID();
const W2 = randomUUID();
const W3 = randomUUID();
const WB = randomUUID();
const N1 = randomUUID();
const N2 = randomUUID();
const T1 = randomUUID();
const N3 = randomUUID(); // W2's note
const P = randomUUID(); // Alice's pod-wide person
const HIDDEN = randomUUID(); // Bob's thing in WB
const DEF = randomUUID();
const DEF_W2 = randomUUID(); // W2's own overlay field: not read pod-wide

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const asAlice = { authenticated: true, userId: ALICE, workspaceId: null };
const read = (
  ws: string | null = null,
  inSpaces?: string[]
): Promise<DataSpacesAnswer> =>
  runFrameReadOp(
    asAlice as unknown as Context,
    "data.spaces",
    {},
    ws,
    null,
    inSpaces ? { inSpaces } : {}
  ) as Promise<DataSpacesAnswer>;

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings, archived_at) values
       ($1,'Builder',$5,'{}'::jsonb,null), ($2,'Brand',$5,'{}'::jsonb,null),
       ($3,'Old',$5,'{}'::jsonb,now()), ($4,'Bob only',$6,'{}'::jsonb,null)`,
    [W1, W2, W3, WB, ALICE, BOB]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values
       ($1,$5,'owner'), ($2,$5,'owner'), ($3,$5,'owner'), ($4,$6,'owner')`,
    [W1, W2, W3, WB, ALICE, BOB]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values
       ($1,$7,$8,'note','N1'), ($2,$7,$8,'note','N2'), ($3,$7,$8,'task','T1'),
       ($4,$7,$9,'note','N3'), ($5,$7,null,'person','P'),
       ($6,$10,$11,'person','Hidden')`,
    [N1, N2, T1, N3, P, HIDDEN, ALICE, W1, W2, BOB, WB]
  );
  const rel = (s: string, t: string, ws: string | null, by: string) => [
    randomUUID(),
    by,
    ws,
    s,
    t,
  ];
  for (const [id, by, ws, s, t] of [
    rel(N1, N3, W1, ALICE),
    rel(N1, T1, W1, ALICE),
    rel(T1, P, null, ALICE),
    rel(HIDDEN, N1, WB, BOB),
    // Bob's own pod-wide link between two things Alice reads: a pod-wide
    // relation stays its author's, so it is not counted for Alice.
    rel(N2, N3, null, BOB),
  ]) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_kind, target_kind, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,'entity','entity',$4,$5,'relates_to')`,
      [id, by, ws, s, t]
    );
  }
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1,'blocks','entity_id','{}'::jsonb)`,
    [DEF]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, workspace_id) values ($1,'mentions_w2','entity_id','{}'::jsonb,$2)`,
    [DEF_W2, W2]
  );
  await q(
    `insert into entity_property_index (entity_id, property_def_id, value_entity_id) values ($1,$2,$3), ($4,$5,$6)`,
    [N3, DEF, T1, N3, DEF_W2, N1]
  );
});

describe("data.spaces", () => {
  it("counts the viewer's things by space and kind, keeps an empty space, and counts the links between spaces", async () => {
    const a = await read();
    const by = new Map(a.spaces.map((s) => [s.id, s]));
    expect(by.get(W1)).toEqual({
      id: W1,
      name: "Builder",
      archived: false,
      count: 3,
      kinds: [
        { kind: "note", count: 2 },
        { kind: "task", count: 1 },
      ],
    });
    expect(by.get(W2)).toMatchObject({ name: "Brand", count: 1 });
    expect(by.get(null)).toMatchObject({ name: null, count: 1 });
    expect(by.get(W3)).toEqual({
      id: W3,
      name: "Old",
      archived: true,
      count: 0,
      kinds: [],
    });
    expect(by.has(WB)).toBe(false);
    expect(a.total).toBe(5);
    const link = (x: string | null, y: string | null) =>
      a.links.find(
        (l) =>
          (l.source === x && l.target === y) ||
          (l.source === y && l.target === x)
      )?.count;
    expect(link(W1, W2)).toBe(2);
    expect(link(W1, null)).toBe(1);
    expect(a.links).toHaveLength(2);
    const text = JSON.stringify(a);
    for (const id of [N1, N2, T1, N3, P, HIDDEN, WB]) {
      expect(text).not.toContain(id);
    }
    expect(a.cut).toBe(false);
  });

  it("narrowed to the spaces a granted key reads: those alone, no pod-wide things", async () => {
    const a = await read(null, [W2]);
    expect(a.spaces).toEqual([
      {
        id: W2,
        name: "Brand",
        archived: false,
        count: 1,
        kinds: [{ kind: "note", count: 1 }],
      },
    ]);
    expect(a.links).toEqual([]);
    expect(a.total).toBe(1);
  });

  it("narrowed to no space at all: nothing", async () => {
    const a = await read(null, []);
    expect(a.spaces).toEqual([]);
    expect(a.links).toEqual([]);
    expect(a.total).toBe(0);
  });

  it("in a space's lens: that space alone", async () => {
    const a = await read(W1);
    expect(a.spaces.map((s) => s.id)).toEqual([W1]);
    expect(a.total).toBe(3);
  });

  it("a viewer with no user is refused", async () => {
    await expect(
      runFrameReadOp(
        { authenticated: false, userId: null, workspaceId: null } as never,
        "data.spaces",
        {},
        null
      )
    ).rejects.toThrow();
  });
});
