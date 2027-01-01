/**
 * Two rotations of one key at the same moment, on the real database: one new
 * key, and the other rotation is told the key has ended. Each rotation has its
 * own connection, and the key's row is held until both wait for it, so they
 * overlap on every run.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { generateTestUserId } from "../../__tests__/test-utils.js";
import { db, sql } from "../../client-pg.js";
import { ApiKeyRepository, KeyEndedError } from "../api-key-repository.js";
import { EventRepository } from "../event-repository.js";

const owner = generateTestUserId("rotate");
const keyId = randomUUID();

beforeAll(async () => {
  await sql`INSERT INTO users (id, email, user_type) VALUES (${owner}, ${`${owner}@example.test`}, 'human')`;
  await sql`INSERT INTO api_keys (id, user_id, key_name, key_prefix, key_hash)
    VALUES (${keyId}, ${owner}, 'Laptop', 'synap_user_', ${`hash-${keyId}`})`;
});
afterAll(async () => {
  await sql`DELETE FROM api_keys WHERE user_id = ${owner}`;
  await sql`DELETE FROM users WHERE id = ${owner}`;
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

it("one new key, and the other rotation finds the key ended", async () => {
  const repo = new ApiKeyRepository(db, new EventRepository(sql));
  const rotate = (n: number) =>
    repo.rotate(
      keyId,
      `synap_user_${randomUUID()}`,
      owner,
      `hash-${keyId}-${n}`
    );

  let rotations!: Promise<PromiseSettledResult<unknown>[]>;
  await sql.begin(async (tx) => {
    const [me] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await tx`SELECT 1 FROM api_keys WHERE id = ${keyId} FOR NO KEY UPDATE`;
    rotations = Promise.allSettled([rotate(1), rotate(2)]);
    await expect.poll(() => waitingFor(me!.pid), { timeout: 10_000 }).toBe(2);
  });

  const ended = (await rotations).filter((r) => r.status === "rejected");
  expect(ended.map((r) => r.reason)).toEqual([expect.any(KeyEndedError)]);
  const keys = await sql<{ id: string; is_active: boolean }[]>`
    SELECT id, is_active FROM api_keys WHERE user_id = ${owner}`;
  expect(keys).toHaveLength(2);
  expect(keys.filter((k) => k.is_active).map((k) => k.id)).not.toContain(keyId);
  expect(keys.filter((k) => k.is_active)).toHaveLength(1);
}, 30_000);
