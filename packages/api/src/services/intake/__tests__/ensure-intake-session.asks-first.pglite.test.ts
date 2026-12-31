/**
 * A run opened through the intake door (a rerun, a capture, an import, a
 * structure-again) asks first when the session it comes from asks first.
 * A rerun's child is opened here with the rerun's session as its parent and no
 * `X-Session-Id` on the call: without the rule stamped at birth, every write
 * named into the child applied.
 *
 * Real: `ensureIntakeSession` on PGlite, `bornAsksFirst`, the row's metadata.
 * Stubbed: `openRunSession` (it queries through its own connection, which a
 * test cannot redirect): the stub inserts the row with the metadata the real
 * door writes (`{ source, ...extraMetadata }`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    openRunSession: async (input: {
      userId: string;
      goal: string;
      source: string;
      extraMetadata?: Record<string, unknown>;
    }) => {
      const metadata = { source: input.source, ...(input.extraMetadata ?? {}) };
      const { rows } = await client.query<{ id: string }>(
        `insert into focus_sessions (user_id, goal, status, origin, metadata)
         values ($1, $2, 'active', 'agent', $3::jsonb) returning id`,
        [input.userId, input.goal, JSON.stringify(metadata)]
      );
      return { sessionId: rows[0]!.id, reused: false };
    },
  };
});
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { ensureIntakeSession } from "../ensure-intake-session.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const FORCED = "33333333-3333-4333-8333-333333333333";
const OPEN = "44444444-4444-4444-8444-444444444444";

const forceOf = async (id: string) =>
  (
    await h.client!.query<{ force: string | null }>(
      `select metadata->'governance'->>'forceProposeWrites' as force from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.force === "true";

const rerun = async (parentSessionId: string, correlationKey?: string) => {
  const r = await ensureIntakeSession({
    userId: USER,
    agentUserId: AGENT,
    door: "capture",
    goal: `Rerun ${randomUUID()}`,
    parentSessionId,
    ...(correlationKey ? { correlationKey } : {}),
  });
  if (r.status !== "minted") throw new Error(JSON.stringify(r));
  return r;
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Person', 'human'),
      ($2, 'g@x.test', 'Agent', 'agent')`,
    [USER, AGENT]
  );
  await h.client!.query(
    `insert into focus_sessions (id, user_id, title, goal, status, metadata) values
      ($1, $3, 'Visit report run', 'Write the visit report', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
      ($2, $3, 'Open run', 'Tidy the notes', 'active', '{}'::jsonb)`,
    [FORCED, OPEN, USER]
  );
}, 120_000);

describe("a run opened at the intake door keeps the rule of its parent", () => {
  it("a rerun of a session that asks first asks first", async () => {
    const r = await rerun(FORCED);
    expect(r.reused).toBe(false);
    expect(await forceOf(r.sessionId)).toBe(true);
  });

  it("control: a rerun of an open session does not", async () => {
    expect(await forceOf((await rerun(OPEN)).sessionId)).toBe(false);
  });

  it("a room reused for the rerun takes the rule too (tighten only)", async () => {
    const key = `rerun:${randomUUID()}`;
    const first = await rerun(OPEN, key);
    expect(await forceOf(first.sessionId)).toBe(false);
    const again = await rerun(FORCED, key);
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.reused).toBe(true);
    expect(await forceOf(first.sessionId)).toBe(true);
  });

  it("a room that asks first is never loosened by a reuse under an open parent", async () => {
    const key = `rerun:${randomUUID()}`;
    const first = await rerun(FORCED, key);
    const again = await rerun(OPEN, key);
    expect(again.sessionId).toBe(first.sessionId);
    expect(await forceOf(first.sessionId)).toBe(true);
  });
});
