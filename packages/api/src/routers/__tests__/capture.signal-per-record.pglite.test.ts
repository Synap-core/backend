/**
 * Each record holds its own identity signals (0611). Two people keep one phone
 * number: each gets one record of their own, however often they send it, and
 * nothing is written on the other's. Real `capture.thought`,
 * `materializeEntity`, `EntityUpsertService` and resolver on PGlite, starting
 * from the old one-holder index and applying the migration file. The lock is
 * an in-memory stand-in for the Postgres one (tested in `@synap/database`).
 *
 * Does NOT cover: existing records, which keep the signals they have.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  record: {} as { title?: string; properties?: Record<string, unknown> },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: {
      structure: async () => ({
        entities: [{ profileSlug: "lead", confidence: 1, ...h.record }],
      }),
    },
  }),
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true, allowed: true }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("@synap/events", async (importOriginal) => {
  const { stubOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    ...stubOwedFacts(),
    getBoss: () => ({ send: async () => null }),
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: String(body).length,
      checksum: "sha256:x",
    }),
    delete: async () => undefined,
  },
}));

import {
  externalLinksUniqueIndexDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";

const { captureRouter } = await import("../capture.js");
const {
  materializeEntity,
  EntityUpsertService,
  eventRepository,
  registerIdentityLock,
  resolveIdentity,
} = await import("@synap/database");

const ANA = randomUUID();
const BEN = randomUUID();
const PHONE = "+33600000001";
let anas: string;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function record(owner: string, title: string, phone?: string) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, profile_id, type, title, properties, created_at)
     select $1,$2,id,'lead',$3,'{}'::jsonb,now() from profiles where slug = 'lead'`,
    [id, owner, title]
  );
  if (phone) await signal(id, phone);
  return id;
}

const signal = (entityId: string, value: string) =>
  q(
    `insert into entity_identity_signals (id, entity_id, signal_type, signal_value) values (gen_random_uuid(),$1,'phone',$2)`,
    [entityId, value]
  );

const owned = async (owner: string) =>
  (
    await q<{ id: string }>(`select id from entities where user_id = $1`, [
      owner,
    ])
  ).rows.map((r) => r.id);

const stateOf = async (id: string) => ({
  record: (
    await q(`select title, properties from entities where id = $1`, [id])
  ).rows,
  signals: (
    await q(
      `select signal_value from entity_identity_signals where entity_id = $1`,
      [id]
    )
  ).rows,
});

/** One holder of a key at a time, as the Postgres lock gives across processes. */
function memoryLock() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(keys: readonly string[], fn: () => Promise<T>) => {
    const before = keys.map((k) => tails.get(k));
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    for (const k of keys) tails.set(k, mine);
    await Promise.all(before);
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(externalLinksUniqueIndexDdl());
  // The index as it was, then the migration.
  await q(
    `create unique index entity_identity_signals_type_value_idx on entity_identity_signals (signal_type, signal_value)`
  );
  const migration = readFileSync(
    new URL(
      "../../../../database/migrations/0611_identity_signal_per_record.sql",
      import.meta.url
    ),
    "utf8"
  );
  await h.client!.exec(migration.replace(/SET LOCAL[^;]*;/, ""));
  for (const id of [ANA, BEN]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x`,
    ]);
  }
  for (const slug of ["lead", "note"]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints)
       values (gen_random_uuid(),$1,$1,'kind','system','pod',true,'{}'::jsonb)`,
      [slug]
    );
  }
  const phone = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints, ui_hints) values ($1,'phone','string','{}'::jsonb,'{}'::jsonb)`,
    [phone]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required) select id,$1,false from profiles where slug = 'lead'`,
    [phone]
  );
  anas = await record(ANA, "Held by Ana", PHONE);
  registerIdentityLock(memoryLock());
}, 120_000);

const thought = async (userId: string, title: string, phone: string) => {
  h.record = { title, properties: { phone } };
  return captureRouter
    .createCaller({
      authenticated: true,
      userId,
      workspaceId: null,
      sessionId: null,
      agentUserId: null,
    } as never)
    .thought({ content: `${title}: what was said` });
};

describe("a phone number two people keep", () => {
  it("Ben captures it twice and imports it: one record of his, Ana's untouched", async () => {
    const before = await stateOf(anas);
    await thought(BEN, "Sam", PHONE);
    await thought(BEN, "Sam again", PHONE);
    await materializeEntity(
      {
        profileSlug: "lead",
        title: "Sam imported",
        properties: { phone: PHONE },
        userId: BEN,
        workspaceId: null,
        skipValidation: true,
      },
      {
        db: h.db as never,
        eventRepo: eventRepository,
        provenance: { createdByKind: "human", createdByUserId: BEN },
        dedup: "identity-signal",
      }
    );
    await new EntityUpsertService(h.db as never, eventRepository).upsert({
      profileSlug: "lead",
      title: "Sam synced",
      properties: { phone: PHONE },
      source: "import",
      externalId: "row-1",
      signals: [{ type: "phone", value: PHONE }],
      workspaceId: null,
      userId: BEN,
      provenance: { createdByKind: "human", createdByUserId: BEN },
    });
    expect(await owned(BEN)).toHaveLength(1);
    expect(await stateOf(anas)).toEqual(before);
  });

  it("two captures at once by one person make one record", async () => {
    const before = (await owned(BEN)).length;
    await Promise.all([
      thought(BEN, "Robin", "+33600000009"),
      thought(BEN, "Robin too", "+33600000009"),
    ]);
    expect(await owned(BEN)).toHaveLength(before + 1);
  });
});

describe("several readable holders of one value", () => {
  const match = (userId: string, value: string) =>
    resolveIdentity(h.db as never, {
      userId,
      signals: [{ type: "phone", value }],
    });

  it("takes the person's own, and picks nothing between two of their own", async () => {
    const carl = randomUUID();
    await q(`insert into users (id, user_type) values ($1,'human')`, [carl]);
    const own = await record(carl, "Carl one", "+33600000002");
    expect((await match(carl, "+33600000002")).entity?.id).toBe(own);

    const second = await record(carl, "Carl two", "+33600000002");
    const answer = await match(carl, "+33600000002");
    expect(answer.match).toBeNull();
    expect(answer.candidates.map((c) => c.id).sort()).toEqual(
      [own, second].sort()
    );
  });
});
