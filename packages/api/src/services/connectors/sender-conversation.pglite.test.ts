/**
 * An email sender's conversation goes on by its own thread, whatever the
 * contact match says now: the REAL lander (`landInboundMessage`), the REAL
 * recorder, the REAL identity match and the REAL entity read floor, on PGlite
 * with the migration's own unique indexes (read from the baseline).
 *
 * Rows hold:
 *  - a conversation keyed by a matched record goes on under that key, whoever
 *    may read the record now;
 *  - a conversation keyed by the address goes on under it once the address
 *    matches a record, and is bound to that record.
 *
 * Stubbed: the owed message facts, the queue, the channel origin edge.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, async () => undefined),
    getBoss: () => ({ send: async () => "job-1" }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("@synap/jobs", () => ({
  getBoss: () => ({ send: async () => "job-1" }),
}));
vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(),
}));

import { registerIdentitySignals, db as pgDb } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
// The API's entity read floor, as a running pod registers it.
import "../../utils/object-room-floors.js";
import { landInboundMessage } from "./land-inbound-message.js";

const BASELINE = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0000_baseline_schema.sql"
  ),
  "utf8"
);
function baselineIndex(name: string): string {
  const m = new RegExp(
    `CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`
  ).exec(BASELINE);
  if (!m) throw new Error(`baseline has no index ${name}`);
  return m[0];
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const OWNER = randomUUID();
const COLLEAGUE = randomUUID();

const land = (userId: string, email: string, messageId: string) =>
  landInboundMessage({
    provider: "proton",
    text: `message ${messageId}`,
    messageId,
    participantEmail: email,
    participant: email,
    userId,
    workspaceId: null,
  });

const conversationsOf = async (userId: string) =>
  q<{ id: string; external_id: string }>(
    `select id, external_id from channels where user_id = $1 and external_source = 'proton'`,
    [userId]
  );

async function person(id: string, owner: string, email: string) {
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, version)
     values ($1,$2,null,'person','Nina Roy',$3::jsonb,'{}'::jsonb,1)`,
    [id, owner, JSON.stringify({ email })]
  );
  await registerIdentitySignals(pgDb as never, id, [
    { type: "email", value: email },
  ]);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const name of [
    "messages_hash_unique",
    "messages_channel_ext_msg_uniq",
    "channels_external_source_id_unique",
    "channels_external_pending_uniq",
    "entity_identity_signals_type_value_entity_idx",
  ]) {
    await h.client!.exec(baselineIndex(name));
  }
  for (const id of [OWNER, COLLEAGUE]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
}, 120_000);

describe("an email sender's conversation goes on by its own thread", () => {
  it("matched, then the record is no longer the account's to read: the same conversation", async () => {
    const NINA = randomUUID();
    await person(NINA, OWNER, "nina@example.test");

    const first = await land(OWNER, "nina@example.test", "m-1");
    expect(await conversationsOf(OWNER)).toEqual([
      { id: first.channelId, external_id: NINA },
    ]);

    // The record now belongs to a colleague and is private to them.
    await q(`update entities set user_id = $2 where id = $1`, [
      NINA,
      COLLEAGUE,
    ]);
    const second = await land(OWNER, "nina@example.test", "m-2");
    expect(second.channelId).toBe(first.channelId);
    expect(await conversationsOf(OWNER)).toHaveLength(1);
    const messages = await q<{ n: number }>(
      `select count(*)::int as n from messages where channel_id = $1`,
      [first.channelId]
    );
    expect(messages[0]!.n).toBe(2);
  });

  it("unknown, then matched: the same conversation, now bound to the record", async () => {
    const first = await land(OWNER, "omar@example.test", "o-1");
    const OMAR = randomUUID();
    await person(OMAR, OWNER, "omar@example.test");
    const second = await land(OWNER, "omar@example.test", "o-2");
    expect(second.channelId).toBe(first.channelId);
    const [row] = await q<{ context_object_id: string | null }>(
      `select context_object_id from channels where id = $1`,
      [first.channelId]
    );
    expect(row!.context_object_id).toBe(OMAR);
  });

  it("a sender someone else keeps to themselves: the account's own conversation, bound to no record", async () => {
    const ZOE = randomUUID();
    await person(ZOE, COLLEAGUE, "zoe@example.test");
    const first = await land(OWNER, "zoe@example.test", "z-1");
    const [row] = await q<{
      external_id: string;
      context_object_id: string | null;
    }>(`select external_id, context_object_id from channels where id = $1`, [
      first.channelId,
    ]);
    expect(row).toEqual({
      external_id: "zoe@example.test",
      context_object_id: null,
    });
  });
});
