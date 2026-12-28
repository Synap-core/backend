/**
 * A LinkedIn import says it finished once, with the write that marks its links
 * synced: a job delivered twice is one run, and a fact that cannot be owed
 * leaves the links as they were and fails the job, so it is retried.
 *
 * Real: the worker's end of run and the owe, on PGlite. Stubbed: the upsert of
 * each contact (its own suites) and the delivery.
 *
 * NEGATIVE CONTROL: owe on `db` after `commitOwedWrite` and "fails the job"
 * fails; drop `dedupeKey` and "delivered twice" fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  refuseOwe: false,
  entity: "",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db,
    getDb: async () => db,
    resolveImportEntityPlacement: async () => ({ workspaceId: null }),
    EntityUpsertService: class {
      upsert = async (c: { title: string }) => {
        if (c.title === "Broken") throw new Error("no");
        return { entity: { id: h.entity }, action: "created", changed: true };
      };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      if (h.refuseOwe) throw new Error("outbox refused");
      return actual.oweEvent(...args);
    },
    dispatchOwed: async () => 0,
  };
});

import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleLinkedInBulkImport } from "./linkedin-bulk-import.js";

const JOB = randomUUID();
const SPACE = randomUUID();
const OLD = "2020-01-01T00:00:00Z";
h.entity = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const owed = () =>
  q<{ type: string; payload: Record<string, unknown> }>(
    `select type, payload from event_outbox`
  );
const syncedLinks = async () =>
  (
    await q<{ external_id: string }>(
      `select external_id from entity_external_links where last_synced_at > $1 order by external_id`,
      ["2021-01-01"]
    )
  ).map((r) => r.external_id);

const deliver = (...names: string[]) =>
  handleLinkedInBulkImport({
    id: JOB,
    name: "linkedin-bulk-import",
    data: {
      workspaceId: SPACE,
      userId: "person",
      contacts: names.map((name) => ({ externalId: name, name })),
    },
  } as never);

beforeAll(async () => {
  for (const table of [schema.eventOutbox, schema.entityExternalLinks]) {
    await h.client!.exec(pgliteTableDdl(table as unknown as PgTable));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
}, 120_000);

beforeEach(async () => {
  h.refuseOwe = false;
  await h.client!.exec(
    `delete from event_outbox; delete from entity_external_links;`
  );
  await q(
    `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id, last_synced_at) values
       ($1, $4, 'linkedin', 'ada', 'direct-import', $5),
       ($2, $4, 'linkedin', 'ada-connected', 'a-connection', $5),
       ($3, $4, 'google', 'ada-google', 'direct-import', $5)`,
    [randomUUID(), randomUUID(), randomUUID(), h.entity, OLD]
  );
});

describe("a LinkedIn import's end", () => {
  it("one fact with the import's own links marked synced, however often it is delivered", async () => {
    await deliver("Ada", "Broken");
    await deliver("Ada", "Broken");
    const facts = await owed();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      type: "connector_sync.complete.completed",
      payload: {
        subjectId: JOB,
        delivery: "full",
        data: { provider: "linkedin", entitiesCreated: 1, failed: 1 },
      },
    });
    expect(await syncedLinks()).toEqual(["ada"]);
  });

  it("a fact that cannot be owed fails the job and marks nothing", async () => {
    h.refuseOwe = true;
    await expect(deliver("Ada")).rejects.toThrow("outbox refused");
    expect(await owed()).toEqual([]);
    expect(await syncedLinks()).toEqual([]);
  });

  it("an import where every contact failed still says so", async () => {
    await deliver("Broken");
    expect((await owed())[0]!.payload).toMatchObject({
      data: { syncStatus: "error" },
    });
  });
});
