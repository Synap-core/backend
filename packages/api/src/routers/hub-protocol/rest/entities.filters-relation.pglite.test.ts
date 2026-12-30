/**
 * The RELATION clause of the list filter grammar (L-across, plan df4792f8)
 * through the REAL door: Hub `GET /entities?filters=` -> `entities.list` ->
 * `entityListFiltersWhere` -> `ViewFilterCompiler`, run as SQL on PGlite.
 * `{field: "relation", operator: "is_not_empty" | "is_empty", relation:
 * {type, direction, kind?, statuses?}}` is `[NOT] EXISTS` over `relations`.
 *
 * "Every app has a shipped change" reads: the apps with NO shipped change
 * (`is_empty`) are none. Rows rule out:
 *   - a clause that ignores the status (APP_DRAFT's change is a draft);
 *   - one that ignores the kind (APP_NOTE is linked by a note, not a change);
 *   - one that ignores the direction (APP_OUT ships a change itself, out);
 *   - one that counts what the reader cannot see (APP_HIDDEN: its change is in
 *     a space the reader is not in), a deleted record (APP_GONE) or a demo
 *     one (APP_DEMO: its change is filed only into a sample project);
 *   - a wrong shape read as "no condition" (each is a 400).
 *
 * Cannot see: production Postgres; the views and board doors (same compiler,
 * same floor builder).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerEntitiesRoutes } from "./entities.js";
import type { HubHono, HubVariables } from "./_shared.js";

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
        : c.name === "is_active"
          ? " default true"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const SPACE = randomUUID();
const ELSEWHERE = randomUUID(); // the reader is no member here
const APP = randomUUID(); // kind
const CHANGE = randomUUID(); // kind
const NOTE = randomUUID(); // kind
const DEMO = randomUUID(); // a sample project
const APP_SHIPPED = randomUUID();
const APP_DRAFT = randomUUID();
const APP_NOTE = randomUUID();
const APP_OUT = randomUUID();
const APP_HIDDEN = randomUUID();
const APP_GONE = randomUUID();
const APP_DEMO = randomUUID();
const APP_NONE = randomUUID();
const ALL_APPS = [
  APP_SHIPPED,
  APP_DRAFT,
  APP_NOTE,
  APP_OUT,
  APP_HIDDEN,
  APP_GONE,
  APP_DEMO,
  APP_NONE,
];

const KEY_ID = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    STRANGER,
    "stranger@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, "agent@example.test", OWNER]
  );
  for (const [id, owner] of [
    [SPACE, OWNER],
    [ELSEWHERE, STRANGER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb)`,
      [id, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
  for (const [id, slug] of [
    [APP, "app"],
    [CHANGE, "change"],
    [NOTE, "note"],
  ] as const) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1,$2,$2,'kind','system','workspace',true,'{}'::jsonb,null)`,
      [id, slug]
    );
  }
  const entity = (
    id: string,
    profileId: string,
    type: string,
    status: string | null,
    opts: { owner?: string; space?: string; deleted?: boolean } = {}
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status, deleted_at)
       values ($1,$2,$3,$4,$5,'t','{}'::jsonb,'{}'::jsonb,$6,$7)`,
      [
        id,
        opts.owner ?? OWNER,
        opts.space ?? SPACE,
        profileId,
        type,
        status,
        opts.deleted ? new Date().toISOString() : null,
      ]
    );
  const link = (from: string, to: string, type = "ships") =>
    q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type)
       values ($1,$2,$3,$4,$5,'entity','entity',$6)`,
      [randomUUID(), OWNER, SPACE, from, to, type]
    );
  for (const app of ALL_APPS) await entity(app, APP, "app", "live");
  /** A change that ships `app` (change -> app). */
  const ships = async (
    app: string,
    status: string,
    opts: Parameters<typeof entity>[4] = {}
  ) => {
    const id = randomUUID();
    await entity(id, CHANGE, "change", status, opts);
    await link(id, app);
    return id;
  };
  await ships(APP_SHIPPED, "shipped");
  await ships(APP_DRAFT, "draft");
  const note = randomUUID();
  await entity(note, NOTE, "note", "shipped");
  await link(note, APP_NOTE);
  // The app is the link's SOURCE here: the clause asks for links IN.
  const outward = randomUUID();
  await entity(outward, CHANGE, "change", "shipped");
  await link(APP_OUT, outward);
  await ships(APP_HIDDEN, "shipped", { owner: STRANGER, space: ELSEWHERE });
  await ships(APP_GONE, "shipped", { deleted: true });
  const demo = await ships(APP_DEMO, "shipped");
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, sample, settings, metadata)
     values ($1,$2,$3,'Demo','active',true,'{}'::jsonb,'{}'::jsonb)`,
    [DEMO, OWNER, SPACE]
  );
  await link(demo, DEMO, "belongs_to_project");
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1,$2,$3,$4,'{*}'::text[],null,$4)`,
    [randomUUID(), KEY_ID, AGENT, OWNER]
  );
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async () => ({
    status: "valid",
    record: {
      id: KEY_ID,
      userId: AGENT,
      linkedUserId: OWNER,
      parentKeyId: null,
      scope: ["hub-protocol.read"],
      keyType: "hub_inbound",
      workspaceId: null,
      expiresAt: null,
    },
  }));
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const get = (params: string, filters: unknown) =>
  app().request(
    `/api/hub/entities?limit=50${params}&filters=${encodeURIComponent(
      JSON.stringify(filters)
    )}`,
    { headers: { authorization: "Bearer synap_full" } }
  );

