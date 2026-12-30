/**
 * A filter on a day RELATIVE TO TODAY (`@today`, `@today-1`, `@today+1`)
 * through the REAL door: Hub `GET /entities?filters=` -> `entities.list` ->
 * `entityListFiltersWhere` (resolved in the reader's zone) ->
 * `ViewFilterCompiler`, run as SQL on PGlite.
 *
 * The clock is 2026-12-30 10:00 UTC and the reader lives in
 * Pacific/Kiritimati (UTC+14), where it is already 31 December. Rows rule
 * out "today" read as the server's (UTC) day: due 30 December is BEFORE the
 * reader's today, though it is the server's today.
 *
 * Cannot see: `views.execute` (same resolver, `withReaderDays`), a goal's
 * check (same door).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
const SPACE = randomUUID();
const TASK = randomUUID(); // kind
const DUE_DEF = randomUUID();
const D29 = randomUUID();
const D30 = randomUUID();
const D31 = randomUUID();
const D01 = randomUUID();
const NO_DUE = randomUUID();

const KEY_ID = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into users (id, email, user_type, timezone) values ($1,$2,'human','Pacific/Kiritimati')`,
    [OWNER, "owner@example.test"]
  );
  await q(
    // The key's agent acts for OWNER; it carries the same zone, so the read
    // is the person's day whichever of the two the door names.
    `insert into users (id, email, user_type, created_by_user_id, timezone) values ($1,$2,'agent',$3,'Pacific/Kiritimati')`,
    [AGENT, "agent@example.test", OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'task','task','kind','system','workspace',true,'{}'::jsonb,null)`,
    [TASK]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1,'dueDate','date','{}'::jsonb)`,
    [DUE_DEF]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
    [TASK, DUE_DEF]
  );
  for (const [id, due] of [
    [D29, "2026-12-29"],
    [D30, "2026-12-30"],
    [D31, "2026-12-31"],
    [D01, "2027-01-01"],
    [NO_DUE, null],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'task','t',$5::jsonb,'{}'::jsonb)`,
      [id, OWNER, SPACE, TASK, JSON.stringify(due ? { dueDate: due } : {})]
    );
  }
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1,$2,$3,$4,'{*}'::text[],null,$4)`,
    [randomUUID(), KEY_ID, AGENT, OWNER]
  );
}, 120_000);

afterAll(() => {
  vi.useRealTimers();
});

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
const due = (operator: string, value: string) => [
  { field: "properties.dueDate", operator, value },
];

describe("a filter relative to today reads the reader's day", () => {
  it("due before today: the 29th and the 30th, the reader's yesterday included", async () => {
    expect(
      await ids(await get("&profileSlug=task", due("less_than", "@today")))
    ).toEqual(sorted(D29, D30));
  });

  it("due today, yesterday and tomorrow are the reader's 31st, 30th and 1st", async () => {
    expect(
      await ids(await get("&profileSlug=task", due("equals", "@today")))
    ).toEqual([D31]);
    expect(
      await ids(await get("&profileSlug=task", due("equals", "@today-1")))
    ).toEqual([D30]);
    expect(
      await ids(await get("&profileSlug=task", due("equals", "@today+1")))
    ).toEqual([D01]);
  });

  it("not due today keeps the task with no date", async () => {
    expect(
      await ids(await get("&profileSlug=task", due("not_equals", "@today")))
    ).toEqual(sorted(D29, D30, D01, NO_DUE));
  });

  it("a relative day on a set, a substring or a word field is a 400", async () => {
    for (const filters of [
      [{ field: "properties.dueDate", operator: "in", value: ["@today"] }],
      due("contains", "@today"),
      [{ field: "title", operator: "equals", value: "@today" }],
    ]) {
      const res = await get("&profileSlug=task", filters);
      expect(res.status, JSON.stringify(filters)).toBe(400);
    }
  });
});
