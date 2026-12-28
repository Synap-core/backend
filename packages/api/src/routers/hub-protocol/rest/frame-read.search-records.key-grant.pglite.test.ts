/**
 * A key pinned to space A searches words through the command bar it feeds
 * (`POST /frame/read`, `search.records` in A): it reads the rows of A, and the
 * count is of those rows. Beside it, the raw search doors of the Hub, which are
 * not for such a key.
 *
 * Driven through the REAL hub auth door (the fence, the identity remap, the
 * grant in force) with a REAL `grants` row, the REAL route, `frameRead` and op,
 * and the REAL read floor, on PGlite. Stood in: the engine (it answers every
 * row it is given), the key lookup and the guest check, as
 * `frame-read.command-bar.app-grant.pglite.test.ts`.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
  hits: [] as Array<{ id: string; collection: string }>,
  /** What the engine counted over every match; null: the hits it answers. */
  found: null as number | null,
  searched: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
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
vi.mock("@synap/search", async (importOriginal) => {
  const answer = async () => {
    h.searched += 1;
    return {
      results: h.hits.map((x) => ({
        ...x,
        document: { id: x.id, title: "Acme" },
        textMatch: 1,
      })),
      found: h.found ?? h.hits.length,
      searchTimeMs: 1,
    };
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    searchService: { search: answer, searchCollection: answer },
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
// Registers the grant read provider the database floors call (as the API does
// at load): otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import {
  FRAME_READ_FULL,
  trpcProcedureAllowed,
} from "../../../access/grant-door-fence.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import { registerSearchRoutes } from "./search.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS_A = randomUUID();
const WS_B = randomUUID();
const KEY = randomUUID();
const BAR = "cell:synap-renderers:command-bar";
const PERMISSIONS = [...FRAME_READ_FULL.map((s) => `${s}.read`), "event.read"];

const IN_A = randomUUID();
const IN_B = randomUUID();
const POD_WIDE = randomUUID();
const POD_WIDE_OF_B = randomUUID();
const DOC_A = randomUUID();
const DOC_POD_WIDE = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Me','owner@example.test','human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, OWNER]
  );
  for (const ws of [WS_A, WS_B]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb)`,
      [ws, OWNER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
      [ws, OWNER]
    );
  }
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by, defaults)
     values ('synap-renderers','1.0.0','a','19','synap',$1,'{"command-bar":"command-bar"}'::jsonb)`,
    [OWNER]
  );
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
     values ($1, null, 'Bar', 'frame', 'export default () => null', 'command-bar', true, '[{"op":"search.records"}]'::jsonb, 'installed')`,
    [BAR]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
    [randomUUID(), KEY, AGENT, OWNER, `{${PERMISSIONS.join(",")}}`, `{${WS_A}}`]
  );
  // Every row is the person's own.
  for (const [id, space, home] of [
    [IN_A, WS_A, null],
    [IN_B, WS_B, null],
    [POD_WIDE, null, null],
    [POD_WIDE_OF_B, null, WS_B],
  ])
    await q(
      `insert into entities (id, user_id, title, workspace_id, home_workspace_id) values ($1,$2,'Acme',$3,$4)`,
      [id, OWNER, space, home]
    );
  for (const [id, space] of [
    [DOC_A, WS_A],
    [DOC_POD_WIDE, null],
  ])
    await q(
      `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values ($1,$2,'Acme','markdown',$3,1,1)`,
      [id, OWNER, space]
    );
  h.hits = [
    ...[IN_A, IN_B, POD_WIDE, POD_WIDE_OF_B].map((id) => ({
      id,
      collection: "entities",
    })),
    ...[DOC_A, DOC_POD_WIDE].map((id) => ({ id, collection: "documents" })),
  ];
  h.getApiKeyStatus.mockImplementation(async () => ({
    status: "valid",
    record: {
      id: KEY,
      userId: AGENT,
      linkedUserId: OWNER,
      parentKeyId: null,
      scope: ["hub-protocol.read"],
      keyType: "hub_inbound",
      workspaceId: null,
      expiresAt: null,
    },
  }));
}, 120_000);

function app(auth: unknown) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", auth as never);
  registerFrameReadRoutes(hub);
  registerSearchRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const bar = async (auth: unknown) => {
  const res = await app(auth).request("/api/hub/frame/read", {
    method: "POST",
    headers: {
      authorization: "Bearer synap_key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      surface: { kind: "cell", typeKey: BAR },
      op: "search.records",
      params: { query: "acme" },
      workspaceId: WS_A,
    }),
  });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return text;
};
/** Which of the seeded rows an answer names, by id. */
const named = (text: string) =>
  h.hits.map((x) => x.id).filter((id) => text.includes(id));

const person = async (
  c: { set: (k: string, v: unknown) => void },
  next: () => Promise<void>
) => {
  c.set("userId", OWNER);
  c.set("scopes", ["hub-protocol.read"]);
  await next();
};

describe("word search through a key pinned to one space", () => {
  it("the bar's search.records names the rows of that space only", async () => {
    const text = await bar(hubAuthMiddleware);
    expect(named(text)).toEqual([IN_A, DOC_A]);
    expect(JSON.parse(text)).toMatchObject({ found: 2 });
  });

  it("the person themself keeps every row the engine answers", async () => {
    expect(named(await bar(person))).toEqual(h.hits.map((x) => x.id));
  });

  it("the count is of what the key reads, whatever the engine matched beyond the page", async () => {
    const all = h.hits;
    h.found = 50;
    try {
      // Rows of the space on the page, every other match beyond it.
      h.hits = all.filter((x) => x.id === IN_A || x.id === DOC_A);
      expect(JSON.parse(await bar(hubAuthMiddleware)).found).toBe(2);
      expect(JSON.parse(await bar(person)).found).toBe(50);
      // None of the space's rows match.
      h.hits = all.filter((x) => x.id !== IN_A && x.id !== DOC_A);
      expect(JSON.parse(await bar(hubAuthMiddleware))).toMatchObject({
        hits: [],
        found: 0,
      });
      expect(JSON.parse(await bar(person)).found).toBe(50);
    } finally {
      h.hits = all;
      h.found = null;
    }
  });

  it("the raw search doors are not for such a key", async () => {
    const before = h.searched;
    for (const path of [
      "/search/collection?collection=entities&query=acme",
      "/search/documents?query=acme",
    ]) {
      const res = await app(hubAuthMiddleware).request(`/api/hub${path}`, {
        headers: { authorization: "Bearer synap_key" },
      });
      expect(res.status).toBe(403);
    }
    expect(h.searched).toBe(before);
    const grant = {
      scopes: [{ permissions: PERMISSIONS, workspaceIds: [WS_A] }],
      clientId: null,
    } as never;
    for (const path of ["search.searchCollection", "search.searchEntities"])
      expect(trpcProcedureAllowed("query", path, grant)).toBe(false);
  });
});
