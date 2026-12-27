/**
 * Durable events, wave W-b: a channel message's `message.sent` /
 * `message.received` fact is OWED in the message insert's own transaction
 * (event outbox 0502, `delivery: "log"`), through the REAL shared writer
 * (`insertChannelMessage`, @synap/database) and the REAL door it is injected
 * with (`MESSAGE_FACT_DOOR`, @synap/events), on PGlite with every
 * @synap/database table:
 *
 *   - a new message writes the row AND exactly one owed fact, delivery "log",
 *     typed by its direction, its subject the channel;
 *   - an owe that fails rolls the message insert back (no row, no fact);
 *   - a replayed deterministic id (the onConflict no-op) owes nothing more;
 *   - on a Discord-bound channel the egress row commits with the message: when
 *     it cannot be written neither exists, and the replay writes both, once.
 *
 * Stubbed: the delivery after commit (the row stays owed, so it can be
 * read), by registering a door that wraps the real one.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
    /** The next owe fails (throws) inside the insert's transaction. */
    failOwe: false,
  };
  return state;
});

// `insertChannelMessage` reaches the database through its own module
// (`client-pg`), not the package entry: both are the PGlite instance.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { insertChannelMessage, registerMessageFactDoor } from "@synap/database";
import { MessageDirection } from "@synap/database/schema";
import { MESSAGE_FACT_DOOR } from "@synap/events";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** Owed rows of a channel, oldest first. */
const owed = (channelId: string) =>
  q<{
    type: string;
    user_id: string;
    payload: {
      subjectType: string;
      subjectId: string;
      action: string;
      delivery: string;
      data: Record<string, unknown>;
    };
  }>(
    `select type, user_id, payload from event_outbox where subject_key = $1 order by seq`,
    [`channel:${channelId}`]
  );

const messageRows = (channelId: string) =>
  q<{ id: string }>(`select id from messages where channel_id = $1`, [
    channelId,
  ]);

async function channel(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'personal', 'Notes', now(), now())`,
    [id, USER]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  // The real door owes; the delivery is left out, so the row stays owed.
  registerMessageFactDoor({
    owe: async (tx, fact) => {
      if (h.failOwe) throw new Error(`owe failed (test): ${fact.type}`);
      return MESSAGE_FACT_DOOR.owe(tx, fact);
    },
    dispatch: async () => undefined,
  });
}, 120_000);

afterAll(() => {
  registerMessageFactDoor(MESSAGE_FACT_DOOR);
});

beforeEach(() => {
  h.failOwe = false;
});

describe("a channel message owes its fact with the insert (W-b)", () => {
  it("writes the message and ONE owed message.sent, delivery log, together", async () => {
    const ch = await channel();
    const result = await insertChannelMessage({
      channelId: ch,
      content: "hello",
      userId: USER,
      alreadyDelivered: true,
    });
    expect(result.inserted).toBe(true);
    expect((await messageRows(ch)).map((m) => m.id)).toEqual([
      result.messageId,
    ]);
    const facts = await owed(ch);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.type).toBe("message.sent");
    expect(facts[0]!.user_id).toBe(USER);
    expect(facts[0]!.payload).toMatchObject({
      subjectType: "channel",
      subjectId: ch,
      action: "sent",
      delivery: "log",
      data: { channelId: ch, messageId: result.messageId },
    });
  });

  it("an inbound message owes ONE message.received", async () => {
    const ch = await channel();
    const result = await insertChannelMessage({
      channelId: ch,
      content: "a reply came in",
      userId: USER,
      direction: MessageDirection.INBOUND,
      alreadyDelivered: true,
    });
    const facts = await owed(ch);
    expect(facts.map((f) => [f.type, f.payload.delivery])).toEqual([
      ["message.received", "log"],
    ]);
    expect(facts[0]!.payload.data).toMatchObject({
      messageId: result.messageId,
      direction: "inbound",
    });
  });

  it("a message whose owe fails is rolled back: no row, no fact", async () => {
    const ch = await channel();
    h.failOwe = true;
    await expect(
      insertChannelMessage({
        channelId: ch,
        content: "lost together",
        userId: USER,
        alreadyDelivered: true,
      })
    ).rejects.toThrow(/owe failed/);
    expect(await messageRows(ch)).toEqual([]);
    expect(await owed(ch)).toEqual([]);
  });

  it("a replayed deterministic id lands nothing and owes nothing more", async () => {
    const ch = await channel();
    const id = randomUUID();
    const first = await insertChannelMessage({
      channelId: ch,
      content: "once",
      userId: USER,
      id,
      alreadyDelivered: true,
    });
    const replay = await insertChannelMessage({
      channelId: ch,
      content: "once",
      userId: USER,
      id,
      alreadyDelivered: true,
    });
    expect(first.inserted).toBe(true);
    expect(replay.inserted).toBe(false);
    expect(await messageRows(ch)).toHaveLength(1);
    expect(await owed(ch)).toHaveLength(1);
  });

  it("a bound channel's outside copy commits with the message, once", async () => {
    const ch = await channel();
    await q(
      `update channels set channel_type = 'external', external_source = 'discord',
         external_id = $2, branch_purpose = 'team' where id = $1`,
      [ch, `discord-${ch}`]
    );
    const egress = () =>
      q(`select id from channel_egress where external_id = $1`, [
        `discord-${ch}`,
      ]);
    const post = {
      channelId: ch,
      content: "mail",
      userId: USER,
      id: randomUUID(),
    };

    await q(`alter table channel_egress rename to channel_egress_down`);
    await expect(insertChannelMessage(post)).rejects.toThrow();
    await q(`alter table channel_egress_down rename to channel_egress`);
    expect(await messageRows(ch)).toEqual([]);
    expect(await owed(ch)).toEqual([]);

    expect((await insertChannelMessage(post)).mirrored).toBe(true);
    expect((await insertChannelMessage(post)).inserted).toBe(false);
    expect(await messageRows(ch)).toHaveLength(1);
    expect(await egress()).toHaveLength(1);
  });
});
