/**
 * Libraries P0–P2 (design b6ad886c) on a REAL Postgres (PGlite): the `library`
 * role seeded by its boot seeder, a 50-item snippet library, and the three
 * doors that read it — `synap_search_library` (`search.ts`), find's
 * `libraries` catalog and ask's pointer (`discover.ts`).
 *
 * The design's P2 acceptance, measured here:
 *   - a filter-only query matches SQL exactly (the ids equal the rows the
 *     filter selects, computed independently from the seed);
 *   - a text query hits its golden item in the top 5 for at least 8 of 10
 *     golden queries (the lexical leg alone: the recall leg is stubbed empty,
 *     so this is the floor when the index and the embedding provider are down);
 *   - a wrong field is refused with the valid list;
 *   - p95 latency under 500 ms (in-process; the live pod adds the network).
 * And P1: find lists the library with its count and door, the Personal library
 * beside it; ask points to the library when a hit is one of its items.
 *
 * WHAT IS REAL: the role seeder, every library read and its floors (entity
 * floor, facet lens, key grant), the filter compiler, the lexical ranker.
 * WHAT IS STUBBED: the text + meaning recall (`hybridRecall`, which needs
 * Typesense and the embedding provider): injected through `deps.hybrid`.
 * P3, a computer-held library: the door routes it to its engine's read
 * recipe on the computer its location names, through the capability door
 * (stubbed here: `deps.elsewhere`; the wait itself is covered by
 * `host-jobs/hosted-verbs.pglite.test.ts`), checks first that the recipe is
 * a read there (`deps.computerRead`), and reads what it printed into the one
 * row shape: computer paths only, the library's licence.
 * NOT COVERED: the live index, the live runner.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const d = await h.init();
  return { ...actual, db: d, getDb: async () => d };
});

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  ensureLibraryRoleProfile,
  runWithGrant,
  ProfileRepository,
  PropertyDefRepository,
  ProfilePropertyRepository,
  PropertyValueType,
  ProfileScope,
  type KeyGrant,
} from "@synap/database";
import { searchLibrary } from "../search.js";
import { searchLibrariesCatalog, suggestLibrariesForAsk } from "../discover.js";

const OWNER = randomUUID();
const OTHER = randomUUID();
const LIBRARY = randomUUID();
const SOUNDS = randomUUID();
const STRAY = randomUUID();

const USES = ["email", "message", "prompt", "reply", "other"] as const;
const CHANNELS = ["email", "linkedin"] as const;
const LANGS = ["en", "fr"] as const;

/** The 10 golden items: a title, and the query that must find it. */
const GOLDEN = [
  ["Invoice reminder for late payers", "invoice reminder"],
  ["Onboarding welcome for new clients", "welcome a new client"],
  ["Refund apology after a failed order", "apology for a refund"],
  ["Meeting follow-up with next steps", "follow-up after the meeting"],
  ["Price increase notice for subscribers", "notice of a price increase"],
  ["Holiday closure announcement", "closed for the holidays"],
  ["Password reset instructions", "reset a password"],
  ["Webinar invitation for the spring launch", "invite to the webinar"],
  ["Contract renewal proposal", "renewal of the contract"],
  ["Feedback survey after delivery", "survey for feedback"],
] as const;

/** Filler words, shared by many items, so the golden words stay rare. */
const FILLER = [
  "reminder",
  "welcome",
  "notice",
  "client",
  "order",
  "launch",
  "update",
  "note",
];

interface Item {
  id: string;
  title: string;
  use: string;
  channel: string;
  language: string;
}
const items: Item[] = [];

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
/** A table from the drizzle schema, with literal column defaults kept. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const d = c.default as unknown;
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at") {
      def = " default now()";
    } else if (d !== undefined && !(d instanceof SQL) && !c.primary) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (Array.isArray(d)) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d)}'`;
    } else if (c.hasDefault && type === "jsonb") {
      def = ` default '{}'::jsonb`;
    } else if (c.hasDefault && type.startsWith("timestamp")) {
      def = " default now()";
    }
    return `"${c.name}" ${type}${pk}${def}`;
  });
  // A composite primary key (profile_properties): the seeder's upsert names it
  // as its ON CONFLICT target, which Postgres refuses without the constraint.
  const composite = cfg.primaryKeys[0];
  if (composite)
    cols.push(
      `primary key (${composite.columns.map((c) => `"${c.name}"`).join(", ")})`
    );
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** The stubbed recall leg: what it should return for a query. */
let recall: (query: string) => string[] = () => [];
const hybrid = async (args: { query: string; projectIds: Set<string> }) => ({
  ids: recall(args.query).filter((id) => args.projectIds.has(id)),
  usedVector: true,
});
const noRecall = async () => ({ ids: [] as string[], usedVector: false });

