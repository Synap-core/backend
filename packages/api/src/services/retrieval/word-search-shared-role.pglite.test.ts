/**
 * Word search over records a pod-wide role shares, end to end but for the
 * engine: the real indexer reads PGlite and writes to a small HTTP stand-in for
 * Typesense, which keeps the documents and applies the `filter_by` it is sent;
 * the real `typesense.search` door asks it. So an entry stays exactly as it was
 * last indexed until the record is indexed again.
 *
 * MEMBER belongs to SALES, where the role `client` is granted, and not to
 * OTHER_SPACE, where `patient` is. Every record is OWNER's.
 *
 * Cannot see: the engine's own matching and ranking.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
  index: new Map<string, Record<string, unknown>>(),
  jobs: [] as Array<{ name: string; data: Record<string, unknown> }>,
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (name: string, data: Record<string, unknown>) => {
      h.jobs.push({ name, data });
      return "job";
    },
  }),
}));

import { db } from "@synap/database";
import { entitiesCollectionSchema, indexingService } from "@synap/search";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { typesenseRouter } from "../../routers/typesense.js";
import { safeRevert } from "../reversibility/safe-revert.js";

/** `filter_by` over one document: `f:=x`, `f:=[x,y]`, `&&`, `||`, brackets. */
function matches(filter: string, doc: Record<string, unknown>): boolean {
  const js = filter.replace(
    /(\w+):=(\[[^\]]*\]|`[^`]*`)/g,
    (_all, field: string, value: string) => {
      const wanted = [...value.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
      return String(
        [doc[field]].flat().some((v) => wanted.includes(v as string))
      );
    }
  );
  if (!/^[\s()|&truefals]*$/.test(js)) throw new Error(`filter: ${js}`);
  return new Function(`return ${js}`)() as boolean;
}

function answer(search: Record<string, string>) {
  const hidden = (search.exclude_fields ?? "").split(",");
  const hits = [...h.index.values()]
    .filter((doc) => matches(search.filter_by!, doc))
    .map((doc) => ({
      document: Object.fromEntries(
        Object.entries(doc).filter(([k]) => !hidden.includes(k))
      ),
      highlights: [],
      text_match: 1,
    }));
  return { hits, found: hits.length, search_time_ms: 1 };
}

let engine: Server;
const OWNER = randomUUID();
const MEMBER = randomUUID();
const SALES = randomUUID();
const OTHER_SPACE = randomUUID();
const CLIENT = randomUUID();
const PATIENT = randomUUID();
const LEAD = randomUUID();
const LEAD_ROLE = randomUUID();
const HIDDEN = randomUUID();

const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);
const wear = (id: string, record: string, role: string) =>
  q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, created_at, updated_at) values ($1, $2, $3, $4, now(), now())`,
    [id, record, role, OWNER]
  );
const index = (id: string) =>
  indexingService.indexNow({
    collection: "entities",
    operation: "upsert",
    documentId: id,
    timestamp: 0,
  });
const search = (userId: string, more: Record<string, unknown> = {}) =>
  typesenseRouter
    .createCaller({
      authenticated: true,
      userId,
      user: { id: userId },
      session: { id: "session" },
      workspaceId: null,
    } as never)
    .search({ query: "acme", collections: ["entities"], ...more });
const found = async (userId: string, more?: Record<string, unknown>) =>
  (await search(userId, more)).results.map((r) => r.id).sort();

