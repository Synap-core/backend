/**
 * The temporal role (decision 34706bfd, option A), on PGlite through the real
 * doors and migrations 0477 (the role) and 0479 (the database keeps the
 * index: a trigger on `entities`, one door `synap_index_entity`):
 *   - `declareTemporalRole`: declares a role on a DATE property linked to the
 *     profile, re-derives `entity_property_index` for the profile and its
 *     descendants (a value that is not a date and a deleted record are left
 *     out), refuses a non-date, an unlinked slug, an unknown role and a role an
 *     ancestor gives another property; one property per role (a second
 *     declaration MOVES the role and its index rows); `keepExisting` is
 *     fill-only; `null` clears and drops the rows, EXCEPT for a descendant
 *     that declares the role itself;
 *   - the index WRITER is the database: an entity INSERT or a raw-SQL UPDATE
 *     of its properties re-derives its rows in the same statement; a date is
 *     indexed because its kind declares a role, not because of its name; a
 *     date that is not real (2026-02-30) is not indexed; a date with no
 *     offset is read in UTC whatever the session's zone (one parser rule);
 *   - the rule the database writes by (`synap_property_is_indexed`) is the
 *     rule the readers trust (`isIndexedProperty`), over every slug, value
 *     type and role;
 *   - the MERGE path (`PropertyMergingService`) derives `indexed` from the
 *     declaration and never reads `entity_property_index`.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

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
        const schema = await import("../../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../../client-pg.js", async () => {
  const db = await h.init();
  return { db, sql: undefined, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../schema/index.js";
import { declareTemporalRole } from "./declare-temporal-role.js";
import {
  INDEXED_PROPERTY_SLUGS,
  isIndexedProperty,
} from "../property-index-service.js";
import {
  TEMPORAL_ROLES,
  type TemporalRole,
} from "../../utils/temporal-role.js";
import { PropertyMergingService } from "../property-merging-service.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0477 = readFileSync(
  resolve(HERE, "../../../migrations/0477_temporal_role.sql"),
  "utf8"
);
const M0479 = readFileSync(
  resolve(HERE, "../../../migrations/0479_property_index_by_database.sql"),
  "utf8"
);

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};
function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const db = () => h.db as Parameters<typeof declareTemporalRole>[0];

const TASK = randomUUID();
const SUBTASK = randomUUID();
const SPRINT = randomUUID();
const EVENTISH = randomUUID();
const D_DUE = randomUUID(); // dueDate (date)
const D_DEADLINE = randomUUID(); // deadline (date)
const D_TITLE = randomUUID(); // title (string)
const D_START = randomUUID(); // sprint-start (date)
const D_NOTES = randomUUID(); // notes (string)
const D_DECIDED = randomUUID(); // decidedAt (date, a history date)
const D_SUBDUE = randomUUID(); // subDue (date)
const T1 = randomUUID();
const ST1 = randomUUID();
const S1 = randomUUID();
const S2 = randomUUID();
const S3 = randomUUID();

const indexRows = async (defId: string) =>
  (
    await q<{ entity_id: string; value_ts: Date }>(
      `select entity_id, value_ts from entity_property_index where property_def_id = $1 order by entity_id`,
      [defId]
    )
  ).map((r) => [r.entity_id, new Date(r.value_ts).toISOString().slice(0, 10)]);
const roleOf = async (profileId: string, defId: string) =>
  (
    await q<{ temporal_role: string | null }>(
      `select temporal_role from profile_properties where profile_id = $1 and property_def_id = $2`,
      [profileId, defId]
    )
  )[0]?.temporal_role ?? null;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(`SET TIME ZONE 'UTC'`);
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one these doors read.
      }
    }
  }
  await h.client!.exec(`
    create unique index if not exists profile_properties_pk
      on profile_properties (profile_id, property_def_id);
    create unique index if not exists entity_property_index_pk
      on entity_property_index (entity_id, property_def_id);
  `);
  await h.client!.exec(M0477);
  await h.client!.exec(M0479);

  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, parent_profile_id) values
       ($1,'task','Task','kind','system',null),
       ($2,'subtask','Subtask','kind','system',$1),
       ($3,'sprint','Sprint','kind','system',null),
       ($4,'eventish','Eventish','kind','system',null)`,
    [TASK, SUBTASK, SPRINT, EVENTISH]
  );
  await q(
    `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values
       ($1,'dueDate','date',null,null),
       ($2,'deadline','date',$8,null),
       ($3,'title','string',null,null),
       ($4,'sprint-start','date',$9,null),
       ($5,'notes','string',$9,null),
       ($6,'decidedAt','date',null,null),
       ($7,'subDue','date',$10,null)`,
    [
      D_DUE,
      D_DEADLINE,
      D_TITLE,
      D_START,
      D_NOTES,
      D_DECIDED,
      D_SUBDUE,
      TASK,
      SPRINT,
      SUBTASK,
    ]
  );
  for (const [profile, def] of [
    [TASK, D_DUE],
    [TASK, D_DEADLINE],
    [TASK, D_TITLE],
    [SUBTASK, D_SUBDUE],
    [SUBTASK, D_DUE],
    [SPRINT, D_START],
    [SPRINT, D_NOTES],
    [SPRINT, D_DECIDED],
    [EVENTISH, D_DUE],
  ]) {
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
      [profile, def]
    );
  }
  for (const [id, profile, slug, props, deleted] of [
    [
      T1,
      TASK,
      "task",
      { dueDate: "2026-12-12", deadline: "2026-12-20" },
      false,
    ],
    [ST1, SUBTASK, "subtask", { dueDate: "2026-12-13" }, false],
    [S1, SPRINT, "sprint", { "sprint-start": "2026-12-14" }, false],
    [S2, SPRINT, "sprint", { "sprint-start": "soon" }, false],
    [S3, SPRINT, "sprint", { "sprint-start": "2026-12-15" }, true],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version, deleted_at)
       values ($1,'u',null,$2,$3,'e',$4::jsonb,1,$5)`,
      [id, profile, slug, JSON.stringify(props), deleted ? new Date() : null]
    );
  }
}, 120_000);

describe("declareTemporalRole — the one door", () => {
  it("declares a role on a date property and backfills the index from the records", async () => {
    const r = await declareTemporalRole(db(), {
      profileId: SPRINT,
      propertySlug: "sprint-start",
      role: "start",
    });
    expect(r).toMatchObject({ status: "declared", propertyDefId: D_START });
    expect(await roleOf(SPRINT, D_START)).toBe("start");
    // S2 ("soon") is not a date; S3 is deleted.
    expect(await indexRows(D_START)).toEqual([[S1, "2026-12-14"]]);
    expect(
      await declareTemporalRole(db(), {
        profileId: SPRINT,
        propertySlug: "sprint-start",
        role: "start",
      })
    ).toMatchObject({ status: "unchanged" });
  });

  it("refuses a non-date, an unlinked slug, and a role that is not one of the four", async () => {
    expect(
      await declareTemporalRole(db(), {
        profileId: SPRINT,
        propertySlug: "notes",
        role: "at",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/date/),
    });
    expect(
      await declareTemporalRole(db(), {
        profileId: SPRINT,
        propertySlug: "dueDate",
        role: "due",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/not linked/),
    });
    expect(
      await declareTemporalRole(db(), {
        profileId: SPRINT,
        propertySlug: "sprint-start",
        role: "when" as never,
      })
    ).toMatchObject({ status: "refused" });
    expect(await roleOf(SPRINT, D_NOTES)).toBeNull();
  });

  it("a parent's role covers its descendants' records", async () => {
    const r = await declareTemporalRole(db(), {
      profileId: TASK,
      propertySlug: "dueDate",
      role: "due",
    });
    expect(r).toMatchObject({ status: "declared", indexRows: 2 });
    expect(await indexRows(D_DUE)).toEqual(
      [
        [T1, "2026-12-12"],
        [ST1, "2026-12-13"],
      ].sort((a, b) => a[0].localeCompare(b[0]))
    );
  });

  it("one property per role: a second declaration moves the role and its index rows", async () => {
    const r = await declareTemporalRole(db(), {
      profileId: TASK,
      propertySlug: "deadline",
      role: "due",
    });
    expect(r).toMatchObject({ status: "declared", propertyDefId: D_DEADLINE });
    expect(await roleOf(TASK, D_DUE)).toBeNull();
    expect(await roleOf(TASK, D_DEADLINE)).toBe("due");
    expect(await indexRows(D_DUE)).toEqual([]);
    expect(await indexRows(D_DEADLINE)).toEqual([[T1, "2026-12-20"]]);
    // The database says it too: two `due` on one profile is refused.
    await expect(
      q(
        `update profile_properties set temporal_role = 'due' where profile_id = $1 and property_def_id = $2`,
        [TASK, D_DUE]
      )
    ).rejects.toThrow();
  });

  it("keepExisting is fill-only: never replaces a role the profile already holds", async () => {
    expect(
      await declareTemporalRole(db(), {
        profileId: TASK,
        propertySlug: "dueDate",
        role: "due",
        keepExisting: true,
      })
    ).toMatchObject({ status: "kept", existing: "deadline:due" });
    expect(await roleOf(TASK, D_DUE)).toBeNull();
  });

  it("refuses a role an ancestor already gives a different property", async () => {
    expect(
      await declareTemporalRole(db(), {
        profileId: SUBTASK,
        propertySlug: "subDue",
        role: "due",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/ancestor "task"/),
    });
  });

  it("null clears the role and drops its index rows", async () => {
    expect(
      await declareTemporalRole(db(), {
        profileId: TASK,
        propertySlug: "deadline",
        role: null,
      })
    ).toMatchObject({ status: "cleared", indexRows: 0 });
    expect(await indexRows(D_DEADLINE)).toEqual([]);
  });

  it("clearing an ancestor's role keeps the rows of a descendant that declares it itself", async () => {
    await declareTemporalRole(db(), {
      profileId: TASK,
      propertySlug: "dueDate",
      role: "due",
    });
    expect(
      await declareTemporalRole(db(), {
        profileId: SUBTASK,
        propertySlug: "dueDate",
        role: "due",
      })
    ).toMatchObject({ status: "declared" });
    expect((await indexRows(D_DUE)).map(([id]) => id).sort()).toEqual(
      [T1, ST1].sort()
    );
    await declareTemporalRole(db(), {
      profileId: TASK,
      propertySlug: "dueDate",
      role: null,
    });
    expect(await indexRows(D_DUE)).toEqual([[ST1, "2026-12-13"]]);
  });
});

describe("the index writer and the merge path read the declaration", () => {
  const insertEntity = async (
    id: string,
    profileId: string,
    slug: string,
    props: Record<string, unknown>
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version)
       values ($1,'u',null,$2,$3,'e',$4::jsonb,1)`,
      [id, profileId, slug, JSON.stringify(props)]
    );
  const rowsOf = async (entityId: string) =>
    (
      await q<{
        property_def_id: string;
        value_ts: Date;
        value_day: string | null;
      }>(
        `select property_def_id, value_ts, value_day::text as value_day
           from entity_property_index where entity_id = $1 order by property_def_id`,
        [entityId]
      )
    ).map((r) => [
      r.property_def_id,
      new Date(r.value_ts).toISOString(),
      r.value_day,
    ]);

  it("the database indexes an entity write in the same statement: a role date, never a date by its name", async () => {
    const entityId = randomUUID();
    await insertEntity(entityId, SPRINT, "sprint", {
      "sprint-start": "2026-12-16",
      decidedAt: "2026-12-01",
    });
    // The date arrives as a STRING (properties are JSON); an all-day one
    // carries its day.
    expect(await rowsOf(entityId)).toEqual([
      [D_START, "2026-12-16T00:00:00.000Z", "2026-12-16"],
    ]);

    // `dueDate` on a kind that gives it no role is NOT indexed (the old
    // hard-coded list indexed it by name).
    const other = randomUUID();
    await insertEntity(other, EVENTISH, "eventish", { dueDate: "2026-12-17" });
    expect(await rowsOf(other)).toEqual([]);
  });

  it("a raw-SQL rewrite of the properties moves the indexed date (no writer can bypass it)", async () => {
    const entityId = randomUUID();
    await insertEntity(entityId, SPRINT, "sprint", {
      "sprint-start": "2026-12-16",
    });
    await q(
      `update entities set properties = coalesce(properties, '{}'::jsonb) || $2::jsonb where id = $1`,
      [entityId, JSON.stringify({ "sprint-start": "2027-01-05T09:00:00Z" })]
    );
    expect(await rowsOf(entityId)).toEqual([
      [D_START, "2027-01-05T09:00:00.000Z", null],
    ]);
    // Inside the writer's transaction the row is already there: read-after-
    // write, and no later statement can leave the older date.
    await h.client!.exec(`begin`);
    try {
      await q(
        `update entities set properties = properties || '{"sprint-start":"2027-02-01T10:00:00Z"}'::jsonb where id = $1`,
        [entityId]
      );
      expect(await rowsOf(entityId)).toEqual([
        [D_START, "2027-02-01T10:00:00.000Z", null],
      ]);
    } finally {
      await h.client!.exec(`rollback`);
    }
    expect(await rowsOf(entityId)).toEqual([
      [D_START, "2027-01-05T09:00:00.000Z", null],
    ]);
  });

  it("one parser rule: a date that is not real is not indexed; a date with no offset is read in UTC", async () => {
    const bad = randomUUID();
    await insertEntity(bad, SPRINT, "sprint", { "sprint-start": "2026-02-30" });
    expect(await rowsOf(bad)).toEqual([]);

    await h.client!.exec(`SET TIME ZONE -5`);
    try {
      const local = randomUUID();
      await insertEntity(local, SPRINT, "sprint", {
        "sprint-start": "2026-12-16T09:00:00",
      });
      expect(await rowsOf(local)).toEqual([
        [D_START, "2026-12-16T09:00:00.000Z", null],
      ]);
    } finally {
      await h.client!.exec(`SET TIME ZONE 'UTC'`);
    }
  });

  it("the rule the database writes by is the rule the readers trust", async () => {
    const slugs = [...INDEXED_PROPERTY_SLUGS, "dueDate", "startDate", "notes"];
    const valueTypes = [
      "string",
      "number",
      "boolean",
      "date",
      "entity_id",
      "array",
    ];
    const roles: Array<TemporalRole | null> = [null, ...TEMPORAL_ROLES];
    let compared = 0;
    for (const slug of slugs) {
      for (const valueType of valueTypes) {
        for (const role of roles) {
          const [row] = await q<{ v: boolean }>(
            `select synap_property_is_indexed($1, $2, $3) as v`,
            [slug, valueType, role]
          );
          expect([slug, valueType, role, row.v]).toEqual([
            slug,
            valueType,
            role,
            isIndexedProperty({ slug, valueType, temporalRole: role }),
          ]);
          compared += 1;
        }
      }
    }
    expect(compared).toBeGreaterThan(200);
  });

  it("derives `indexed` from the declaration and never reads entity_property_index", async () => {
    const spy = vi.spyOn(h.client!, "query");
    try {
      const merged = await new PropertyMergingService(
        db()
      ).mergePropertiesFromProfiles([SPRINT], db());
      expect(merged.get("sprint-start")?.indexed).toBe(true);
      expect(merged.get("decidedAt")?.indexed).toBe(false);
      expect(merged.get("notes")?.indexed).toBe(false);
      const touched = spy.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("entity_property_index"));
      expect(touched).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});
