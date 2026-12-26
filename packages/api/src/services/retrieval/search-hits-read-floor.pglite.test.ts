/**
 * What the word-search doors show is what the reader may read now. Every door is called for real
 * (`typesense.search`, `typesense.searchCollection`, Hub `search`,
 * `searchCollection`, `searchEntities`) over the REAL read floor on PGlite; only
 * the engine is stubbed: it answers every record.
 *
 * The reader is a member of a space. Of another person's records they read the
 * one wearing a role in that space, not the one whose role was taken off, nor
 * the one that never had one; and their own document, not another person's. A
 * deleted record is in no answer, their own neither.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  hits: [] as Array<{ id: string; collection: string }>,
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

vi.mock("@synap/search", async (importOriginal) => {
  const answer = async () => ({
    results: h.hits.map((x) => ({
      ...x,
      document: { id: x.id },
      textMatch: 1,
    })),
    found: h.hits.length,
    searchTimeMs: 1,
  });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    searchService: { search: answer, searchCollection: answer },
  };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { searchRouter } from "../../routers/hub-protocol/search.js";
import { typesenseRouter } from "../../routers/typesense.js";

const READER = randomUUID();
const OTHER = randomUUID();
const SPACE = randomUUID();
const ROLE = randomUUID();
const OWN = randomUUID();
const SHARED = randomUUID();
const ROLE_TAKEN_OFF = randomUUID();
const NEVER_SHARED = randomUUID();
const OWN_DELETED = randomUUID();
const SHARED_DELETED = randomUUID();
const DOCUMENT = randomUUID();
const OTHERS_DOCUMENT = randomUUID();

/** The rows by name, so a failure says WHICH one came through. */
const NAMES = new Map<string, string>([
  [OWN, "own"],
  [SHARED, "shared by a role"],
  [ROLE_TAKEN_OFF, "role taken off"],
  [NEVER_SHARED, "never shared"],
  [OWN_DELETED, "own, deleted"],
  [SHARED_DELETED, "shared by a role, deleted"],
  [DOCUMENT, "own document"],
  [OTHERS_DOCUMENT, "another person's document"],
]);
const named = (rows: unknown[]) =>
  rows.map((r) => {
    const { id } = r as { id: string };
    return NAMES.get(id) ?? id;
  });
const READABLE = ["own", "shared by a role", "own document"];

const ctx = {
  authenticated: true,
  userId: READER,
  user: { id: READER },
  session: { id: "session" },
  workspaceId: null,
} as never;
const hubCtx = {
  authenticated: true,
  userId: READER,
  apiKeyId: "key-1",
  scopes: ["hub-protocol.read"],
  isHubProtocol: true,
} as never;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);
  for (const id of [READER, OTHER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`, [
    SPACE,
    OTHER,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [SPACE, READER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, workspace_id) values ($1, 'client', 'Client', 'role', 'workspace', $2)`,
    [ROLE, SPACE]
  );
  for (const [id, owner] of [
    [OWN, READER],
    [SHARED, OTHER],
    [ROLE_TAKEN_OFF, OTHER],
    [NEVER_SHARED, OTHER],
    [OWN_DELETED, READER],
    [SHARED_DELETED, OTHER],
  ])
    await q(`insert into entities (id, user_id, title) values ($1, $2, 'R')`, [
      id,
      owner,
    ]);
  for (const id of [OWN_DELETED, SHARED_DELETED])
    await q(`update entities set deleted_at = now() where id = $1`, [id]);
  for (const id of [SHARED, SHARED_DELETED, ROLE_TAKEN_OFF])
    await q(
      `insert into entity_facets (entity_id, profile_id, user_id, workspace_id) values ($1, $2, $3, $4)`,
      [id, ROLE, OTHER, SPACE]
    );
  await q(`update entity_facets set deleted_at = now() where entity_id = $1`, [
    ROLE_TAKEN_OFF,
  ]);
  for (const [id, owner] of [
    [DOCUMENT, READER],
    [OTHERS_DOCUMENT, OTHER],
  ])
    await q(
      `insert into documents (id, user_id, title, type, current_version, content_revision) values ($1, $2, 'D', 'markdown', 1, 1)`,
      [id, owner]
    );
  h.hits = [
    ...[
      OWN,
      SHARED,
      ROLE_TAKEN_OFF,
      NEVER_SHARED,
      OWN_DELETED,
      SHARED_DELETED,
    ].map((id) => ({
      id,
      collection: "entities",
    })),
    { id: DOCUMENT, collection: "documents" },
    { id: OTHERS_DOCUMENT, collection: "documents" },
  ];
}, 60_000);

const ask = { query: "client" };
const hubAsk = { ...ask, userId: READER };
const app = () => typesenseRouter.createCaller(ctx);
const hub = () => searchRouter.createCaller(hubCtx);

describe("word search shows what the database lets the person read now", () => {
  it.each([
    ["typesense.search", () => app().search(ask)],
    [
      "typesense.searchCollection",
      () => app().searchCollection({ ...ask, collection: "entities" }),
    ],
    ["hub search", () => hub().search(hubAsk)],
    [
      "hub searchCollection",
      () => hub().searchCollection({ ...hubAsk, collection: "entities" }),
    ],
  ])("%s", async (_door, call) => {
    const res = await call();
    expect(named(res.results)).toEqual(READABLE);
    // The count follows, and nothing says that something was held back.
    expect(res.found).toBe(3);
    expect(res).not.toHaveProperty("hiddenFromListing");
  });

  it("hub searchEntities", async () => {
    const { entities } = await hub().searchEntities(hubAsk);
    expect(named(entities)).toEqual(READABLE);
  });
});
