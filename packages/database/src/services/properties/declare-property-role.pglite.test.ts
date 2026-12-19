/**
 * The property role (founder decision D1), on PGlite through the real doors
 * and migrations 0477 (the temporal role), 0479 (the index trigger and its one
 * door) and 0551 (the semantic role):
 *   - `declarePropertyRole` sends each role to its ONE store: a date role to
 *     `declareTemporalRole` (its reindex included), `amount | reference |
 *     title | identifier` to `semantic_role`, `status` refused (the lifecycle's
 *     own door);
 *   - the semantic half: a value type that cannot hold the role, an unlinked
 *     slug, a link that is the lifecycle or holds a date role, a role an
 *     ancestor gives another field are refused; one property per role (a
 *     second declaration MOVES it); `keepExisting` is fill-only; `null` clears
 *     whichever role the field holds;
 *   - `declareTemporalRole` now refuses a field that holds a semantic role
 *     (one role per field), `kept` under `keepExisting`;
 *   - the effective properties (`getEffectiveProperties`) carry the semantic
 *     role, the nearest declaration winning, and `propertyRoleOf` reads the
 *     ONE role a field holds from the three stores;
 *   - a template's roles (`applyTemplatePropertyRoles`): declared, refused
 *     with why (a `status` that is not the lifecycle, an unknown role), kept
 *     on a reused kind.
 *
 * Rows rule out: a date role written to `semantic_role` (two stores, the
 * window blind to it); `status` stored twice; a field holding two roles; a
 * child adding a second `amount` through inheritance; a template overwriting a
 * role a person set.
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
import { declarePropertyRole } from "./declare-property-role.js";
import { declareTemporalRole } from "../temporal/declare-temporal-role.js";
import { ProfileResolutionService } from "../profile-resolution-service.js";
import { propertyRoleOf } from "../../utils/property-role.js";
import {
  applyTemplatePropertyRoles,
  emptyTemplatePropertyRolesReport,
} from "../../utils/apply-template-property-roles.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (f: string) =>
  readFileSync(resolve(HERE, "../../../migrations", f), "utf8");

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
const db = () => h.db as Parameters<typeof declarePropertyRole>[0];

const QUOTE = randomUUID(); // a kind with money and a number
const ROUSH = randomUUID(); // a child of QUOTE
const OTHER = randomUUID(); // a kind for the template pass
const D_TOTAL = randomUUID(); // total (number)
const D_FEE = randomUUID(); // fee (number)
const D_REF = randomUUID(); // ref (string)
const D_LABEL = randomUUID(); // label (string)
const D_FLAG = randomUUID(); // flag (boolean)
const D_STATUS = randomUUID(); // status (string): QUOTE's lifecycle
const D_SENT = randomUUID(); // sentAt (date)
const D_CHILD_TOTAL = randomUUID(); // childTotal (number), on ROUSH
const D_O_NAME = randomUUID(); // name (string), on OTHER
const D_O_CODE = randomUUID(); // code (string), on OTHER
const D_O_STATE = randomUUID(); // state (string), on OTHER: its lifecycle

const semanticOf = async (profileId: string, defId: string) =>
  (
    await q<{ semantic_role: string | null }>(
      `select semantic_role from profile_properties where profile_id = $1 and property_def_id = $2`,
      [profileId, defId]
    )
  )[0]?.semantic_role ?? null;
const temporalOf = async (profileId: string, defId: string) =>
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
  await h.client!.exec(migration("0477_temporal_role.sql"));
  await h.client!.exec(migration("0479_property_index_by_database.sql"));
  await h.client!.exec(migration("0551_property_semantic_role.sql"));

  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, parent_profile_id) values
       ($1,'quote','Quote','kind','system',null),
       ($2,'rush-quote','Rush quote','kind','system',$1),
       ($3,'other','Other','kind','system',null)`,
    [QUOTE, ROUSH, OTHER]
  );
  for (const [defId, slug, type, owner] of [
    [D_TOTAL, "total", "number", QUOTE],
    [D_FEE, "fee", "number", QUOTE],
    [D_REF, "ref", "string", QUOTE],
    [D_LABEL, "label", "string", QUOTE],
    [D_FLAG, "flag", "boolean", QUOTE],
    [D_STATUS, "status", "string", QUOTE],
    [D_SENT, "sentAt", "date", QUOTE],
    [D_CHILD_TOTAL, "childTotal", "number", ROUSH],
    [D_O_NAME, "name", "string", OTHER],
    [D_O_CODE, "code", "string", OTHER],
    [D_O_STATE, "state", "string", OTHER],
  ] as const) {
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id) values ($1,$2,$3,$4,null)`,
      [defId, slug, type, owner]
    );
  }
  for (const [profile, def, lifecycle] of [
    [QUOTE, D_TOTAL, false],
    [QUOTE, D_FEE, false],
    [QUOTE, D_REF, false],
    [QUOTE, D_LABEL, false],
    [QUOTE, D_FLAG, false],
    [QUOTE, D_STATUS, true],
    [QUOTE, D_SENT, false],
    [ROUSH, D_CHILD_TOTAL, false],
    [OTHER, D_O_NAME, false],
    [OTHER, D_O_CODE, false],
    [OTHER, D_O_STATE, true],
  ] as const) {
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,$3)`,
      [profile, def, lifecycle]
    );
  }
}, 120_000);

describe("declarePropertyRole — each role to its one store", () => {
  it("a semantic role goes to semantic_role; the same again is unchanged", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "total",
        role: "amount",
      })
    ).toMatchObject({ status: "declared", propertyDefId: D_TOTAL });
    expect(await semanticOf(QUOTE, D_TOTAL)).toBe("amount");
    expect(await temporalOf(QUOTE, D_TOTAL)).toBeNull();
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "total",
        role: "amount",
      })
    ).toMatchObject({ status: "unchanged" });
  });

  it("a date role goes to the temporal door, never to semantic_role", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "sentAt",
        role: "at",
      })
    ).toMatchObject({ status: "declared", propertyDefId: D_SENT });
    expect(await temporalOf(QUOTE, D_SENT)).toBe("at");
    expect(await semanticOf(QUOTE, D_SENT)).toBeNull();
  });

  it("status is refused: it is the lifecycle, declared through its own door", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "label",
        role: "status",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/lifecycle/),
    });
    expect(await semanticOf(QUOTE, D_LABEL)).toBeNull();
  });

  it("refuses a value type that cannot hold the role, an unlinked slug, an unknown role", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "label",
        role: "amount",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/needs number/),
    });
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "flag",
        role: "identifier",
      })
    ).toMatchObject({ status: "refused" });
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "name",
        role: "title",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/not linked/),
    });
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "ref",
        role: "price" as never,
      })
    ).toMatchObject({ status: "refused" });
    expect(await semanticOf(QUOTE, D_LABEL)).toBeNull();
    expect(await semanticOf(QUOTE, D_FLAG)).toBeNull();
  });

  it("one role per field: the lifecycle and a date field are refused a semantic role, and back", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "status",
        role: "title",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/lifecycle/),
    });
    // sentAt holds `at` (above): no semantic role on top. sentAt is a date, so
    // the value-type rule would refuse too; the order says which one answers.
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "sentAt",
        role: "reference",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/at date/),
    });
    // And the temporal door refuses a field that holds a semantic role.
    await declarePropertyRole(db(), {
      profileId: QUOTE,
      propertySlug: "ref",
      role: "reference",
    });
    await q(`update property_defs set value_type = 'date' where id = $1`, [
      D_REF,
    ]);
    try {
      expect(
        await declareTemporalRole(db(), {
          profileId: QUOTE,
          propertySlug: "ref",
          role: "due",
        })
      ).toMatchObject({
        status: "refused",
        reason: expect.stringMatching(/reference/),
      });
      expect(
        await declareTemporalRole(db(), {
          profileId: QUOTE,
          propertySlug: "ref",
          role: "due",
          keepExisting: true,
        })
      ).toMatchObject({ status: "kept", existing: "ref:reference" });
      expect(await temporalOf(QUOTE, D_REF)).toBeNull();
    } finally {
      await q(`update property_defs set value_type = 'string' where id = $1`, [
        D_REF,
      ]);
    }
  });

  it("one property per role: a second declaration moves it", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "fee",
        role: "amount",
      })
    ).toMatchObject({ status: "declared", propertyDefId: D_FEE });
    expect(await semanticOf(QUOTE, D_TOTAL)).toBeNull();
    expect(await semanticOf(QUOTE, D_FEE)).toBe("amount");
    // Back, for the rows below.
    await declarePropertyRole(db(), {
      profileId: QUOTE,
      propertySlug: "total",
      role: "amount",
    });
    expect(await semanticOf(QUOTE, D_FEE)).toBeNull();
  });

  it("a child never adds a second amount through inheritance", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: ROUSH,
        propertySlug: "childTotal",
        role: "amount",
      })
    ).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(/ancestor "quote"/),
    });
    expect(await semanticOf(ROUSH, D_CHILD_TOTAL)).toBeNull();
  });

  it("keepExisting is fill-only: the kind's own amount and a field's own role are kept", async () => {
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "fee",
        role: "amount",
        keepExisting: true,
      })
    ).toMatchObject({ status: "kept", existing: "total:amount" });
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "ref",
        role: "identifier",
        keepExisting: true,
      })
    ).toMatchObject({ status: "kept", existing: "ref:reference" });
    expect(await semanticOf(QUOTE, D_FEE)).toBeNull();
    expect(await semanticOf(QUOTE, D_REF)).toBe("reference");
  });

  it("null clears whichever role the field holds", async () => {
    await declarePropertyRole(db(), {
      profileId: QUOTE,
      propertySlug: "label",
      role: "title",
    });
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "label",
        role: null,
      })
    ).toMatchObject({ status: "cleared" });
    expect(await semanticOf(QUOTE, D_LABEL)).toBeNull();
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "sentAt",
        role: null,
      })
    ).toMatchObject({ status: "cleared" });
    expect(await temporalOf(QUOTE, D_SENT)).toBeNull();
    expect(
      await declarePropertyRole(db(), {
        profileId: QUOTE,
        propertySlug: "label",
        role: null,
      })
    ).toMatchObject({ status: "unchanged" });
  });
});

describe("the effective properties carry the role", () => {
  it("getEffectiveProperties reads semanticRole, inherited by the child; propertyRoleOf reads one role", async () => {
    await declarePropertyRole(db(), {
      profileId: QUOTE,
      propertySlug: "sentAt",
      role: "at",
    });
    const props = await new ProfileResolutionService(
      db() as never
    ).getEffectiveProperties(ROUSH);
    const bySlug = new Map(props.map((p) => [p.slug, p]));
    expect(bySlug.get("total")).toMatchObject({ semanticRole: "amount" });
    expect(propertyRoleOf(bySlug.get("total")!)).toBe("amount");
    expect(propertyRoleOf(bySlug.get("ref")!)).toBe("reference");
    expect(propertyRoleOf(bySlug.get("sentAt")!)).toBe("at");
    expect(propertyRoleOf(bySlug.get("status")!)).toBe("status");
    expect(propertyRoleOf(bySlug.get("flag")!)).toBeNull();
    expect(bySlug.get("childTotal")).toMatchObject({ semanticRole: null });
  });
});

describe("applyTemplatePropertyRoles — a template's roles", () => {
  it("declares, refuses a status that is not the lifecycle and an unknown role, and is fill-only on a reused kind", async () => {
    const report = emptyTemplatePropertyRolesReport();
    await applyTemplatePropertyRoles(
      db(),
      {
        profileId: OTHER,
        profileSlug: "other",
        properties: [
          { slug: "name", role: "title" },
          { slug: "code", role: "status" },
          { slug: "state", role: "status" },
          { slug: "name", role: "sku" },
          { slug: "code" },
        ],
        lifecycleProperty: "state",
        keepExisting: false,
      },
      report
    );
    expect(report.declared).toEqual([
      { profile: "other", property: "name", role: "title" },
    ]);
    expect(report.refused.map((r) => [r.property, r.role])).toEqual([
      ["code", "status"],
      ["name", "sku"],
    ]);
    expect(await semanticOf(OTHER, D_O_NAME)).toBe("title");

    // A person moved the title to `code`; a re-apply keeps it.
    await declarePropertyRole(db(), {
      profileId: OTHER,
      propertySlug: "code",
      role: "title",
    });
    const again = emptyTemplatePropertyRolesReport();
    await applyTemplatePropertyRoles(
      db(),
      {
        profileId: OTHER,
        profileSlug: "other",
        properties: [{ slug: "name", role: "title" }],
        lifecycleProperty: "state",
        keepExisting: true,
      },
      again
    );
    expect(again.kept).toEqual([
      {
        profile: "other",
        property: "name",
        role: "title",
        existing: "code:title",
      },
    ]);
    expect(again.declared).toEqual([]);
    expect(await semanticOf(OTHER, D_O_CODE)).toBe("title");
    expect(await semanticOf(OTHER, D_O_NAME)).toBeNull();
  });
});
