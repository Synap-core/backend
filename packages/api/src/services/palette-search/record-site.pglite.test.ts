/**
 * `readRecordSite` on a real database: the reader's own link, never another
 * member's; else the record's own address. Prints what one read costs.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { readRecordSite } from "./record-site.js";

const ME = randomUUID();
const OTHER = randomUUID();
const MINE = randomUUID();
const THEIRS = randomUUID();
const LINKED = randomUUID();
const PLAIN = randomUUID();

async function record(id: string, properties: Record<string, unknown>) {
  await h.client!.query(
    `insert into entities (id, user_id, type, title, properties) values ($1, $2, 'note', 'x', $3)`,
    [id, ME, JSON.stringify(properties)]
  );
}
async function link(entityId: string, connection: string, url: string) {
  await h.client!.query(
    `insert into entity_external_links (entity_id, provider, external_id, nango_connection_id, url, status) values ($1, 'spotify', $2, $3, $4, 'active')`,
    [entityId, randomUUID(), connection, url]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, userId] of [
    [MINE, ME],
    [THEIRS, OTHER],
  ]) {
    await h.client!.query(`insert into secrets (id, user_id) values ($1, $2)`, [
      id,
      userId,
    ]);
  }
  await record(LINKED, { url: "mysite.com" });
  await link(LINKED, THEIRS, "https://open.spotify.com/track/theirs");
  await link(LINKED, MINE, "https://open.spotify.com/track/mine");
  await record(PLAIN, { website: "mysite.com" });
  await link(PLAIN, THEIRS, "https://open.spotify.com/track/theirs");
}, 120_000);

describe("readRecordSite", () => {
  it("gives the reader's own link, with its service", async () => {
    expect(await readRecordSite(ME, LINKED)).toEqual({
      url: "https://open.spotify.com/track/mine",
      provider: "spotify",
    });
  });

  it("never another member's: the record's own address instead", async () => {
    expect(await readRecordSite(ME, PLAIN)).toEqual({
      url: "https://mysite.com/",
    });
  });

  it("costs this much on the test database", async () => {
    const runs = 50;
    const from = performance.now();
    for (let i = 0; i < runs; i++) await readRecordSite(ME, LINKED);
    const each = (performance.now() - from) / runs;
    process.stdout.write(`record-site read: ${each.toFixed(2)} ms each\n`);
    expect(each).toBeLessThan(50);
  });
});
