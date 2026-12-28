/**
 * REAL-POSTGRES (PGlite) test for migration 0590: `source_subscriptions.feed_id`
 * is an opaque id, as the schema declares, not a foreign key to `feeds`.
 *
 * The table is built by the real migrations a pod runs (0007, 0008), not from
 * the schema: the schema never had the key, which is why the router tests
 * never saw "Add a source" for a feed fail on every real pod. Pinned: before
 * 0590 a subscription with a fresh feed id is refused (non-vacuity); after it
 * (run twice) it is stored, and a source config's delete still takes its
 * subscriptions. NOT covered: the whole migration chain (CI's `migrate`).
 */

import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../migrations/${f}`), "utf8");
const FILE = "0590_source_subscriptions_feed_id_opaque.sql";
const FOREIGN_KEY = "23503";

let pg: PGlite;
const CONFIG = randomUUID();

const stateOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
};

/** What `followSource` writes when the caller has no feed of its own. */
const follow = () =>
  pg.query(
    `insert into source_subscriptions (user_id, feed_id, source_config_id) values ('u-1', $1, $2)`,
    [randomUUID(), CONFIG]
  );

beforeAll(async () => {
  pg = new PGlite();
  for (const f of ["0007_feeds.sql", "0008_source_configs.sql"])
    await pg.exec(read(f));
  await pg.query(
    `insert into source_configs (id, user_id, name, provider_type, config) values ($1, 'u-1', 'A feed', 'rss-direct', '{}')`,
    [CONFIG]
  );
  // Non-vacuity: what a real pod has had since 0008.
  expect(await stateOf(follow())).toBe(FOREIGN_KEY);
  await pg.exec(read(FILE));
  await pg.exec(read(FILE));
}, 60_000);

describe("migration 0590", () => {
  it("stores a subscription whose feed id names no legacy feed", async () => {
    expect(await stateOf(follow())).toBe("OK");
  });

  it("keeps the key to source_configs: deleting a source takes its subscriptions", async () => {
    await pg.query(`delete from source_configs where id = $1`, [CONFIG]);
    const { rows } = await pg.query<{ n: number }>(
      `select count(*)::int as n from source_subscriptions where source_config_id = $1`,
      [CONFIG]
    );
    expect(rows[0]!.n).toBe(0);
  });
});
