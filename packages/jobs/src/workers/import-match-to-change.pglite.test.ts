/**
 * An import or a followed source uses a known record only when its person may
 * change it: someone else's private record is no match, and the person gets a
 * record of their own; their own record still matches.
 *
 * Real: the LinkedIn import worker and the feed worker, the upsert and create
 * doors, the identity match, the owe, on PGlite. Stubbed: the event log, the
 * delivery, the classifier. The entity write floor is the API's, which this
 * package cannot load: a stand-in that lets a person change the records they
 * own (the cases need no other).
 *
 * NEGATIVE CONTROLS: drop `toChange` from the upsert's match and the LinkedIn
 * case fails; drop it from the create door's match and the feed case fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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

import { eq, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { registerEntityWriteFloor } from "@synap/database/channel-visibility";
import {
  db as pgDb,
  extractIdentitySignals,
  registerIdentitySignals,
} from "@synap/database";
import { handleLinkedInBulkImport } from "./linkedin-bulk-import.js";
import { handleEntityExtract } from "./entity-extract-worker.js";

// Stand-in for the API's entity write floor: a person changes what they own.
registerEntityWriteFloor((userId) => eq(schema.entities.userId, userId));

const ANA = randomUUID();
const BEN = randomUUID();
const SPACE = randomUUID();
const SOURCE = randomUUID();
const SUBSCRIPTION = randomUUID();
const FEED = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

async function record(
  owner: string,
  type: string,
  title: string,
  properties: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1, $2, null, $3, $4, $5::jsonb)`,
    [id, owner, type, title, JSON.stringify(properties)]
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
  q<{ id: string; title: string }>(
    `select id, title from entities where user_id = $1 and type = $2 order by created_at`,
    [owner, type]
  );

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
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
  for (const id of [ANA, BEN]) {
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
  await h.client!.exec(
    `delete from event_outbox; delete from entity_external_links; delete from entity_identity_signals; delete from entities; delete from source_subscriptions;`
  );
  await q(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1, $2, $3, $4)`,
    [SUBSCRIPTION, ANA, FEED, SOURCE]
  );
});

const importContacts = (...emails: string[]) =>
  handleLinkedInBulkImport({
    id: randomUUID(),
    name: "linkedin-bulk-import",
    data: {
      workspaceId: SPACE,
      userId: ANA,
      contacts: emails.map((email) => ({
        externalId: email,
        name: "Lea Martin",
        email,
      })),
    },
  } as never);

const follow = (...urls: string[]) =>
  handleEntityExtract({
    data: {
      runId: randomUUID(),
      subscriptionId: SUBSCRIPTION,
      feedId: FEED,
      userId: ANA,
      items: urls.map((url) => ({ url, title: `Item ${url}` })) as never,
    },
  });

describe("a LinkedIn import", () => {
  it("a contact someone else keeps to themselves becomes the importer's own record", async () => {
    const theirs = await record(BEN, "person", "Lea Martin", {
      email: "lea@example.test",
    });
    await importContacts("lea@example.test");
    const mine = await recordsOf(ANA, "person");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.id).not.toBe(theirs);
    expect(
      await q(`select 1 from entity_external_links where entity_id = $1`, [
        theirs,
      ])
    ).toEqual([]);
  });

  it("a contact the importer already has is that record", async () => {
    const own = await record(ANA, "person", "Lea Martin", {
      email: "lea@example.test",
    });
    await importContacts("lea@example.test");
    expect((await recordsOf(ANA, "person")).map((r) => r.id)).toEqual([own]);
  });
});

describe("a followed source", () => {
  it("an item someone else keeps to themselves becomes the follower's own record", async () => {
    const theirs = await record(BEN, "bookmark", "Theirs", {
      url: "https://a.test/lea",
    });
    await follow("https://a.test/lea");
    const mine = await recordsOf(ANA, "bookmark");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.id).not.toBe(theirs);
  });

  it("an item the follower already has is that record", async () => {
    const own = await record(ANA, "bookmark", "Mine", {
      url: "https://a.test/own",
    });
    await follow("https://a.test/own");
    expect((await recordsOf(ANA, "bookmark")).map((r) => r.id)).toEqual([own]);
  });
});
