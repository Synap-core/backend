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

import {
  EXTERNAL_CHANNEL_HELD_MESSAGE,
  registerIdentitySignals,
  db as pgDb,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
// The API's entity read floor, as a running pod registers it.
import "../../utils/object-room-floors.js";
import { replyAddressOf } from "../../connectors/ProtonConnector.js";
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
const MEMBER = randomUUID();
/** OWNER and COLLEAGUE keep the pod's mailbox: both are pod admins. */
const POD = randomUUID();
/** A space everyone here is in. */
const SHARED = randomUUID();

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
  for (const id of [OWNER, COLLEAGUE, MEMBER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  for (const [id, slug] of [
    [POD, "pod-admin"],
    [SHARED, null],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'S', $2, $3, '{}'::jsonb)`,
      [id, OWNER, slug]
    );
  for (const [space, user, role] of [
    [POD, OWNER, "owner"],
    [POD, COLLEAGUE, "admin"],
    [SHARED, OWNER, "owner"],
    [SHARED, MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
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
});

describe("in the pod's mailbox, mail landed with a member's key", () => {
  const landed = async (
    userId: string,
    email: string,
    more: { externalId?: string; messageId?: string } = {}
  ) => {
    const { channelId, recorded } = await landInboundMessage({
      provider: "proton",
      text: "Hi",
      messageId: randomUUID(),
      participantEmail: email,
      participantExternalId: email,
      userId,
      workspaceId: null,
      ...more,
    });
    expect(recorded).toBe(true);
    const [row] = await q<{
      user_id: string;
      external_id: string;
      external_channel_id: string;
      address: string | null;
      context_object_id: string | null;
    }>(
      `select user_id, external_id, external_channel_id, context_object_id, metadata ->> 'participantExternalId' as address from channels where id = $1`,
      [channelId]
    );
    return { channelId, ...row! };
  };
  /** A record both of them read. */
  const sharedRecord = async (email: string) => {
    const id = randomUUID();
    await person(id, OWNER, email);
    await q(`update entities set workspace_id = $2 where id = $1`, [
      id,
      SHARED,
    ]);
    return id;
  };

  it.each([
    ["a sender nobody knows", async (_email: string) => null, {}],
    ["a sender who matches a record", sharedRecord, {}],
    [
      "a key the caller names",
      async (_email: string) => null,
      { externalId: "named-key" },
    ],
    [
      "an address the caller names",
      async (_email: string) => null,
      { externalId: "named@example.test" },
    ],
  ])(
    "%s: it keeps no address, and the pod admin's mail lands after it",
    async (_what, known, more) => {
      const email = `${randomUUID()}@example.test`;
      const record = await known(email);

      // The same message, read by both.
      const same = { ...more, messageId: randomUUID() };
      const theirs = await landed(MEMBER, email, same);
      expect(theirs.address).toBeNull();
      expect(
        `${theirs.external_id} ${theirs.external_channel_id}`
      ).not.toContain("@");
      expect(theirs.context_object_id).toBe(record);
      // Their next mail goes on in the same conversation.
      expect((await landed(MEMBER, email, more)).channelId).toBe(
        theirs.channelId
      );

      const mine = await landed(OWNER, email, same);
      expect(mine).toMatchObject({
        user_id: OWNER,
        external_id: same.externalId ?? record ?? email,
        address: email,
        context_object_id: record,
      });
    }
  );

  it("a sender who becomes known goes on in the same conversation", async () => {
    const email = `${randomUUID()}@example.test`;
    const first = await landed(MEMBER, email);
    const record = await sharedRecord(email);
    expect(await landed(MEMBER, email)).toMatchObject({
      channelId: first.channelId,
      context_object_id: record,
      address: null,
    });
  });

  it("a conversation opened before its first mail gives no address", async () => {
    const email = `${randomUUID()}@example.test`;
    const record = await sharedRecord(email);
    const pending = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, status, external_source, context_object_type, context_object_id, metadata)
       values ($1, $2, 'external', 'active', 'proton', 'entity', $3, $4::jsonb)`,
      [
        pending,
        MEMBER,
        record,
        JSON.stringify({ participantExternalId: "elsewhere@example.test" }),
      ]
    );
    expect(await landed(MEMBER, email)).toMatchObject({
      channelId: pending,
      address: null,
    });
  });

  it("a key made to look like a fingerprint of theirs gives no address", async () => {
    const own = (await landed(MEMBER, "first@example.test")).external_id;
    const prefix = own.slice(0, own.lastIndexOf(":") + 1);
    for (const end of ["x@example.test", "a".repeat(63), "G".repeat(64)]) {
      const row = await landed(MEMBER, "first@example.test", {
        externalId: `${prefix}${end}`,
      });
      expect(row.external_id).toMatch(
        /^unaddressed:[0-9a-f]{16}:[0-9a-f]{64}$/
      );
      expect(row.external_id).not.toBe(own);
    }
    expect(
      replyAddressOf({ externalId: `${prefix}x@example.test`, metadata: {} })
    ).toBeNull();
    expect(replyAddressOf({ externalId: "x@example.test", metadata: {} })).toBe(
      "x@example.test"
    );
  });

  it.each([
    ["the sender's address", {}],
    ["a key the caller names", { externalId: "older-key" }],
  ])(
    "%s held by somebody else's older row: the pod admin's mail lands, and can be answered",
    async (_what, more: { externalId?: string }) => {
      const email = `${randomUUID()}@example.test`;
      const key = more.externalId ?? email;
      const older = randomUUID();
      await q(
        `insert into channels (id, user_id, channel_type, status, external_source, external_channel_id, external_id, metadata, created_at)
         values ($1, $2, 'external', 'active', 'proton', $3, $3, $4::jsonb, now())`,
        [
          older,
          MEMBER,
          key,
          JSON.stringify({ participantExternalId: "elsewhere@example.test" }),
        ]
      );
      const first = await landed(OWNER, email, more);
      expect(first.channelId).not.toBe(older);
      expect(first).toMatchObject({ user_id: OWNER, address: email });
      const [channel] = await q<{ external_id: string; metadata: unknown }>(
        `select external_id, metadata from channels where id = $1`,
        [first.channelId]
      );
      expect(
        replyAddressOf({
          externalId: channel!.external_id,
          metadata: channel!.metadata,
        })
      ).toBe(email);
      // The next mail goes on there, and the older row is as it was.
      const messageId = randomUUID();
      const next = await landed(OWNER, email, { ...more, messageId });
      expect(next.channelId).toBe(first.channelId);
      expect(
        await q(`select user_id, external_id from channels where id = $1`, [
          older,
        ])
      ).toEqual([{ user_id: MEMBER, external_id: key }]);
      // Delivered a second time, it is known.
      const again = await landInboundMessage({
        provider: "proton",
        text: "Hi",
        messageId,
        participantEmail: email,
        participantExternalId: email,
        userId: OWNER,
        workspaceId: null,
        ...more,
      });
      expect(again.recorded).toBe(false);
    }
  );

  it("an address that was only the key stays on the row", async () => {
    const email = `${randomUUID()}@example.test`;
    await landed(COLLEAGUE, email, { externalId: email });
    const { channelId } = await landInboundMessage({
      provider: "proton",
      text: "Hi",
      messageId: randomUUID(),
      externalId: email,
      userId: OWNER,
      workspaceId: null,
    });
    expect(
      await q(
        `select user_id, metadata ->> 'participantExternalId' as address from channels where id = $1`,
        [channelId]
      )
    ).toEqual([{ user_id: OWNER, address: email }]);
  });

  it("on another service, another account's conversation is refused in one sentence", async () => {
    const key = `held-${randomUUID()}`;
    const land = (userId: string) =>
      landInboundMessage({
        provider: "discord",
        text: "Hi",
        messageId: randomUUID(),
        externalId: key,
        userId,
        workspaceId: null,
      });
    await land(OWNER);
    await expect(land(COLLEAGUE)).rejects.toThrow(
      EXTERNAL_CHANNEL_HELD_MESSAGE
    );
  });
});
