/**
 * `entities.window` — the cross-kind time window (decision 34706bfd), on
 * PGlite through the REAL procedure, the real read floor, the real project
 * lens, migration 0477 (its seed and backfill) and the real declaration door.
 * Nothing hand-built between the rows and the answer.
 *
 *   A is a member of spaces WS and WO and owns project P. B is another user
 *   whose pod-personal task, dated in the window, A must never see.
 *   Kinds: task (dueDate — seeded `due` by 0477), event (startDate / endDate —
 *   seeded `start` / `end`), decision (decidedAt — a history date, no role),
 *   sprint (`sprint-start`, declared `start` through the door mid-test),
 *   company with the ROLE `lead` (`nextFollowUpAt`, declared `at`).
 *
 * What this CANNOT see: production Postgres (DDL is generated from the
 * Drizzle tables; the plan test turns sequential scans off because the
 * fixture is a handful of rows — it proves the index CAN serve the read's
 * predicate shape, not the costs on a live pod).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { sql as drizzleSql } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import {
  declareTemporalRole,
  grantOfScope,
  runWithGrant,
} from "@synap/database";
// Registers the grant read provider the floors call (as the API does at
// load): without it a scoped grant reads deny-all, not narrowed.
import "../../access/grant-read.js";
import { router } from "../../trpc.js";
import { windowProcs } from "./window.js";
import { propertyDefsRouter } from "../property-defs.js";
import { timeWindowKindSql } from "../../services/time-window/read-time-window.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0477 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0477_temporal_role.sql"),
  "utf8"
);
const M0479 = readFileSync(
  resolve(
    HERE,
    "../../../../database/migrations/0479_property_index_by_database.sql"
  ),
  "utf8"
);

const testRouter = router({ window: windowProcs.window });

const A = randomUUID();
const B = randomUUID();
const WS = randomUUID();
const WO = randomUUID();
const P = randomUUID();
const TASK = randomUUID();
const EVENT = randomUUID();
const DECISION = randomUUID();
const SPRINT = randomUUID();
const COMPANY = randomUUID();
const LEAD = randomUUID();
const D_DUE = randomUUID();
const D_START = randomUUID();
const D_END = randomUUID();
const D_DECIDED = randomUUID();
const D_SPRINT = randomUUID();
const D_FOLLOW = randomUUID();

const T1 = randomUUID(); // task WS, in P, due 12-12, open
const T2 = randomUUID(); // task WS, in P, due 12-15, done
const T3 = randomUUID(); // task WS, NOT in P, due 12-13
const T4 = randomUUID(); // task WS, in P, due next month (outside)
const E1 = randomUUID(); // event WO, in P, 12-20 09:00–10:00
const D1 = randomUUID(); // decision WS, in P, decidedAt 12-11 (no role)
const S1 = randomUUID(); // sprint WS, in P, sprint-start 12-14
const X1 = randomUUID(); // task WS, in P, dueDate "soon"
const TB = randomUUID(); // B's pod-personal task, dated in the window
const C1 = randomUUID(); // company WS, in P, wearing `lead` (follow-up 12-16)

const FROM = "2026-12-10T00:00:00.000Z";
const TO = "2026-12-24T00:00:00.000Z";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const callerFor = (userId: string) =>
  testRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);

type Window = Awaited<ReturnType<ReturnType<typeof callerFor>["window"]>>;
const ids = (w: Window) => w.items.map((i) => i.id);

beforeAll(async () => {
  await h.client!.exec(`SET TIME ZONE 'UTC'`);
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await h.client!.exec(`
    create unique index profile_properties_pk on profile_properties (profile_id, property_def_id);
    create unique index entity_property_index_pk on entity_property_index (entity_id, property_def_id);
    create index entity_property_index_property_value_ts_idx on entity_property_index (property_def_id, value_ts);
  `);

  for (const u of [A, B]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      u,
      `${u}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
  }
  for (const ws of [WS, WO]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [ws, A]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, A]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,null,'P','active')`,
    [P, A]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope) values
       ($1,'task','Task','kind','system','workspace'),
       ($2,'event','Event','kind','system','workspace'),
       ($3,'decision','Decision','kind','system','workspace'),
       ($4,'sprint','Sprint','kind','system','workspace'),
       ($5,'company','Company','kind','system','workspace'),
       ($6,'lead','Lead','role','system','workspace')`,
    [TASK, EVENT, DECISION, SPRINT, COMPANY, LEAD]
  );
  await q(
    `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values
       ($1,'dueDate','date',null,null),
       ($2,'startDate','date',null,null),
       ($3,'endDate','date',null,null),
       ($4,'decidedAt','date',null,null),
       ($5,'sprint-start','date',null,null),
       ($6,'nextFollowUpAt','date',null,null)`,
    [D_DUE, D_START, D_END, D_DECIDED, D_SPRINT, D_FOLLOW]
  );
  for (const [profile, def] of [
    [TASK, D_DUE],
    [EVENT, D_START],
    [EVENT, D_END],
    [DECISION, D_DECIDED],
    [SPRINT, D_SPRINT],
    [LEAD, D_FOLLOW],
  ]) {
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
      [profile, def]
    );
  }
  for (const [id, user, ws, profile, slug, props, category] of [
    [T1, A, WS, TASK, "task", { dueDate: "2026-12-12" }, "open"],
    [T2, A, WS, TASK, "task", { dueDate: "2026-12-15" }, "done"],
    [T3, A, WS, TASK, "task", { dueDate: "2026-12-13" }, "open"],
    [T4, A, WS, TASK, "task", { dueDate: "2027-01-20" }, "open"],
    [
      E1,
      A,
      WO,
      EVENT,
      "event",
      { startDate: "2026-12-20T09:00:00Z", endDate: "2026-12-20T10:00:00Z" },
      null,
    ],
    [D1, A, WS, DECISION, "decision", { decidedAt: "2026-12-11" }, null],
    [S1, A, WS, SPRINT, "sprint", { "sprint-start": "2026-12-14" }, null],
    [X1, A, WS, TASK, "task", { dueDate: "soon" }, "open"],
    [TB, B, null, TASK, "task", { dueDate: "2026-12-12" }, "open"],
    [C1, A, WS, COMPANY, "company", {}, null],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version, status_category)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,1,$8)`,
      [
        id,
        user,
        ws,
        profile,
        slug,
        `t-${slug}`,
        JSON.stringify(props),
        category,
      ]
    );
  }
  for (const [src, user] of [
    [T1, A],
    [T2, A],
    [T4, A],
    [E1, A],
    [D1, A],
    [S1, A],
    [X1, A],
    [C1, A],
  ] as const) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,null,$3,$4,'belongs_to_project')`,
      [randomUUID(), user, src, P]
    );
  }
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, properties, metadata)
     values ($1,$2,$3,$4,$5,'qualified','active',$6::jsonb,'{}'::jsonb)`,
    [
      randomUUID(),
      C1,
      LEAD,
      A,
      WS,
      JSON.stringify({ nextFollowUpAt: "2026-12-16" }),
    ]
  );

  // The migration on a pod that already holds these records: it seeds the
  // roles the names meant (task, event) and backfills the index from them.
  await h.client!.exec(M0477);
  // The database keeps the index from here on (trigger on entities).
  await h.client!.exec(M0479);
}, 120_000);

const window = (input: Record<string, unknown>) =>
  callerFor(A).window({ from: FROM, to: TO, ...input } as never);

describe("entities.window — every record dated in a window, across kinds", () => {
  it("the migration's seed and backfill already answer for the seeded kinds", async () => {
    const w = await window({ projectId: P });
    expect(ids(w)).toEqual([T1, T2, E1]);
    expect(w.temporalFields).toBe(3);
  });

  it("declaring a role (a kind and a role-profile) puts their records in the window", async () => {
    const db = h.db as Parameters<typeof declareTemporalRole>[0];
    expect(
      await declareTemporalRole(db, {
        profileId: SPRINT,
        propertySlug: "sprint-start",
        role: "start",
      })
    ).toMatchObject({ status: "declared", indexRows: 1 });
    expect(
      await declareTemporalRole(db, {
        profileId: LEAD,
        propertySlug: "nextFollowUpAt",
        role: "at",
      })
    ).toMatchObject({ status: "declared" });

    const w = await window({ projectId: P });
    // Earliest match first; a history date (D1), a value that is not a date
    // (X1), a record outside the window (T4), outside the project (T3) and
    // another person's (TB) never show.
    expect(ids(w)).toEqual([T1, S1, T2, C1, E1]);
    const byId = new Map(w.items.map((i) => [i.id, i]));
    expect(byId.get(E1)!.matched).toEqual([
      {
        at: "2026-12-20T09:00:00.000Z",
        field: "startDate",
        role: "start",
        via: "kind",
      },
      {
        at: "2026-12-20T10:00:00.000Z",
        field: "endDate",
        role: "end",
        via: "kind",
      },
    ]);
    expect(byId.get(S1)!.matched).toEqual([
      {
        at: "2026-12-14T00:00:00.000Z",
        day: "2026-12-14",
        field: "sprint-start",
        role: "start",
        via: "kind",
      },
    ]);
    // A role's date is one more match on the entity, with the FACET's status.
    expect(byId.get(C1)!.matched).toEqual([
      expect.objectContaining({
        at: "2026-12-16T00:00:00.000Z",
        field: "nextFollowUpAt",
        role: "at",
        via: "role",
        roleSlug: "lead",
        status: "qualified",
        statusCategory: "active",
      }),
    ]);
    expect(byId.get(T1)).toMatchObject({
      kind: "task",
      workspaceId: WS,
      statusCategory: "open",
    });
    // Lean by default: no properties ride along.
    expect("properties" in byId.get(T1)!).toBe(false);
    expect(w.truncated).toBe(false);
  });

  it("a space scope is that space; space × project is their intersection", async () => {
    expect(ids(await window({ workspaceId: WS }))).toEqual([
      T1,
      T3,
      S1,
      T2,
      C1,
    ]);
    expect(ids(await window({ workspaceId: WO }))).toEqual([E1]);
    expect(ids(await window({ workspaceId: WS, projectId: P }))).toEqual([
      T1,
      S1,
      T2,
      C1,
    ]);
  });

  it("a key granted one space reads only that space's records (the floor carries the grant)", async () => {
    const scoped = await runWithGrant(
      grantOfScope({ permissions: ["entity.*.read"], workspaceIds: [WO] }),
      () => window({ projectId: P })
    );
    expect(ids(scoped)).toEqual([E1]);
  });

  it("statusCategory keeps only records (or a role's facets) in those categories", async () => {
    expect(
      ids(await window({ projectId: P, statusCategory: ["open"] }))
    ).toEqual([T1]);
    expect(
      ids(await window({ projectId: P, statusCategory: ["done", "active"] }))
    ).toEqual([T2, C1]);
  });

  it("limit cuts by match and says so", async () => {
    const w = await window({ projectId: P, limit: 2 });
    expect(ids(w)).toEqual([T1, S1]);
    expect(w.truncated).toBe(true);
  });

  it("a window is bounded: inverted, empty, over 93 days, or with no scope is a 400", async () => {
    await expect(
      window({ projectId: P, from: TO, to: FROM })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      window({ projectId: P, from: FROM, to: FROM })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      window({ projectId: P, to: "2027-03-14T00:00:00.000Z" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // THE refusal past a cap: the cap (TIME_READ_CAPS.dated.wideDays) and
    // how to read more.
    await expect(
      window({ projectId: P, to: "2027-03-14T00:00:00.000Z" })
    ).rejects.toThrow(
      /at most 93 days for its scope: ask for consecutive windows/
    );
    expect(
      (await window({ projectId: P, to: "2027-03-13T00:00:00.000Z" })).items
        .length
    ).toBeGreaterThan(0);
    await expect(window({})).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(window({ workspaceId: randomUUID() })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("an empty window and a failed read are different answers", async () => {
    const empty = await window({
      projectId: P,
      from: "2030-01-01T00:00:00.000Z",
      to: "2030-01-10T00:00:00.000Z",
    });
    expect(empty.items).toEqual([]);
    expect(empty.temporalFields).toBe(5);

    await h.client!.exec(
      `alter table entity_property_index rename to epi_gone`
    );
    try {
      await expect(window({ projectId: P })).rejects.toThrow();
    } finally {
      await h.client!.exec(
        `alter table epi_gone rename to entity_property_index`
      );
    }
  });

  it("a rescheduled synced event moves in the window (the calendar sync's own write)", async () => {
    await import("../../services/event-sync/run-gcal-import.js");
    const { getSyncKinds } =
      await import("../../services/event-sync/sync-kind-registry.js");
    const gcal = getSyncKinds("google").find((k) => k.kind === "event")!;
    const moved = {
      profileSlug: "event",
      title: "t-event",
      properties: {
        startDate: "2027-01-05T09:00:00Z",
        endDate: "2027-01-05T10:00:00Z",
      },
    };
    // The runner hands the refresh its write's transaction; here, the db.
    expect(
      await gcal.refreshExisting!(
        E1,
        moved as never,
        {} as never,
        h.db as never
      )
    ).toBe(true);
    try {
      expect(ids(await window({ projectId: P }))).not.toContain(E1);
      const jan = await window({
        projectId: P,
        from: "2027-01-01T00:00:00.000Z",
        to: "2027-01-10T00:00:00.000Z",
      });
      expect(jan.items.find((i) => i.id === E1)?.matched).toEqual([
        {
          at: "2027-01-05T09:00:00.000Z",
          field: "startDate",
          role: "start",
          via: "kind",
        },
        {
          at: "2027-01-05T10:00:00.000Z",
          field: "endDate",
          role: "end",
          via: "kind",
        },
      ]);
    } finally {
      await gcal.refreshExisting!(
        E1,
        {
          ...moved,
          properties: {
            startDate: "2026-12-20T09:00:00Z",
            endDate: "2026-12-20T10:00:00Z",
          },
        } as never,
        {} as never,
        h.db as never
      );
    }
    expect(ids(await window({ projectId: P }))).toContain(E1);
  });

  it("an all-day date lands on its own day in the reader's zone", async () => {
    // T1 is due "2026-12-12" (no time): Dec 12 in New York is
    // [12-12T05:00Z, 12-13T05:00Z); Dec 11 there ends at 12-12T05:00Z.
    const dec12 = await window({
      workspaceId: WS,
      from: "2026-12-12T05:00:00.000Z",
      to: "2026-12-13T05:00:00.000Z",
      timeZone: "America/New_York",
    });
    expect(ids(dec12)).toContain(T1);
    expect(dec12.items.find((i) => i.id === T1)?.matched[0]).toMatchObject({
      day: "2026-12-12",
      field: "dueDate",
    });
    const dec11 = await window({
      workspaceId: WS,
      from: "2026-12-11T05:00:00.000Z",
      to: "2026-12-12T05:00:00.000Z",
      timeZone: "America/New_York",
    });
    expect(ids(dec11)).not.toContain(T1);
    // An evening west of UTC (finding 0ed0393e): 22:00-24:00 on Dec 12 in
    // Honolulu (UTC-10) is [12-13T08:00Z, 12-13T10:00Z); T1's day value sits
    // at 12-12T00:00Z, 32 h before the window starts. A scan that reaches
    // back only 1 day never sees it.
    const honoluluEvening = await window({
      workspaceId: WS,
      from: "2026-12-13T08:00:00.000Z",
      to: "2026-12-13T10:00:00.000Z",
      timeZone: "Pacific/Honolulu",
    });
    expect(ids(honoluluEvening)).toContain(T1);
    await expect(
      window({ workspaceId: WS, timeZone: "Mars/Olympus" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a span covering the whole window overlaps it (start < to AND end >= from)", async () => {
    const E2 = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version)
       values ($1,$2,$3,$4,'event','t-quarter',$5::jsonb,1)`,
      [
        E2,
        A,
        WO,
        EVENT,
        JSON.stringify({
          startDate: "2026-11-01T09:00:00Z",
          endDate: "2027-02-01T18:00:00Z",
        }),
      ]
    );
    try {
      const w = await window({ workspaceId: WO });
      expect(ids(w)).toEqual([E2, E1]);
      expect(w.items[0]).toMatchObject({
        id: E2,
        matched: [],
        span: {
          start: { at: "2026-11-01T09:00:00.000Z", field: "startDate" },
          end: { at: "2027-02-01T18:00:00.000Z", field: "endDate" },
        },
      });
      // Before the window starts it is not there.
      const sept = await window({
        workspaceId: WO,
        from: "2026-09-01T00:00:00.000Z",
        to: "2026-10-01T00:00:00.000Z",
      });
      expect(ids(sept)).not.toContain(E2);
    } finally {
      await q(`delete from entities where id = $1`, [E2]);
    }
  });

  it("a key whose grant reads nothing in the space is refused, not given an empty window", async () => {
    await expect(
      runWithGrant(
        grantOfScope({ permissions: ["entity.*.read"], workspaceIds: [WO] }),
        () => window({ workspaceId: WS })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the kinds and spans halves are each ONE range scan of the (property_def_id, value_ts) index", async () => {
    const { kinds, spans } = await timeWindowKindSql({
      userId: A,
      projectId: P,
      from: new Date(FROM),
      to: new Date(TO),
    });
    expect(kinds).not.toBeNull();
    expect(spans).not.toBeNull();
    const db = h.db as {
      execute: (q: unknown) => Promise<{ rows: Array<Record<string, string>> }>;
    };
    await h.client!.exec(`set enable_seqscan = off`);
    try {
      for (const query of [kinds, spans]) {
        const plan = (await db.execute(drizzleSql`EXPLAIN ${query}`)).rows
          .map((r) => Object.values(r)[0])
          .join("\n");
        expect(plan).toMatch(
          /Index (Only )?Scan using entity_property_index_property_value_ts_idx/
        );
        expect(plan).toMatch(/value_ts >=/);
        expect(plan).not.toMatch(/Seq Scan on entity_property_index/);
      }
    } finally {
      await h.client!.exec(`set enable_seqscan = on`);
    }
  });
});

describe("the reader's own zone and the temporal-role door (lane timezone)", () => {
  it("with no timeZone, an all-day date is cut in the reader's stored zone", async () => {
    // A lives in New York (users.timezone). T1 is due "2026-12-12", all day:
    // in New York that day is [12-12T05:00Z, 12-13T05:00Z). Read in UTC it
    // would be [12-12T00:00Z, 12-13T00:00Z) and overlap Dec 11 New York.
    await q(`update users set timezone = 'America/New_York' where id = $1`, [
      A,
    ]);
    try {
      const dec11 = await window({
        workspaceId: WS,
        from: "2026-12-11T05:00:00.000Z",
        to: "2026-12-12T05:00:00.000Z",
      });
      expect(ids(dec11)).not.toContain(T1);
      const dec12 = await window({
        workspaceId: WS,
        from: "2026-12-12T05:00:00.000Z",
        to: "2026-12-13T05:00:00.000Z",
      });
      expect(ids(dec12)).toContain(T1);
      // A zone the caller names still wins over the stored one.
      const dec11Utc = await window({
        workspaceId: WS,
        from: "2026-12-11T05:00:00.000Z",
        to: "2026-12-12T05:00:00.000Z",
        timeZone: "UTC",
      });
      expect(ids(dec11Utc)).toContain(T1);
    } finally {
      await q(`update users set timezone = 'UTC' where id = $1`, [A]);
    }
  });

  it("declaring a role on an EXISTING date field (propertyDefs.update) indexes its records at once", async () => {
    // A kind of space WS (A owns WS, so A owns its schema) with a date field
    // that already holds a value, and no role: the window cannot see it.
    const MEETING = randomUUID();
    const D_HELD = randomUUID();
    const M1 = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id)
       values ($1,'meeting','Meeting','kind','workspace','workspace',$2)`,
      [MEETING, WS]
    );
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values ($1,'heldAt','date',$2,null)`,
      [D_HELD, MEETING]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
      [MEETING, D_HELD]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version)
       values ($1,$2,$3,$4,'meeting','m',$5::jsonb,1)`,
      [M1, A, WS, MEETING, JSON.stringify({ heldAt: "2026-12-18T15:00:00Z" })]
    );
    expect(ids(await window({ workspaceId: WS }))).not.toContain(M1);

    const defs = propertyDefsRouter.createCaller({
      authenticated: true,
      userId: A,
      workspaceId: WS,
      db: h.db,
    } as never);
    const res = await defs.update({
      id: D_HELD,
      temporalRole: { profileId: MEETING, role: "at" },
    });
    expect(res.temporalRole).toMatchObject({
      status: "declared",
      indexRows: 1,
    });

    const w = await window({ workspaceId: WS });
    expect(ids(w)).toContain(M1);
    expect(w.items.find((i) => i.id === M1)?.matched[0]).toMatchObject({
      at: "2026-12-18T15:00:00.000Z",
      field: "heldAt",
      role: "at",
      via: "kind",
    });

    // A field that is not a date is refused, and nothing moves.
    const D_ROOM = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values ($1,'room','string',$2,null)`,
      [D_ROOM, MEETING]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,1,false)`,
      [MEETING, D_ROOM]
    );
    await expect(
      defs.update({
        id: D_ROOM,
        temporalRole: { profileId: MEETING, role: "due" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // B owns nothing in WS: the kind's schema is not B's to change.
    await expect(
      propertyDefsRouter
        .createCaller({
          authenticated: true,
          userId: B,
          workspaceId: WS,
          db: h.db,
        } as never)
        .update({
          id: D_HELD,
          temporalRole: { profileId: MEETING, role: null },
        })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ids(await window({ workspaceId: WS }))).toContain(M1);
  });
});