async function ids(res: Response): Promise<string[]> {
  expect(res.status).toBe(200);
  return ((await res.json()) as Array<{ id: string }>).map((r) => r.id).sort();
}

const sorted = (...xs: string[]) => [...xs].sort();
const shippedChange = {
  type: "ships",
  direction: "in",
  kind: "change",
  statuses: ["shipped"],
};
const relation = (operator: string, r: Record<string, unknown>) => [
  { field: "relation", operator, relation: r },
];

describe("a list filtered on a link", () => {
  it("control: the app list holds every app", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", [
          { field: "type", operator: "equals", value: "app" },
        ])
      )
    ).toEqual(sorted(...ALL_APPS));
  });

  it("has a shipped change: only the app whose change the reader sees, live, real and shipped", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", shippedChange))
      )
    ).toEqual([APP_SHIPPED]);
  });

  it("has no shipped change: every other app (the goal's 'none left' count)", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_empty", shippedChange))
      )
    ).toEqual(sorted(...ALL_APPS.filter((a) => a !== APP_SHIPPED)));
  });

  it("without statuses, a change in any status counts; without a kind, a note does too", async () => {
    const { statuses: _s, ...anyStatus } = shippedChange;
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", anyStatus))
      )
    ).toEqual(sorted(APP_SHIPPED, APP_DRAFT));
    const { kind: _k, ...anyKind } = shippedChange;
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", anyKind))
      )
    ).toEqual(sorted(APP_SHIPPED, APP_NOTE));
  });

  it("direction out reads the links the app is the source of", async () => {
    expect(
      await ids(
        await get(
          "&profileSlug=app",
          relation("is_not_empty", { ...shippedChange, direction: "out" })
        )
      )
    ).toEqual([APP_OUT]);
  });

  it("a wrong shape is a 400, never a filter that keeps every row", async () => {
    for (const filters of [
      relation("equals", shippedChange),
      [{ field: "relation", operator: "is_not_empty" }],
      [
        {
          field: "title",
          operator: "is_not_empty",
          relation: shippedChange,
        },
      ],
      relation("is_not_empty", { ...shippedChange, direction: "both" }),
      relation("is_not_empty", { ...shippedChange, extra: 1 }),
    ]) {
      const res = await get("&profileSlug=app", filters);
      expect(res.status, JSON.stringify(filters)).toBe(400);
    }
  });
});