beforeAll(async () => {
  const db = (await h.init()) as never;
  for (const table of Object.values(schema)) {
    try {
      getTableConfig(table as PgTable);
    } catch {
      continue;
    }
    await h.client!.exec(ddlFor(table as PgTable)).catch(() => undefined);
  }
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'owner@x.test', 'Owner', 'human'), ($2, 'other@x.test', 'Other', 'human')`,
    [OWNER, OTHER]
  );

  // P0: the role, through its boot seeder.
  const seeded = await ensureLibraryRoleProfile();
  expect(seeded.error, seeded.message).toBeUndefined();

  // The item kind: `snippet` with three fields and a secret one.
  const profileRepo = new ProfileRepository(db);
  const defRepo = new PropertyDefRepository(db);
  const linkRepo = new ProfilePropertyRepository(db);
  const kind = await profileRepo.create({
    slug: "snippet",
    displayName: "Snippet",
    scope: ProfileScope.SYSTEM,
    origin: "core",
  });
  for (const [i, [slug, valueType]] of (
    [
      ["use", PropertyValueType.STRING],
      ["channel", PropertyValueType.STRING],
      ["language", PropertyValueType.STRING],
      ["apiToken", "secret"],
    ] as const
  ).entries()) {
    const def = await defRepo.create({
      slug,
      valueType: valueType as PropertyValueType,
      profileId: kind.id,
      workspaceId: null,
    });
    await linkRepo.link({
      profileId: kind.id,
      propertyDefId: def.id,
      displayOrder: i,
    });
  }

  const [role] = (
    await q<{ id: string }>(`select id from profiles where slug = 'library'`)
  ).rows;
  // The library: a note wearing the role, its card as the preview.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, null, 'note', 'Snippet library', 'Reusable texts for email and LinkedIn', '{}')`,
    [LIBRARY, OWNER]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, null, $5)`,
    [
      randomUUID(),
      LIBRARY,
      role!.id,
      OWNER,
      JSON.stringify({
        itemKind: "snippet",
        storage: "pod",
        engine: "text",
        filterFields: ["use", "channel"],
        licence: "Internal use",
      }),
    ]
  );
  // A computer-held library: searched on its computer (P3), by its engine.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, null, 'note', 'Ocular sound effects library', 'Sounds by role, UCS category and pack', '{}')`,
    [SOUNDS, OWNER]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, null, $5)`,
    [
      randomUUID(),
      SOUNDS,
      role!.id,
      OWNER,
      JSON.stringify({
        itemKind: "content-asset",
        storage: "computer",
        location: "devbox:/data/media-library/sfx/ocular",
        engine: "soundlib",
        itemCount: 9873,
        licence: "Ocular Sounds Full Access v19",
      }),
    ]
  );

  // 50 items: the 10 golden ones, then 40 fillers.
  for (let n = 0; n < 50; n++) {
    const golden = GOLDEN[n];
    const title = golden
      ? golden[0]
      : `Snippet ${n}: ${FILLER[n % FILLER.length]} ${FILLER[(n * 3) % FILLER.length]}`;
    const item: Item = {
      id: randomUUID(),
      title,
      use: USES[n % USES.length]!,
      channel: CHANNELS[n % CHANNELS.length]!,
      language: LANGS[Math.floor(n / 5) % LANGS.length]!,
    };
    items.push(item);
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, null, 'snippet', $3, null, $4)`,
      [
        item.id,
        OWNER,
        title,
        JSON.stringify({
          use: item.use,
          channel: item.channel,
          language: item.language,
          apiToken: "s3cret",
        }),
      ]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, null, $3, $4, 'part_of')`,
      [randomUUID(), OWNER, item.id, LIBRARY]
    );
  }
  // A snippet NOT in the library, matching a golden query word for word.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, null, 'snippet', 'Invoice reminder for late payers', null, '{"use":"email","channel":"email","language":"en"}')`,
    [STRAY, OWNER]
  );
  // Two things the person kept: their Personal library.
  for (const title of ["A long read on pricing", "Brand moodboard"]) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, metadata) values ($1, $2, null, $3, 'markdown', '{"importItem":{"title":"x"}}')`,
      [randomUUID(), OWNER, title]
    );
  }
}, 180_000);

describe("search_library on a pod-held library (P2)", () => {
  it("a filter-only query matches the SQL selection exactly", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: LIBRARY,
        filters: [
          { field: "use", operator: "equals", value: "email" },
          { field: "channel", operator: "equals", value: "email" },
        ],
        limit: 50,
      },
      { hybrid: noRecall }
    );
    if (!r.ok) throw new Error(r.error);
    const expected = items
      .filter((i) => i.use === "email" && i.channel === "email")
      .map((i) => i.id)
      .sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(r.rows.map((row) => row.itemId).sort()).toEqual(expected);
    expect(r.libraries[0]).toMatchObject({
      id: LIBRARY,
      searched: true,
      matched: expected.length,
      itemCount: 50,
    });
    // The stray snippet outside the library never comes back.
    expect(r.rows.map((row) => row.itemId)).not.toContain(STRAY);
    // A secret field is never a value.
    for (const row of r.rows) {
      expect(row.values).not.toHaveProperty("apiToken");
      expect(row.why).toContain("filters");
      expect(row.licence).toBe("Internal use");
    }
  });

  it("a text query hits its golden item in the top 5 for at least 8 of 10 (words only)", async () => {
    let hits = 0;
    const misses: string[] = [];
    for (const [n, [, query]] of GOLDEN.entries()) {
      const r = await searchLibrary(
        { userId: OWNER, library: LIBRARY, query, limit: 5 },
        { hybrid: noRecall }
      );
      if (!r.ok) throw new Error(r.error);
      expect(r.meaning).toBe("unavailable");
      if (r.rows.some((row) => row.itemId === items[n]!.id)) hits++;
      else misses.push(query);
    }
    expect(hits, `missed: ${misses.join(" | ")}`).toBeGreaterThanOrEqual(8);
  });

  it("the meaning leg is fused in and says so", async () => {
    // A paraphrase none of whose words is in any item: only the meaning leg
    // can find it. (A query sharing a word with other items, e.g. "after" or
    // "we" inside "welcome", puts a words-only hit level with the meaning hit
    // under RRF, and then the order between the two is not this test's claim.)
    const target = items[3]!.id;
    const paraphrase = "what to share once the call ended";
    recall = (query) => (query === paraphrase ? [target] : []);
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: LIBRARY,
        query: paraphrase,
        limit: 5,
      },
      { hybrid }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.meaning).toBe("searched");
    expect(r.rows[0]).toMatchObject({ itemId: target });
    expect(r.rows[0]!.why).toContain("meaning");
  });

  it("a wrong field is refused with the valid list", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: LIBRARY,
        filters: [{ field: "duration", operator: "less_than", value: 2 }],
      },
      { hybrid: noRecall }
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/Unknown field "duration"/);
    // The library's own filter fields first, never the secret one.
    expect(r.validFields?.slice(0, 2)).toEqual(["use", "channel"]);
    expect(r.validFields).toContain("language");
    expect(r.validFields).toContain("title");
    expect(r.validFields).not.toContain("apiToken");
  });

  it("p95 under 500 ms (in-process)", async () => {
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const r = await searchLibrary(
        {
          userId: OWNER,
          library: LIBRARY,
          query: GOLDEN[i % GOLDEN.length]![1],
          filters: [{ field: "language", operator: "equals", value: "en" }],
        },
        { hybrid: noRecall }
      );
      times.push(performance.now() - t0);
      expect(r.ok).toBe(true);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    console.log(`search_library p95 over 20 runs: ${p95.toFixed(1)} ms`);
    expect(p95).toBeLessThan(500);
  });

  it("a library the caller cannot read is refused, never searched", async () => {
    const r = await searchLibrary(
      { userId: OTHER, library: LIBRARY, query: "invoice" },
      { hybrid: noRecall }
    );
    expect(r.ok).toBe(false);
  });

  it("the Personal library takes words, never filters", async () => {
    const r = await searchLibrary({
      userId: OWNER,
      library: "personal",
      query: "pricing",
      filters: [{ field: "title", operator: "contains", value: "x" }],
    });
    expect(r.ok).toBe(false);
  });

  it("by kind: every library of that item kind", async () => {
    const r = await searchLibrary(
      { userId: OWNER, kind: "snippet", query: "password reset", limit: 3 },
      { hybrid: noRecall }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.libraries.map((l) => l.id)).toEqual([LIBRARY]);
    expect(r.rows[0]!.itemId).toBe(items[6]!.id);
  });
});

describe("search_library on a computer-held library (P3)", () => {
  type Run = NonNullable<Parameters<typeof searchLibrary>[1]>["elsewhere"];
  const asked: Array<Record<string, unknown>> = [];
  const isRead = async () => null;
  const answering =
    (result: unknown): Run =>
    async (req) => {
      asked.push(req as unknown as Record<string, unknown>);
      return { kind: "run", result };
    };
  const done = (output: unknown) => ({
    status: "done",
    hostJobId: "11111111-2222-4333-8444-555555555555",
    computer: { id: "machine-devbox", name: "devbox" },
    capabilityKey: "soundlib",
    recipe: "library-search",
    output,
    timing: { pickupMs: 310, runMs: 820 },
  });
  const ROW = {
    key: "685cab98",
    title: "Freezer Door Cracks 05",
    kind: "sfx",
    values: { pack: "Carved", duration: 0.866 },
    why: ["title: door"],
    score: 0.0164,
    // A URL is never let out of a computer library, whatever the engine says.
    location: {
      path: "devbox:/data/media-library/sfx/ocular/Carved/Freezer Door Cracks 05.wav",
      url: "https://files.example/door.wav",
    },
    licence: "ocular-full-access-v19",
  };

  it("is searched on its computer: one row shape, devbox: paths, the library's licence", async () => {
    asked.length = 0;
    const r = await searchLibrary(
      {
        userId: OWNER,
        agentUserId: "agent-1",
        library: SOUNDS,
        query: "door",
        filters: [{ field: "pack", operator: "equals", value: "Carved" }],
        limit: 10,
      },
      {
        hybrid: noRecall,
        computerRead: isRead,
        elsewhere: answering(done({ rows: [ROW], matched: 28 })),
      }
    );
    if (!r.ok) throw new Error(r.error);
    // The engine's read recipe, on the computer its location names, with
    // the engine's own field names (no `properties.` prefix).
    expect(asked).toEqual([
      expect.objectContaining({
        userId: OWNER,
        agentUserId: "agent-1",
        verbId: "computer.run_recipe",
        parameters: {
          capability: "soundlib",
          recipe: "library-search",
          computer: "devbox",
          params: {
            location: "devbox:/data/media-library/sfx/ocular",
            query: "door",
            filters: expect.any(String),
            limit: 10,
          },
        },
      }),
    ]);
    const sent = (asked[0]!.parameters as { params: { filters: string } })
      .params.filters;
    expect(JSON.parse(sent)).toEqual([
      expect.objectContaining({
        field: "pack",
        operator: "equals",
        value: "Carved",
      }),
    ]);
    expect(r.libraries[0]).toMatchObject({
      id: SOUNDS,
      storage: "computer",
      searched: true,
      matched: 28,
      timing: { pickupMs: 310, runMs: 820 },
    });
    expect(r.rows).toEqual([
      {
        key: "685cab98",
        title: "Freezer Door Cracks 05",
        kind: "content-asset",
        values: { pack: "Carved", duration: 0.866 },
        why: ["title: door"],
        score: 0.0164,
        library: SOUNDS,
        location: {
          path: "devbox:/data/media-library/sfx/ocular/Carved/Freezer Door Cracks 05.wav",
        },
        licence: "Ocular Sounds Full Access v19",
      },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/https?:\/\//);
  });

  it("still running after the wait: searched:false with the hostJobId to read it later", async () => {
    const r = await searchLibrary(
      { userId: OWNER, library: SOUNDS, query: "door" },
      {
        hybrid: noRecall,
        computerRead: isRead,
        elsewhere: answering({
          status: "queued",
          stillRunning: true,
          hostJobId: "11111111-2222-4333-8444-555555555555",
          computer: { id: "machine-devbox", name: "devbox" },
          capabilityKey: "soundlib",
          recipe: "library-search",
          message: "still running",
        }),
      }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.rows).toEqual([]);
    expect(r.libraries[0]).toMatchObject({
      searched: false,
      hostJobId: "11111111-2222-4333-8444-555555555555",
      reason: expect.stringMatching(/devbox after 10 s.*hostJobId/),
    });
  });

  it("a recipe that is not a read there is refused before anything runs, never a proposal", async () => {
    asked.length = 0;
    const r = await searchLibrary(
      { userId: OWNER, library: SOUNDS, query: "door" },
      {
        hybrid: noRecall,
        computerRead: async () =>
          "“library-search” (soundlib) on devbox does not declare itself a read",
        elsewhere: answering(done({ rows: [ROW] })),
      }
    );
    if (!r.ok) throw new Error(r.error);
    expect(asked).toEqual([]);
    expect(r.libraries[0]).toMatchObject({
      searched: false,
      reason: expect.stringMatching(/does not declare itself a read/),
    });
  });

  it("a run the capability door refuses says why (an agent's untrusted read is never filed)", async () => {
    const r = await searchLibrary(
      { userId: OWNER, library: SOUNDS, query: "door" },
      {
        hybrid: noRecall,
        computerRead: isRead,
        elsewhere: async () => ({
          kind: "refused",
          reason: "It would need the person's review, so it was not run.",
        }),
      }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.libraries[0]).toMatchObject({
      searched: false,
      reason: expect.stringMatching(/review/),
    });
  });

  it("a field the engine cannot filter on is refused with its valid fields", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: SOUNDS,
        query: "door",
        filters: [{ field: "loudness", operator: "equals", value: 1 }],
      },
      {
        hybrid: noRecall,
        computerRead: isRead,
        elsewhere: answering(
          done({
            error: "soundlib cannot filter on loudness with equals",
            validFields: ["duration", "pack", "role"],
          })
        ),
      }
    );
    expect(r).toMatchObject({
      ok: false,
      validFields: ["duration", "pack", "role"],
      error: expect.stringMatching(/loudness/),
    });
  });

  it("an engine that printed nothing readable is named, never an empty list", async () => {
    const r = await searchLibrary(
      { userId: OWNER, library: SOUNDS, query: "door" },
      {
        hybrid: noRecall,
        computerRead: isRead,
        elsewhere: answering(done(null)),
      }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.libraries[0]).toMatchObject({
      searched: false,
      reason: expect.stringMatching(/printed no answer/),
    });
  });

  it("a hostJobId reads ONE library's pending search: a kind-wide call is refused", async () => {
    const r = await searchLibrary({
      userId: OWNER,
      kind: "content-asset",
      hostJobId: "11111111-2222-4333-8444-555555555555",
    });
    expect(r.ok).toBe(false);
    const pod = await searchLibrary(
      {
        userId: OWNER,
        library: LIBRARY,
        hostJobId: "11111111-2222-4333-8444-555555555555",
      },
      { hybrid: noRecall }
    );
    expect(pod).toMatchObject({
      ok: false,
      error: expect.stringMatching(/held in the pod/),
    });
  });
});

describe("discovery (P1)", () => {
  it("find lists the library with its item kind, count and door", async () => {
    const r = await searchLibrariesCatalog({
      query: "snippet library",
      userId: OWNER,
      limit: 5,
    });
    if ("error" in r) throw new Error(r.error);
    const row = r.matches.find((m) => m.id === LIBRARY);
    expect(row).toMatchObject({
      title: "Snippet library",
      itemKind: "snippet",
      itemCount: 50,
      storage: "pod",
      door: { tool: "synap_search_library", args: { library: LIBRARY } },
    });
  });

  it("find lists the Personal library beside the others", async () => {
    const r = await searchLibrariesCatalog({
      query: "personal library",
      userId: OWNER,
      limit: 5,
    });
    if ("error" in r) throw new Error(r.error);
    const personal = r.matches.find((m) => m.id === "personal");
    expect(personal).toMatchObject({
      title: "Personal library",
      personal: true,
      itemCount: 2,
      door: { tool: "synap_search_library", args: { library: "personal" } },
    });
    // The asset libraries answer to "library" too: side by side.
    expect(r.matches.some((m) => m.id === LIBRARY)).toBe(true);
  });

  it("find lists a computer-held library with the count its engine declared", async () => {
    const r = await searchLibrariesCatalog({
      query: "sound effects",
      userId: OWNER,
      limit: 5,
    });
    if ("error" in r) throw new Error(r.error);
    expect(r.matches[0]).toMatchObject({
      id: SOUNDS,
      storage: "computer",
      itemCount: 9873,
      location: "devbox:/data/media-library/sfx/ocular",
    });
  });

  it("find names no library to a key whose grant reads no entity", async () => {
    const key: KeyGrant = {
      scopes: [
        {
          permissions: ["tool.read", "command.read", "playbook.read"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    };
    const r = await runWithGrant(key, () =>
      searchLibrariesCatalog({ query: "library", userId: OWNER, limit: 10 })
    );
    if ("error" in r) throw new Error(r.error);
    expect(r.matches).toEqual([]);
  });

  it("ask points to the library when a hit is one of its items", async () => {
    const hint = await suggestLibrariesForAsk({
      userId: OWNER,
      query: "do we have something to chase unpaid bills",
      hits: [{ id: items[0]!.id }],
      kinds: [],
    });
    expect(hint && "matches" in hint).toBe(true);
    if (!hint || !("matches" in hint)) return;
    expect(hint.matches[0]).toMatchObject({
      id: LIBRARY,
      reason: "holds_a_match",
      itemCount: 50,
      door: { tool: "synap_search_library", args: { library: LIBRARY } },
    });
    expect(hint.how).toMatch(/synap_search_library/);
  });

  it("ask points to a library its words name (wooden door sounds)", async () => {
    const hint = await suggestLibrariesForAsk({
      userId: OWNER,
      query: "do we have wooden door sounds",
      hits: [],
      kinds: [],
    });
    if (!hint || !("matches" in hint)) throw new Error("no pointer");
    expect(hint.matches.map((m) => m.id)).toContain(SOUNDS);
  });

  it("ask points nowhere when no library relates to the question", async () => {
    const hint = await suggestLibrariesForAsk({
      userId: OWNER,
      query: "who is the accountant",
      hits: [],
      kinds: [],
    });
    expect(hint).toBeUndefined();
  });
});

/**
 * Synap report 6a08a7e3: a library in a space whose item kind carries that
 * space's property OVERLAYS (Content OS screens: `screen`, `screen-theme`…).
 * The filters are checked and compiled against the kind's EFFECTIVE fields in
 * the library's own space (pod-wide defs plus its overlays), and the caller's
 * lens adds its own; a field no lens declares is still refused.
 */
describe("search_library and workspace property overlays", () => {
  const STUDIO = randomUUID(); // the library's space
  const OTHER_SPACE = randomUUID(); // another space with its own overlay
  const SHOTS = randomUUID();
  const shots: Array<{
    id: string;
    screen: string;
    format: string;
    angle: string;
  }> = [];

  beforeAll(async () => {
    const db = (await h.init()) as never;
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $3, 'Studio'), ($2, $3, 'Other space')`,
      [STUDIO, OTHER_SPACE, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner'), ($4, $5, $3, 'owner')`,
      [randomUUID(), STUDIO, OWNER, randomUUID(), OTHER_SPACE]
    );
    const profileRepo = new ProfileRepository(db);
    const defRepo = new PropertyDefRepository(db);
    const linkRepo = new ProfilePropertyRepository(db);
    const kind = await profileRepo.create({
      slug: "shot",
      displayName: "Shot",
      scope: ProfileScope.SYSTEM,
      origin: "core",
    });
    // `format` pod-wide; `screen` an overlay of the library's space only;
    // `angle` an overlay of another space only.
    for (const [i, [slug, workspaceId]] of (
      [
        ["format", null],
        ["screen", STUDIO],
        ["angle", OTHER_SPACE],
      ] as const
    ).entries()) {
      const def = await defRepo.create({
        slug,
        valueType: PropertyValueType.STRING,
        profileId: kind.id,
        workspaceId,
      });
      await linkRepo.link({
        profileId: kind.id,
        propertyDefId: def.id,
        displayOrder: i,
      });
    }
    const [role] = (
      await q<{ id: string }>(`select id from profiles where slug = 'library'`)
    ).rows;
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, $3, 'note', 'Product screens', 'Screens of the admin', '{}')`,
      [SHOTS, OWNER, STUDIO]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, $5, $6)`,
      [
        randomUUID(),
        SHOTS,
        role!.id,
        OWNER,
        STUDIO,
        JSON.stringify({
          itemKind: "shot",
          storage: "pod",
          engine: "text",
          // The role's own filter fields: an overlay one first.
          filterFields: ["screen", "format"],
        }),
      ]
    );
    const seed = [
      ["home", "desktop", "front"],
      ["home", "mobile", "side"],
      ["settings", "desktop", "front"],
      ["login", "mobile", "front"],
    ] as const;
    for (const [n, [screen, format, angle]] of seed.entries()) {
      const shot = { id: randomUUID(), screen, format, angle };
      shots.push(shot);
      await q(
        `insert into entities (id, user_id, workspace_id, type, title, preview, properties) values ($1, $2, $3, 'shot', $4, null, $5)`,
        [
          shot.id,
          OWNER,
          STUDIO,
          `Shot ${n}`,
          JSON.stringify({ screen, format, angle }),
        ]
      );
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5, 'part_of')`,
        [randomUUID(), OWNER, STUDIO, shot.id, SHOTS]
      );
    }
  }, 60_000);

  const idsWhere = (pick: (s: (typeof shots)[number]) => boolean) =>
    shots
      .filter(pick)
      .map((s) => s.id)
      .sort();

  it("an overlay field of the library's own space filters its items", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: SHOTS,
        filters: [{ field: "screen", operator: "equals", value: "home" }],
        limit: 50,
      },
      { hybrid: noRecall }
    );
    if (!r.ok) throw new Error(r.error);
    const expected = idsWhere((s) => s.screen === "home");
    expect(expected).toHaveLength(2);
    expect(r.rows.map((row) => row.itemId).sort()).toEqual(expected);
  });

  it("a pod-wide field still filters, beside an overlay one", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: SHOTS,
        // The caller's lens is the library's space: the same answer.
        workspaceId: STUDIO,
        filters: [
          { field: "format", operator: "equals", value: "mobile" },
          { field: "screen", operator: "equals", value: "home" },
        ],
        limit: 50,
      },
      { hybrid: noRecall }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.rows.map((row) => row.itemId)).toEqual(
      idsWhere((s) => s.format === "mobile" && s.screen === "home")
    );
    const podWide = await searchLibrary(
      {
        userId: OWNER,
        library: SHOTS,
        filters: [{ field: "format", operator: "equals", value: "desktop" }],
        limit: 50,
      },
      { hybrid: noRecall }
    );
    if (!podWide.ok) throw new Error(podWide.error);
    expect(podWide.rows.map((row) => row.itemId).sort()).toEqual(
      idsWhere((s) => s.format === "desktop")
    );
  });

  it("a field no space declares is refused with every valid field, the role's first", async () => {
    const r = await searchLibrary(
      {
        userId: OWNER,
        library: SHOTS,
        filters: [{ field: "duration", operator: "equals", value: "x" }],
      },
      { hybrid: noRecall }
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/Unknown field "duration" on shot/);
    // The role's filterFields are checked against the same effective fields:
    // the overlay one is kept, in the role's order.
    expect(r.validFields?.slice(0, 2)).toEqual(["screen", "format"]);
    expect(r.validFields).toContain("title");
    // Another space's overlay is not this library's field.
    expect(r.validFields).not.toContain("angle");
  });

  it("another space's overlay counts only through the caller's lens", async () => {
    const filters = [
      { field: "angle", operator: "equals", value: "front" },
      { field: "screen", operator: "equals", value: "home" },
    ];
    const without = await searchLibrary(
      { userId: OWNER, library: SHOTS, filters },
      { hybrid: noRecall }
    );
    expect(without).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Unknown field "angle"/),
    });
    const lensed = await searchLibrary(
      { userId: OWNER, library: SHOTS, workspaceId: OTHER_SPACE, filters },
      { hybrid: noRecall }
    );
    if (!lensed.ok) throw new Error(lensed.error);
    // Each clause compiled in the lens that declares it: both apply.
    expect(lensed.rows.map((row) => row.itemId)).toEqual(
      idsWhere((s) => s.angle === "front" && s.screen === "home")
    );
  });
});
