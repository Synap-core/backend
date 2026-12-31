/**
 * A search by meaning answers only what its person may read now. The three
 * doors that search records by meaning are called for real (Hub
 * `vectorSearch`, n8n `searchEntities`, capture's `semanticDedupCandidates`)
 * over the REAL read floor on PGlite.
 *
 * PGlite has no pgvector: `vector` is a domain over text here and `<=>` a real
 * cosine distance, so the queries run as written. What an index scan does (it
 * hands over a fixed number of nearest rows, and the filters apply to those)
 * is played by `h.indexKeeps`, for a query in the order an index serves.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** How many nearest rows the index hands over; null: no index. */
  indexKeeps: null as number | null,
  /** The order of each search run, as the database got it. */
  searches: [] as Array<"index" | "exact">,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  const query = client.query.bind(client);
  client.query = ((text: string, ...rest: never[]) => {
    if (!text.includes('from "entity_vectors"')) return query(text, ...rest);
    const exact = /order by .*\+ 0/.test(text);
    h.searches.push(exact ? "exact" : "index");
    if (exact || h.indexKeeps === null) return query(text, ...rest);
    return query(
      text.replace(
        'from "entity_vectors"',
        `from (select * from "entity_vectors" order by "embedding" <=> '[1,0]' limit ${h.indexKeeps}) "entity_vectors"`
      ),
      ...rest
    );
  }) as typeof client.query;
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    readPodEmbeddingModel: async () => null,
  };
});
vi.mock("../../clients/intelligence-hub.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  intelligenceHubClient: { generateEmbedding: async () => [1, 0] },
}));
vi.mock("@synap/ai-embeddings", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  generateEmbedding: async () => [1, 0],
}));
vi.mock("./hybrid-recall.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  embedQuery: async () => ({ embedding: [1, 0], degraded: false }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { semanticDedupCandidates } from "../../routers/capture.js";
import { searchRouter } from "../../routers/hub-protocol/search.js";
import { n8nActionsRouter } from "../../routers/n8n/actions.js";

const PERSON = randomUUID();
const OTHER = randomUUID();
const LEFT = randomUUID(); // a space the person left
const IN = randomUUID(); // a space the person is in

const ctx = {
  authenticated: true,
  userId: PERSON,
  apiKeyId: "key-1",
  scopes: ["hub-protocol.read", "read:entities"],
  isHubProtocol: true,
} as never;

const q = (sql: string, params: unknown[] = []) => h.client!.query(sql, params);

/** A record the person made; `far` from what is searched, 0 = the same. */
async function record(
  title: string,
  space: string | null,
  far: number,
  opts: { type?: string; deleted?: boolean } = {}
) {
  const id = randomUUID();
  const type = opts.type ?? "note";
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, deleted_at) values ($1, $2, $3, $4, $5, '{}'::jsonb, $6)`,
    [
      id,
      PERSON,
      space,
      type,
      title,
      opts.deleted ? new Date().toISOString() : null,
    ]
  );
  await q(
    `insert into entity_vectors (entity_id, user_id, embedding, entity_type, title) values ($1, $2, $3, $4, $5)`,
    [id, PERSON, `[1,${far}]`, type, title]
  );
  return id;
}

/** Each door, by what it answers: the titles, nearest first. */
const DOORS: Array<
  [string, (limit: number, space?: string) => Promise<unknown[]>]
> = [
  [
    "Hub vectorSearch",
    async (limit, workspaceId) =>
      (
        await searchRouter
          .createCaller(ctx)
          .vectorSearch({ userId: PERSON, query: "x", limit, workspaceId })
      ).results.map((r) => r.title),
  ],
  [
    "n8n searchEntities",
    async (limit) =>
      (
        await n8nActionsRouter
          .createCaller(ctx)
          .searchEntities({ query: "x", limit })
      ).results.map((r) => r.title),
  ],
  [
    "capture's look for the same record",
    async (limit, space) =>
      (await semanticDedupCandidates("x", undefined, PERSON, space, limit)).map(
        (r) => r.title
      ),
  ],
];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`
    create domain vector as text;
    create function cosine_distance(a text, b text) returns double precision
      language sql immutable as $$
        select 1 - sum(x * y) / (sqrt(sum(x * x)) * sqrt(sum(y * y)))
        from unnest(translate(a, '[]', '{}')::float8[], translate(b, '[]', '{}')::float8[]) as t(x, y)
      $$;
    create operator <=> (leftarg = text, rightarg = text, function = cosine_distance);
  `);
  for (const id of [PERSON, OTHER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const id of [LEFT, IN])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'S', $2, '{}'::jsonb)`,
      [id, OTHER]
    );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), IN, PERSON]
  );
}, 120_000);

