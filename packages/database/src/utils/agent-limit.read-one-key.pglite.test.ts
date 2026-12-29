/**
 * The agent write path reads the fold stamp on every write
 * (`readAgentLimitFold`): it must pull that one key out of `pod_settings`,
 * never the whole settings document, and answer exactly what it answered
 * before. Real PGlite, every table derived from the Drizzle schema; the SQL
 * each read sends is captured by the Drizzle logger.
 *
 *  - the read's SQL names the stamp key and never selects the bare
 *    `settings` column (rules out reading the whole document);
 *  - a pod with a large unrelated setting and a stamp returns the stamp, and a
 *    pod without one returns null (the result is unchanged).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { pgliteAllTablesDdl } from "../../../api/src/__tests__/pglite-ddl.js";
import { readAgentLimitFold } from "./agent-limit.js";

let pg: PGlite;
let db: any;
const queries: string[] = [];

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(pgliteAllTablesDdl());
  db = drizzle(pg, {
    logger: {
      logQuery: (q: string, params: unknown[]) =>
        queries.push(`${q} ${JSON.stringify(params)}`),
    },
  });
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("readAgentLimitFold reads one key of pod_settings", () => {
  it("a pod never folded reads null", async () => {
    await pg.query(
      `INSERT INTO pod_settings (settings) VALUES ('{"big":"unrelated"}')`
    );
    expect(await readAgentLimitFold(db)).toBeNull();
  });

  it("returns the stamp, and sends SQL that names the key, not the whole document", async () => {
    const stamp = {
      foldedAt: "2026-12-19T00:00:00.000Z",
      folded: 2,
      heldByCapabilities: ["a"],
      judged: ["b"],
    };
    await pg.query(`UPDATE pod_settings SET settings = settings || $1::jsonb`, [
      JSON.stringify({ agentLimitFold: stamp }),
    ]);
    queries.length = 0;
    expect(await readAgentLimitFold(db)).toEqual(stamp);
    const read = queries.find((q) => /from "pod_settings"/i.test(q));
    expect(read).toBeDefined();
    expect(read).toContain("agentLimitFold");
    expect(read).not.toMatch(
      /select ("pod_settings"\.)?"settings"( as "settings")? from/i
    );
  });
});
