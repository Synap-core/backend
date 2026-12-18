/**
 * Mail as records (plan 8b0929c2 W3b): a synced thread's OWN record lands
 * through the ONE channel + message writer (`recordInboundMessage`), on PGlite
 * with every @synap/database table, the baseline's unique indexes and the
 * event outbox (0502), with the REAL message fact door:
 *
 *   - the thread is ONE external channel (provider tag + thread id), each
 *     message one row, direction kept;
 *   - each new message owes ONE fact, stamped with where it came from
 *     (`data.sync`), and its id comes back: the chain's head;
 *   - a message whose body was not read is not written;
 *   - a re-read lands nothing and owes nothing more;
 *   - a conversation with one person is bound to them, once.
 *
 * Stubbed: the delivery after commit (the rows stay owed, so they can be
 * read), the search-index queue, the channel's origin edge.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  send: vi.fn(async (..._a: unknown[]) => "job-1"),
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
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({ send: (...a: unknown[]) => h.send(...a) }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("@synap/jobs", () => ({
  getBoss: () => ({ send: (...a: unknown[]) => h.send(...a) }),
}));
vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(),
}));

import { registerMessageFactDoor } from "@synap/database";
import { MESSAGE_FACT_DOOR } from "@synap/events";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  bindChannelRecord,
  landChannelRecord,
} from "./land-channel-records.js";
import type { SyncChannelRecord } from "./sync-graph.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(HERE, "../../../../database/migrations");
const M0502 = readFileSync(join(MIGRATIONS, "0502_event_outbox.sql"), "utf8");
const BASELINE = readFileSync(
  join(MIGRATIONS, "0000_baseline_schema.sql"),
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
const ANA = randomUUID();
const SAM = randomUUID();
const CTX = { owner: OWNER, workspaceId: null, toolId: randomUUID() };

function thread(
  id: string,
  over: Partial<SyncChannelRecord> = {}
): SyncChannelRecord {
  return {
    source: "gmail",
    externalId: id,
    title: "Proposal",
    counterparts: [{ email: "ana@acme-corp.io", name: "Ana Lima" }],
    messages: [
      {
        externalId: `${id}-1`,
        text: "Here is the proposal.",
        sentAt: "2026-12-10T09:00:00.000Z",
        direction: "inbound",
        sender: { email: "ana@acme-corp.io", name: "Ana Lima" },
      },
      {
        externalId: `${id}-2`,
        text: "Thanks, reading it.",
        sentAt: "2026-12-10T10:00:00.000Z",
        direction: "outbound",
        sender: { email: "owner@perso.me" },
      },
    ],
    ...over,
  };
}

const stamp = (messageId: string) => ({
  connectionId: "conn-1",
  kind: "email.thread",
  runId: "run-1",
  externalId: messageId,
  externalProvider: "gmail",
});

const channelOf = (externalId: string) =>
  q<{
    id: string;
    channel_type: string;
    external_source: string;
    context_object_id: string | null;
  }>(
    `select id, channel_type, external_source, context_object_id from channels where external_id = $1`,
    [externalId]
  );

const messagesOf = (channelId: string) =>
  q<{ external_message_id: string; direction: string; content: string }>(
    `select external_message_id, direction, content from messages where channel_id = $1 order by timestamp`,
    [channelId]
  );

const factsOf = (channelId: string) =>
  q<{ id: string; type: string; payload: { data: Record<string, unknown> } }>(
    `select id, type, payload from event_outbox where subject_key = $1 order by seq`,
    [`channel:${channelId}`]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const name of [
    "messages_hash_unique",
    "messages_channel_ext_msg_uniq",
    "channels_external_source_id_unique",
  ]) {
    await h.client!.exec(baselineIndex(name));
  }
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The real door owes; the delivery is left out, so the rows stay owed.
  registerMessageFactDoor({
    owe: MESSAGE_FACT_DOOR.owe,
    dispatch: async () => undefined,
  });
}, 120_000);

afterAll(() => {
  registerMessageFactDoor(MESSAGE_FACT_DOOR);
});

beforeEach(async () => {
  for (const t of ["messages", "channels", "entities", "event_outbox"]) {
    await h.client!.exec(`delete from "${t}"`);
  }
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1,$2,null,'person','Ana Lima','{"email":"ana@acme-corp.io"}'::jsonb),
            ($3,$2,null,'person','Sam','{"email":"sam@gmail.com"}'::jsonb)`,
    [ANA, OWNER, SAM]
  );
});

describe("a synced thread lands as ONE channel with its messages", () => {
  it("writes the channel and each message, each owing ONE fact stamped with its source; the fact ids come back", async () => {
    const landed = await landChannelRecord(thread("t1"), CTX, stamp);

    const [channel] = await channelOf("t1");
    expect(channel).toMatchObject({
      channel_type: "external",
      external_source: "gmail",
    });
    expect(landed).toMatchObject({
      channelId: channel!.id,
      bound: false,
      recorded: 2,
    });
    expect(await messagesOf(channel!.id)).toEqual([
      {
        external_message_id: "t1-1",
        direction: "inbound",
        content: "Here is the proposal.",
      },
      {
        external_message_id: "t1-2",
        direction: "outbound",
        content: "Thanks, reading it.",
      },
    ]);

    const facts = await factsOf(channel!.id);
    expect(facts.map((f) => f.type)).toEqual([
      "message.received",
      "message.sent",
    ]);
    expect(facts[0]!.payload.data.sync).toEqual(stamp("t1-1"));
    // The fact id is the chain's head for what is extracted from the message.
    expect(landed.factIds).toEqual(
      new Map([
        ["t1-1", facts[0]!.id],
        ["t1-2", facts[1]!.id],
      ])
    );
  });

  it("a message whose body was not read is not written", async () => {
    const rec = thread("t2");
    rec.messages[1]!.text = null;
    const landed = await landChannelRecord(rec, CTX, stamp);
    expect(landed.recorded).toBe(1);
    expect(
      (await messagesOf(landed.channelId!)).map((m) => m.external_message_id)
    ).toEqual(["t2-1"]);
  });

  it("a re-read lands nothing and owes nothing more; a new message in the thread lands alone", async () => {
    const first = await landChannelRecord(thread("t3"), CTX, stamp);
    const again = await landChannelRecord(thread("t3"), CTX, stamp);
    expect(again).toMatchObject({ channelId: first.channelId, recorded: 0 });
    expect(again.factIds.size).toBe(0);
    expect(await factsOf(first.channelId!)).toHaveLength(2);

    const grown = thread("t3");
    grown.messages.push({
      externalId: "t3-3",
      text: "Signed.",
      sentAt: "2026-12-11T09:00:00.000Z",
      direction: "inbound",
      sender: { email: "ana@acme-corp.io" },
    });
    const third = await landChannelRecord(grown, CTX, stamp);
    expect([...third.factIds.keys()]).toEqual(["t3-3"]);
    expect(await messagesOf(first.channelId!)).toHaveLength(3);
  });

  it("a conversation with one person is bound to them, and a bound channel is never moved", async () => {
    const landed = await landChannelRecord(thread("t4"), CTX, stamp);
    expect(
      await bindChannelRecord(landed.channelId!, ANA, OWNER, {
        source: "gmail",
      })
    ).toBe(true);
    expect((await channelOf("t4"))[0]!.context_object_id).toBe(ANA);
    expect(
      await bindChannelRecord(landed.channelId!, SAM, OWNER, {
        source: "gmail",
      })
    ).toBe(false);
    const again = await landChannelRecord(thread("t4"), CTX, stamp);
    expect(again.bound).toBe(true);
  });
});
