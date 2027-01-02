/**
 * Two changes to the pod's app policy at the same moment, on the real
 * database: both hold. Each change has its own connection, and the settings row
 * is held until both wait for it, so they overlap on every run.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { sql } from "@synap/database";
import {
  readPodAppPolicy,
  trustPodApp,
  untrustPodApp,
} from "./pod-app-policy.js";

const ADMIN = randomUUID();
const ENDED = `https://ended-${ADMIN}.example.com/client.json`;
const GIVEN = `https://given-${ADMIN}.example.com/client.json`;
const trust = (clientId: string) =>
  trustPodApp({ trust: { clientId, documentSha256: "doc", trustedBy: ADMIN } });
const end = (clientId: string) => untrustPodApp({ clientId, changedBy: ADMIN });

/** The row every reader of the settings takes: the earliest. */
let rowId: string;
let madeHere = false;
let before: unknown;

beforeAll(async () => {
  const first = () => sql<{ id: string; apps: unknown }[]>`
    SELECT id, settings->'podApps' AS apps FROM pod_settings ORDER BY created_at LIMIT 1`;
  let [row] = await first();
  if (!row) {
    await sql`INSERT INTO pod_settings (settings) VALUES ('{}'::jsonb)`;
    madeHere = true;
    [row] = await first();
  }
  rowId = row!.id;
  before = row!.apps;
});
afterAll(async () => {
  if (madeHere) await sql`DELETE FROM pod_settings WHERE id = ${rowId}`;
  else if (before)
    await sql`UPDATE pod_settings SET settings = jsonb_set(settings, '{podApps}', ${sql.json(before as never)}) WHERE id = ${rowId}`;
  else
    await sql`UPDATE pod_settings SET settings = settings - 'podApps' WHERE id = ${rowId}`;
});
beforeEach(async () => {
  await end(GIVEN);
  await trust(ENDED);
});

/** How many connections wait for the one `holder` is. */
const waitingFor = async (holder: number) => {
  const [row] = await sql<{ n: number }[]>`
    WITH RECURSIVE waiting AS (
      SELECT pid FROM pg_stat_activity WHERE ${holder} = ANY (pg_blocking_pids(pid))
      UNION
      SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY (pg_blocking_pids(a.pid))
    ) SELECT count(*)::int AS n FROM waiting`;
  return row!.n;
};

interface Order {
  order: string;
  first: () => Promise<unknown>;
  second: () => Promise<unknown>;
}
const ORDERS: Order[] = [
  {
    order: "the trust ended first",
    first: () => end(ENDED),
    second: () => trust(GIVEN),
  },
  {
    order: "the trust given first",
    first: () => trust(GIVEN),
    second: () => end(ENDED),
  },
];

it.each(ORDERS)(
  "a trust ended and another given: both hold ($order)",
  async ({ first, second }) => {
    let changes!: Promise<unknown[]>;
    await sql.begin(async (held) => {
      // The client's type drops the call signature inside a transaction.
      const tx = held as unknown as typeof sql;
      const [me] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT 1 FROM pod_settings WHERE id = ${rowId} FOR UPDATE`;
      const waits = (n: number) =>
        expect.poll(() => waitingFor(me!.pid), { timeout: 10_000 }).toBe(n);
      const one = first();
      await waits(1);
      changes = Promise.all([one, second()]);
      await waits(2);
    });
    await changes;

    const ids = (await readPodAppPolicy()).trusted.map((t) => t.clientId);
    expect(ids).toContain(GIVEN);
    expect(ids).not.toContain(ENDED);
  },
  30_000
);