beforeEach(async () => {
  h.indexKeeps = null;
  h.searches.length = 0;
  await h.client!.exec("delete from entity_vectors; delete from entities;");
});

describe.each(DOORS)("%s", (_name, titles) => {
  it("answers what its person may read, never a record of theirs in a space they left", async () => {
    await record("in a space they left", LEFT, 0);
    await record("in the bin", IN, 0.05, { deleted: true });
    await record("in their space", IN, 0.1);
    await record("their own, in no space", null, 0.2);
    expect(await titles(10)).toEqual([
      "in their space",
      "their own, in no space",
    ]);
  });

  it("leaves out what every list leaves out: a demo project's records", async () => {
    const [demo, project] = [await record("demo", IN, 0), randomUUID()];
    await record("real", IN, 0.1);
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, sample, settings, metadata) values ($1, $2, $3, 'Demo', 'active', true, '{}'::jsonb, '{}'::jsonb)`,
      [project, PERSON, IN]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
      [randomUUID(), PERSON, IN, demo, project]
    );
    expect(await titles(10)).toEqual(["real"]);
  });

  it("a full page, when the nearest rows are ones they may not read", async () => {
    for (let i = 0; i < 6; i++) await record(`left ${i}`, LEFT, i / 100);
    for (let i = 0; i < 4; i++) await record(`in ${i}`, IN, 0.2 + i / 100);
    h.indexKeeps = 5;
    expect(await titles(3)).toEqual(["in 0", "in 1", "in 2"]);
    expect(h.searches).toEqual(["index", "exact"]);
  });

  it("a page the index fills is read once", async () => {
    for (let i = 0; i < 5; i++) await record(`in ${i}`, IN, i / 100);
    h.indexKeeps = 4;
    expect(await titles(3)).toEqual(["in 0", "in 1", "in 2"]);
    expect(h.searches).toEqual(["index"]);
  });
});

it("with a space asked for, the Hub search keeps the person's records in no space", async () => {
  await record("in no space", null, 0);
  await record("in", IN, 0.1);
  expect(await DOORS[0]![1](5, IN)).toEqual(["in no space", "in"]);
});

it("the space asked for narrows; a space they left answers nothing of it", async () => {
  await record("left", LEFT, 0);
  await record("in", IN, 0.1);
  const [, hub] = DOORS[0]!;
  const [, capture] = DOORS[2]!;
  expect([await hub(5, LEFT), await capture(5, LEFT)]).toEqual([[], []]);
  expect([await hub(5, IN), await capture(5, IN)]).toEqual([["in"], ["in"]]);
});

it("the kinds asked for are asked in the search, so the limit counts only them", async () => {
  await record("a note", IN, 0);
  await record("a task", IN, 0.1, { type: "task" });
  const n8n = await n8nActionsRouter
    .createCaller(ctx)
    .searchEntities({ query: "x", limit: 1, type: "task" });
  const hub = await searchRouter
    .createCaller(ctx)
    .vectorSearch({ userId: PERSON, query: "x", limit: 1, types: ["task"] });
  expect(n8n.results.map((r) => r.title)).toEqual(["a task"]);
  expect(hub.results.map((r) => r.title)).toEqual(["a task"]);
});

it("capture leaves out what is too far apart to be the same", async () => {
  await record("close", IN, 0.1);
  await record("unrelated", IN, 50);
  const [, capture] = DOORS[2]!;
  expect(await capture(3)).toEqual(["close"]);
});
