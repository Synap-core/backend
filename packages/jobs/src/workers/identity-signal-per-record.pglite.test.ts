/**
 * Each record holds its own identity signals (0611), with the code that runs
 * today: the REAL LinkedIn import and feed workers, the upsert and create
 * doors, the identity match and the migration itself, on PGlite that starts on
 * the index per (type, value) and is then migrated.
 *
 *  - the migration keeps every signal, and a second record may then hold one;
 *  - with two holders of a value, the asker's own record answers first;
 *    anybody else gets the oldest, the record it answered with one holder;
 *  - several of the asker's own records: always the oldest;
 *  - two creates at once by one person, for one contact, make one record (the
 *    identity lock).
 *
 * NEGATIVE CONTROLS: run the upsert without `withIdentityLock` and "two
 * imports at once" fails; run the create door without it and "two feeds at
 * once" fails; drop the own-first order and the first test fails; empty the
 * migration and the first test fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  class EventRepository {
    append = async () => undefined;
  }
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository,
    eventRepository: new EventRepository(),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return { ...actual, dispatchOwed: async () => 0 };
});
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => ({ endpoint: "", apiKey: "" }),
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  db as pgDb,
  extractIdentitySignals,
  registerIdentityLock,
  registerIdentitySignals,
  resolveIdentity,
} from "@synap/database";
import { handleLinkedInBulkImport } from "./linkedin-bulk-import.js";
import { handleEntityExtract } from "./entity-extract-worker.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations"
);
const migration = (name: string) =>
  readFileSync(resolve(MIGRATIONS, name), "utf8");

/** One section at a time per key, in this process (the Postgres one's twin). */
function memoryLock() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(keys: readonly string[], fn: () => Promise<T>) => {
    const before = keys.map((k) => tails.get(k));
    let release!: () => void;
    const mine = new Promise<void>((done) => (release = done));
    for (const k of keys) tails.set(k, mine);
    await Promise.all(before);
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/** 0611 as the runner applies it (idempotent). */
const migrate = () =>
  h.client!.exec(
    migration("0611_identity_signal_per_record.sql").replace(
      /SET LOCAL[^;]*;/,
      ""
    )
  );

const ANA = randomUUID();
const BEN = randomUUID();
const CAL = randomUUID();
const SPACE = randomUUID();
const SOURCE = randomUUID();
const SUB1 = randomUUID();
const SUB2 = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

async function record(
  owner: string,
  type: string,
  properties: Record<string, unknown>,
  createdAt: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, created_at)
     values ($1, $2, null, $3, 'Lea Martin', $4::jsonb, $5)`,
    [id, owner, type, JSON.stringify(properties), createdAt]
  );
  await registerIdentitySignals(
    pgDb as never,
    id,
    extractIdentitySignals(properties, { kind: type }),
    "test"
  );
  return id;
}

const recordsOf = (owner: string, type: string) =>
  q<{ id: string }>(
    `select id from entities where user_id = $1 and type = $2`,
    [owner, type]
  );

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  // The external link's own key, as the baseline declares it.
  const link =
    /CREATE UNIQUE INDEX IF NOT EXISTS "entity_external_links_provider_external_id_connection_idx"[\s\S]*?;/.exec(
      migration("0000_baseline_schema.sql")
    );
  if (link) await h.client!.exec(link[0]);
  // The index before 0611, then 0611 itself.
  await h.client!.exec(
    `create unique index entity_identity_signals_type_value_idx on entity_identity_signals (signal_type, signal_value)`
  );
  for (const [slug, name] of [
    ["person", "Person"],
    ["bookmark", "Bookmark"],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope)
       values ($1, $2, $3, 'kind', true, 'system', 'pod')`,
      [randomUUID(), slug, name]
    );
  }
  for (const id of [ANA, BEN, CAL]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [SPACE, ANA]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [SPACE, ANA]
  );
  await q(
    `insert into source_configs (id, user_id, provider_type, name, config) values ($1, $2, 'rss-direct', 'News', '{}'::jsonb)`,
    [SOURCE, ANA]
  );
}, 120_000);

