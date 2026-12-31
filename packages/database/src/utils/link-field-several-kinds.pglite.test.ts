/**
 * A link field can point at several kinds (migration 0598,
 * `property_defs.target_profile_ids`), on PGlite through the real doors:
 *   - the picker's read door (`getEffectiveProperties` → `resolveLinkTargets`)
 *     offers every kind of a field listed in `target_profile_ids`
 *     (`uiHints.linkedProfileSlugs`), the first one as `linkedProfileSlug`;
 *   - a field with one target (`target_profile_id` only) reads exactly as
 *     before: `linkedProfileSlug`, no list;
 *   - the kind graph read from those defs (`referencePropertiesFrom`) draws one
 *     edge per kind;
 *   - the provisioning pass (`resolvePropertyTargetProfiles`, both template
 *     doors) writes the list on a new field, ADDS the template's kinds to a
 *     field that already points at one of them, and never moves a field that
 *     points elsewhere nor removes a kind from a list.
 *
 * Rows rule out: a picker that reads only `target_profile_id` (the person is
 * never offered: the negative control reverts `resolveLinkTargets` to it), an
 * update that moves or narrows what a person's field points to.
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
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  return { db, sql: undefined, getDb: async () => db };
});

import { PgTable } from "drizzle-orm/pg-core";
import { referencePropertiesFrom } from "@synap-core/types/connections";
import { targetsOf } from "@synap-core/types/property-render";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import * as schema from "../schema/index.js";
import { ProfileResolutionService } from "../services/profile-resolution-service.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { resolvePropertyTargetProfiles } from "./resolve-property-target-profiles.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (f: string) =>
  readFileSync(resolve(HERE, "../../migrations", f), "utf8");

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
type Db = ConstructorParameters<typeof ProfileResolutionService>[0];
const db = () => h.db as Db;

const WS = randomUUID();
const INVOICE = randomUUID();
const COMPANY = randomUUID();
const PERSON = randomUUID();
const PROJECT = randomUUID();
const D_BILLED = randomUUID(); // billed-to: [company, person]
const D_OWNER = randomUUID(); // owner: person only (an old field)
const D_PAYER = randomUUID(); // payer: no target yet (a template fills it)
const D_CLIENT = randomUUID(); // client: company only (a template widens it)
const D_MOVED = randomUUID(); // sponsor: a person pointed it at project
const D_WIDE = randomUUID(); // contact: [company, person] (never narrowed)

const targetsRow = async (id: string) =>
  (
    await q<{ one: string | null; many: string[] | null }>(
      `select target_profile_id as one, target_profile_ids as many from property_defs where id = $1`,
      [id]
    )
  )[0]!;

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(pgliteTableDdl(value));
      } catch {
        // A table PGlite cannot express is not one these doors read.
      }
    }
  }
  // The migration on a table that already has the column: a no-op.
  await h.client!.exec(migration("0598_property_defs_target_profile_ids.sql"));
  await h.client!.exec(`
    create unique index if not exists profile_properties_pk
      on profile_properties (profile_id, property_def_id);
  `);
  await q(`insert into workspaces (id, name) values ($1, 'Finance')`, [WS]);
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values
       ($1,'invoice','Invoice','kind','system'),
       ($2,'company','Company','kind','system'),
       ($3,'person','Person','kind','system'),
       ($4,'project','Project','kind','system')`,
    [INVOICE, COMPANY, PERSON, PROJECT]
  );
  for (const [id, slug, one, many] of [
    [D_BILLED, "billed-to", COMPANY, [COMPANY, PERSON]],
    [D_OWNER, "owner", PERSON, null],
    [D_PAYER, "payer", null, null],
    [D_CLIENT, "client", COMPANY, null],
    [D_MOVED, "sponsor", PROJECT, null],
    [D_WIDE, "contact", COMPANY, [COMPANY, PERSON]],
  ] as const) {
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id, target_profile_id, target_profile_ids)
       values ($1,$2,'entity_id',$3,null,$4,$5)`,
      [id, slug, INVOICE, one, many]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle)
       values ($1,$2,false,0,false)`,
      [INVOICE, id]
    );
  }
}, 120_000);

describe("the picker's read door", () => {
  it("offers every kind of a field that lists several", async () => {
    const props = await new ProfileResolutionService(
      db()
    ).getEffectiveProperties(INVOICE);
    const billed = props.find((p) => p.slug === "billed-to")!;
    expect(billed.uiHints).toMatchObject({
      linkedProfileSlug: "company",
      linkedProfileSlugs: ["company", "person"],
    });
  });

  it("reads an old single-target field unchanged", async () => {
    const props = await new ProfileResolutionService(
      db()
    ).getEffectiveProperties(INVOICE);
    const owner = props.find((p) => p.slug === "owner")!;
    expect(owner.uiHints?.linkedProfileSlug).toBe("person");
    expect(owner.uiHints).not.toHaveProperty("linkedProfileSlugs");
    expect(targetsOf(owner)).toEqual([PERSON]);
  });

  it("the kind graph read from the defs draws one edge per kind", async () => {
    const props = await new ProfileResolutionService(
      db()
    ).getEffectiveProperties(INVOICE);
    const edges = referencePropertiesFrom(props)
      .filter((r) => r.slug === "billed-to")
      .map((r) => r.targetKind);
    expect(edges).toEqual(["company", "person"]);
  });
});

describe("the provisioning pass (both template doors)", () => {
  const run = (properties: Array<Record<string, unknown>>) =>
    resolvePropertyTargetProfiles({
      definition: {
        profiles: [{ slug: "invoice", properties }],
      } as never,
      workspaceId: WS,
      profileMap: {
        invoice: INVOICE,
        company: COMPANY,
        person: PERSON,
        project: PROJECT,
      },
      profileRepo: new ProfileRepository(db() as never),
      propDefRepo: new PropertyDefRepository(db() as never),
    });

  it("writes the first kind and the whole list on a field with none", async () => {
    const report = await run([
      { slug: "payer", targetProfileSlugs: ["company", "person"] },
    ]);
    expect(report.set.map((s) => s.slug)).toEqual(["payer"]);
    expect(await targetsRow(D_PAYER)).toEqual({
      one: COMPANY,
      many: [COMPANY, PERSON],
    });
  });

  it("adds the template's kinds to a field that points at one of them", async () => {
    const report = await run([
      {
        slug: "client",
        targetProfileSlug: "company",
        targetProfileSlugs: ["company", "person"],
      },
    ]);
    expect(report.widened).toEqual([
      expect.objectContaining({ slug: "client", added: ["person"] }),
    ]);
    expect(await targetsRow(D_CLIENT)).toEqual({
      one: COMPANY,
      many: [COMPANY, PERSON],
    });
    // Again: nothing left to add, nothing written.
    expect(
      (
        await run([
          { slug: "client", targetProfileSlugs: ["company", "person"] },
        ])
      ).widened
    ).toBeUndefined();
  });

  it("never moves a field a person pointed elsewhere", async () => {
    const report = await run([
      { slug: "sponsor", targetProfileSlugs: ["company", "person"] },
    ]);
    expect(report.set).toEqual([]);
    expect(report.widened).toBeUndefined();
    expect(await targetsRow(D_MOVED)).toEqual({ one: PROJECT, many: null });
  });

  it("never removes a kind from a field's list", async () => {
    await run([{ slug: "contact", targetProfileSlug: "company" }]);
    expect(await targetsRow(D_WIDE)).toEqual({
      one: COMPANY,
      many: [COMPANY, PERSON],
    });
  });
});
