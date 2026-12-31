/**
 * A state a person took off a field on purpose is not offered again by a later
 * update: the REAL engine pass the lookup behind "an update of this space adds
 * this state" reads (`reconcileWorkspaceFromDefinition`, a dry run, an accepted
 * update) lists only the state the template really adds, so a refusal of the
 * removed one keeps the plain message. This reads the answer the lookup reads
 * (`properties.enumsUpdated[].added`); it is a characterisation of the engine,
 * not a change to it.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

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
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/storage")>()),
  storage: {
    upload: async (key: string, content: string | Buffer) => ({
      url: `mem://${key}`,
      path: key,
      size: String(content).length,
    }),
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
  },
}));
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000bb";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(pgliteTableDdl(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
}, 120_000);

const template = (states: Array<[string, string]>) => ({
  profiles: [
    {
      slug: "lead",
      displayName: "Lead",
      properties: [
        { slug: "name", label: "name", valueType: "string" },
        {
          slug: "stage",
          label: "Stage",
          valueType: "string",
          enumValues: states.map(([k]) => k),
          enumOptions: states.map(([k, label]) => ({ key: k, label })),
        },
      ],
    },
  ],
});

const pass = (
  workspaceId: string,
  definition: unknown,
  opts: { accepted?: "update" | "install"; dryRun?: boolean } = {}
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition: definition as never,
    installedByPackage: "crm",
    accepted: opts.accepted,
    ...(opts.dryRun ? { dryRun: true } : {}),
  });

describe("what the lookup reads from the engine", () => {
  it("a state the person removed is not added again; the new one is", async () => {
    const id = globalThis.crypto.randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [id, USER]
    );
    const OPEN: [string, string] = ["open", "Open"];
    const BOOKED: [string, string] = ["booked", "Meeting booked"];
    const WON: [string, string] = ["won", "Won"];
    await pass(id, template([OPEN, BOOKED]), { accepted: "install" });
    // The person takes "Meeting booked" off the field, as the app does.
    await q(
      `update property_defs set constraints = $1::jsonb where slug = 'stage'`,
      [
        JSON.stringify({
          enum: ["open"],
          enumOptions: [{ key: "open", label: "Open" }],
        }),
      ]
    );

    const report = await pass(id, template([OPEN, BOOKED, WON]), {
      accepted: "update",
      dryRun: true,
    });
    const stage = report.properties.enumsUpdated.find(
      (e) => e.slug === "stage"
    );
    expect(stage?.added.map((a) => a.key)).toEqual(["won"]);
  }, 120_000);
});