beforeEach(async () => {
  registerIdentityLock(undefined);
  await h.client!.exec(
    `delete from event_outbox; delete from entity_external_links; delete from entity_identity_signals; delete from entities; delete from source_subscriptions;`
  );
});

describe("0611, with the code that runs today", () => {
  it("keeps every signal; a second record may then hold one, and the asker's own record answers first", async () => {
    const theirs = await record(
      BEN,
      "person",
      { email: "lea@example.test" },
      "2026-01-01T00:00:00Z"
    );
    const ask = (userId: string) =>
      resolveIdentity(pgDb as never, {
        userId,
        kindSlug: "person",
        signals: [{ type: "email", value: "lea@example.test" }],
      });
    expect((await ask(ANA)).entity?.id).toBe(theirs);

    await migrate();
    expect(
      await q(
        `select entity_id from entity_identity_signals where signal_value = 'lea@example.test'`
      )
    ).toEqual([{ entity_id: theirs }]);

    const mine = await record(
      ANA,
      "person",
      { email: "lea@example.test" },
      "2026-06-01T00:00:00Z"
    );
    expect(
      (
        await q<{ entity_id: string }>(
          `select entity_id from entity_identity_signals where signal_value = 'lea@example.test' order by entity_id`
        )
      ).map((r) => r.entity_id)
    ).toEqual([theirs, mine].sort());

    // Each asker's own record first; anybody else gets the oldest, as before.
    expect((await ask(ANA)).entity?.id).toBe(mine);
    expect((await ask(BEN)).entity?.id).toBe(theirs);
    expect((await ask(CAL)).entity?.id).toBe(theirs);
  });

  it("several of the asker's own records hold a value: always the oldest", async () => {
    await migrate();
    const first = await record(
      ANA,
      "person",
      { email: "omar@example.test" },
      "2026-02-01T00:00:00Z"
    );
    await record(
      ANA,
      "person",
      { email: "omar@example.test" },
      "2026-03-01T00:00:00Z"
    );
    for (let i = 0; i < 2; i++) {
      const r = await resolveIdentity(pgDb as never, {
        userId: ANA,
        kindSlug: "person",
        signals: [{ type: "email", value: "omar@example.test" }],
      });
      expect(r.entity?.id).toBe(first);
    }
  });

  it("two imports at once by one person, of one new contact: one record", async () => {
    await migrate();
    registerIdentityLock(memoryLock());
    const run = () =>
      handleLinkedInBulkImport({
        id: randomUUID(),
        name: "linkedin-bulk-import",
        data: {
          workspaceId: SPACE,
          userId: ANA,
          contacts: [
            {
              externalId: "nora@example.test",
              name: "Nora",
              email: "nora@example.test",
            },
          ],
        },
      } as never);
    await Promise.all([run(), run()]);
    expect(await recordsOf(ANA, "person")).toHaveLength(1);
  });

  it("two feeds at once bring one person one address: one record", async () => {
    await migrate();
    registerIdentityLock(memoryLock());
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1, $2, $3, $5), ($4, $2, $6, $5)`,
      [SUB1, ANA, randomUUID(), SUB2, SOURCE, randomUUID()]
    );
    const follow = (subscriptionId: string) =>
      handleEntityExtract({
        data: {
          runId: randomUUID(),
          subscriptionId,
          feedId: randomUUID(),
          userId: ANA,
          items: [{ url: "https://a.test/one", title: "One" }] as never,
        },
      });
    await Promise.all([follow(SUB1), follow(SUB2)]);
    expect(await recordsOf(ANA, "bookmark")).toHaveLength(1);
  });
});

describe("a LinkedIn file writes only on what its person may write", () => {
  const nora = { email: "nora@example.test" };
  const importAs = (userId: string, contact: Record<string, unknown>) =>
    handleLinkedInBulkImport({
      id: randomUUID(),
      name: "linkedin-bulk-import",
      data: { workspaceId: SPACE, userId, contacts: [contact] },
    } as never);
  const noraFile = { externalId: nora.email, name: "Nora", ...nora };

  /** All a record carries, its links and signals included. */
  const carried = async (id: string) => ({
    record: await q(`select * from entities where id = $1`, [id]),
    links: await q(
      `select * from entity_external_links where entity_id = $1 order by id`,
      [id]
    ),
    signals: await q(
      `select signal_type, signal_value from entity_identity_signals where entity_id = $1 order by 1, 2`,
      [id]
    ),
  });

  /** A record in a space of Ben's, where Ana holds `role`. */
  async function inBensSpace(role: "editor" | "viewer") {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Partners', $2)`,
      [space, BEN]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)`,
      [space, ANA, role]
    );
    const id = await record(BEN, "person", nora, "2026-01-01T00:00:00Z");
    await q(`update entities set workspace_id = $2 where id = $1`, [id, space]);
    return id;
  }

  it.each([
    [
      "in no space",
      async () => record(BEN, "person", nora, "2026-01-01T00:00:00Z"),
    ],
    ["in a space they only view", () => inBensSpace("viewer")],
  ])(
    "another person's contact %s is left as it is and not named",
    async (_where, theirs) => {
      await migrate();
      const other = await theirs();
      const before = await carried(other);
      await importAs(ANA, noraFile);
      expect(await carried(other)).toEqual(before);
      expect(await recordsOf(ANA, "person")).toHaveLength(1);
      const told = await q(`select * from event_outbox`);
      expect(JSON.stringify(told)).not.toContain(other);
    }
  );

  it.each([
    [
      "their own contact",
      () => record(ANA, "person", nora, "2026-01-01T00:00:00Z"),
    ],
    ["a contact of a space they may write in", () => inBensSpace("editor")],
  ])("%s is matched", async (_which, existing) => {
    await migrate();
    const id = await existing();
    await importAs(ANA, noraFile);
    expect(await recordsOf(ANA, "person")).toHaveLength(
      (
        await q(`select 1 from entities where id = $1 and user_id = $2`, [
          id,
          ANA,
        ])
      ).length
    );
    expect((await carried(id)).links).toHaveLength(1);
  });

  it.each([
    ["with an address", noraFile],
    ["with a name only", { externalId: "nora-nil", name: "Nora Nil" }],
  ])(
    "imported twice after someone else, %s: one record",
    async (_how, file) => {
      await migrate();
      await importAs(BEN, file);
      await importAs(ANA, file);
      await importAs(ANA, file);
      expect(await recordsOf(ANA, "person")).toHaveLength(1);
      expect(await recordsOf(BEN, "person")).toHaveLength(1);
    }
  );
});

describe("a feed item writes only on what its person may write", () => {
  it("another person's record of the same address is left as it is and not named", async () => {
    await migrate();
    const other = await record(
      BEN,
      "bookmark",
      { url: "https://a.test/one" },
      "2026-01-01T00:00:00Z"
    );
    const carried = async () => [
      await q(`select * from entities where id = $1`, [other]),
      await q(
        `select signal_type, signal_value from entity_identity_signals where entity_id = $1 order by 1, 2`,
        [other]
      ),
    ];
    const before = await carried();
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1, $2, $3, $4)`,
      [SUB1, ANA, randomUUID(), SOURCE]
    );
    await handleEntityExtract({
      data: {
        runId: randomUUID(),
        subscriptionId: SUB1,
        feedId: randomUUID(),
        userId: ANA,
        items: [{ url: "https://a.test/one", title: "One" }] as never,
      },
    });
    expect(await recordsOf(ANA, "bookmark")).toHaveLength(1);
    expect(await carried()).toEqual(before);
    const told = await q(`select * from event_outbox`);
    expect(told.length).toBeGreaterThan(0);
    expect(JSON.stringify(told)).not.toContain(other);
  });
});