beforeAll(async () => {
  engine = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (x: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(x));
      };
      if (req.url!.includes("/documents/import")) {
        const docs = body.split("\n").filter(Boolean);
        for (const line of docs) {
          const doc = JSON.parse(line) as { id: string };
          h.index.set(doc.id, doc);
        }
        res.end(docs.map(() => `{"success":true}`).join("\n"));
      } else if (req.url!.includes("/multi_search")) {
        const { searches } = JSON.parse(body) as {
          searches: Array<Record<string, string>>;
        };
        send({ results: searches.map(answer) });
      } else send(entitiesCollectionSchema);
    });
  });
  await new Promise<void>((done) => engine.listen(0, "127.0.0.1", done));
  vi.stubEnv("TYPESENSE_HOST", "127.0.0.1");
  vi.stubEnv("TYPESENSE_PORT", String((engine.address() as AddressInfo).port));
  vi.stubEnv("TYPESENSE_PROTOCOL", "http");
  vi.stubEnv("TYPESENSE_ADMIN_API_KEY", "test");
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, MEMBER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  }
  for (const id of [SALES, OTHER_SPACE])
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`,
      [id, OWNER]
    );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), SALES, MEMBER]
  );
  for (const [id, slug] of [
    [CLIENT, "client"],
    [PATIENT, "patient"],
  ])
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1, $2, $2, 'role', 'shared')`,
      [id, slug]
    );
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  engine.close();
});

/** LEAD is a client and a patient, HIDDEN a patient only; both are indexed. */
beforeEach(async () => {
  h.index.clear();
  h.jobs = [];
  for (const table of ["entity_facets", "entities", "space_access"])
    await q(`delete from ${table}`, []);
  for (const [role, space] of [
    [CLIENT, SALES],
    [PATIENT, OTHER_SPACE],
  ])
    await q(
      `insert into space_access (id, object_type, object_id, workspace_id) values ($1, 'profile', $2, $3)`,
      [randomUUID(), role, space]
    );
  for (const id of [LEAD, HIDDEN]) {
    await q(
      `insert into entities (id, user_id, title, type, created_at, updated_at) values ($1, $2, 'Acme', 'company', now(), now())`,
      [id, OWNER]
    );
    await wear(randomUUID(), id, PATIENT);
  }
  await wear(LEAD_ROLE, LEAD, CLIENT);
  await index(LEAD);
  await index(HIDDEN);
});

describe("a record shared by a role granted to the reader's space", () => {
  it("is found by that space's people, and only by the role that is theirs", async () => {
    expect(await found(MEMBER)).toEqual([LEAD]);
    expect(await found(OWNER)).toEqual([LEAD, HIDDEN].sort());
  });

  it("the grant withdrawn: gone at once, nothing indexed again", async () => {
    await q(`delete from space_access where object_id = $1`, [CLIENT]);
    expect(await found(MEMBER)).toEqual([]);
  });

  it("the role taken off, its entry still old: not shown, not counted", async () => {
    await q(`update entity_facets set deleted_at = now() where id = $1`, [
      LEAD_ROLE,
    ]);
    expect(await search(MEMBER)).toMatchObject({ results: [], found: 0 });
  });

  it("the record moved into another space, its entry still old: not shown", async () => {
    await q(`update entities set workspace_id = $1 where id = $2`, [
      OTHER_SPACE,
      LEAD,
    ]);
    expect(await search(MEMBER)).toMatchObject({ results: [], found: 0 });
    // Indexed again, no role is left to match it by.
    await index(LEAD);
    expect(h.index.get(LEAD)).not.toHaveProperty("podSharedRoleIds");
  });

  it("says nothing of a role of another space: not in the hit, not by asking for it", async () => {
    const { results } = await search(MEMBER, { facetBy: ["facetSlugs"] });
    const said = JSON.stringify(results);
    for (const word of ["patient", PATIENT, CLIENT, OTHER_SPACE])
      expect(said).not.toContain(word);
    expect(h.index.get(LEAD)!.facetSlugs).toContain("patient");

    expect(await search(MEMBER, { facetSlugs: ["patient"] })).toMatchObject({
      results: [],
      found: 0,
    });
    expect(await found(MEMBER, { facetSlugs: ["client"] })).toEqual([LEAD]);
  });
});

it("undoing the work that gave a role indexes its record again", async () => {
  const { reverted } = await safeRevert({
    targets: [{ kind: "facet", id: LEAD_ROLE }],
    mode: "skip_touched",
    actor: { userId: OWNER },
    database: db,
  });
  expect(reverted).toHaveLength(1);
  expect(h.jobs).toEqual([
    {
      name: "search-index",
      data: expect.objectContaining({
        collection: "entities",
        operation: "upsert",
        documentId: LEAD,
      }),
    },
  ]);
});
