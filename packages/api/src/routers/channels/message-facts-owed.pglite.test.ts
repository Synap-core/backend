/**
 * Durable events, wave W-b: a channel message edit or delete, and a messaging
 * account's status, OWE their fact in the write's own transaction (event
 * outbox 0502), through the REAL doors on PGlite with every
 * @synap/database table:
 *
 *   - each write leaves exactly its facts owed, together with the row;
 *   - an owe that fails rolls the write back (the message is not edited or
 *     deleted, the account keeps its status). Negative control: owe after
 *     the commit, and the write stays without its fact;
 *   - a write that changes nothing owes nothing (a repeat delete, an
 *     unknown account).
 *
 * Stubbed: the delivery after commit (the row stays owed, so it can be read).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pglite = drizzle(client, { schema });
  return { ...actual, db: pglite, getDb: async () => pglite };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});

import { db } from "@synap/database";
import { channelsRouter } from "../channels.js";
import { MessagingAccountService } from "../../services/messaging-account-service.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";
const UPDATED = "channel_message.update.completed";
const DELETED = "channel_message.delete.completed";
const DISCONNECTED = "messaging_account.disconnected.completed";
const CREATED = "messaging_account.created.completed";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = () =>
  channelsRouter.createCaller({
    db,
    authenticated: true,
    userId: USER,
  } as never);

/** Owed rows for a subject, oldest first. */
const owed = (subjectType: string, subjectId: string) =>
  q<{ type: string; payload: { data: Record<string, unknown> } }>(
    `select type, payload from event_outbox where subject_key = $1 order by created_at, seq`,
    [`${subjectType}:${subjectId}`]
  );

async function channel(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'personal', 'Notes', now(), now())`,
    [id, USER]
  );
  return id;
}

async function message(
  channelId: string,
  content: string,
  at: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into messages (id, channel_id, user_id, role, content, hash, previous_hash, timestamp)
     values ($1, $2, $3, 'user', $4, 'h', '', $5)`,
    [id, channelId, USER, content, at]
  );
  return id;
}

const row = async (id: string) =>
  (
    await q<{ content: string; deleted_at: string | null }>(
      `select content, deleted_at from messages where id = $1`,
      [id]
    )
  )[0]!;

async function account(status = "connected"): Promise<string> {
  const externalId = `ext-${randomUUID()}`;
  await q(
    `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status, metadata)
     values ($1, $2, 'linkedin', $3, 'Work', $4, '{}')`,
    [randomUUID(), USER, externalId, status]
  );
  return externalId;
}

const accountRow = async (externalId: string) =>
  (
    await q<{ id: string; status: string }>(
      `select id, status from messaging_accounts where external_id = $1`,
      [externalId]
    )
  )[0];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The account upsert conflicts on its owner key; the helper makes no index.
  await h.client!.exec(
    `create unique index if not exists idx_messaging_accounts_user_provider_external
     on messaging_accounts (user_id, provider, external_id)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
});

describe("a channel message's edit and delete owe their fact with the write (W-b)", () => {
  it("an edit writes the content and ONE owed update fact, together", async () => {
    const ch = await channel();
    const id = await message(ch, "draft", "2026-12-01T10:00:00Z");
    await caller().updateMessage({ messageId: id, content: "final" });
    expect((await row(id)).content).toBe("final");
    const facts = await owed("channel_message", id);
    expect(facts.map((f) => f.type)).toEqual([UPDATED]);
    expect(facts[0]!.payload.data).toEqual({ channelId: ch });
  });

  it("an edit whose owe fails is rolled back: the content is unchanged", async () => {
    const ch = await channel();
    const id = await message(ch, "draft", "2026-12-01T10:00:00Z");
    h.failOwe = UPDATED;
    await expect(
      caller().updateMessage({ messageId: id, content: "final" })
    ).rejects.toThrow(/owe failed/);
    expect((await row(id)).content).toBe("draft");
    expect(await owed("channel_message", id)).toEqual([]);
  });

  it("a delete owes ONE fact; deleting it again owes nothing", async () => {
    const ch = await channel();
    const id = await message(ch, "bye", "2026-12-01T10:00:00Z");
    await caller().deleteMessage({ messageId: id });
    expect((await row(id)).deleted_at).not.toBeNull();
    expect((await owed("channel_message", id)).map((f) => f.type)).toEqual([
      DELETED,
    ]);
    await caller().deleteMessage({ messageId: id });
    expect(await owed("channel_message", id)).toHaveLength(1);
  });

  it("a delete whose owe fails is rolled back: the message stays", async () => {
    const ch = await channel();
    const id = await message(ch, "keep", "2026-12-01T10:00:00Z");
    h.failOwe = DELETED;
    await expect(caller().deleteMessage({ messageId: id })).rejects.toThrow(
      /owe failed/
    );
    expect((await row(id)).deleted_at).toBeNull();
  });

  it("deleting from a message owes one fact per message it deleted, and rolls back as one", async () => {
    const ch = await channel();
    const before = await message(ch, "before", "2026-12-01T09:00:00Z");
    const a = await message(ch, "a", "2026-12-01T10:00:00Z");
    const b = await message(ch, "b", "2026-12-01T11:00:00Z");

    h.failOwe = DELETED;
    await expect(
      caller().deleteMessagesFrom({ channelId: ch, fromMessageId: a })
    ).rejects.toThrow(/owe failed/);
    expect((await row(a)).deleted_at).toBeNull();
    expect((await row(b)).deleted_at).toBeNull();

    h.failOwe = null;
    await caller().deleteMessagesFrom({ channelId: ch, fromMessageId: a });
    expect((await row(a)).deleted_at).not.toBeNull();
    expect((await row(b)).deleted_at).not.toBeNull();
    expect((await row(before)).deleted_at).toBeNull();
    expect((await owed("channel_message", a)).map((f) => f.type)).toEqual([
      DELETED,
    ]);
    expect((await owed("channel_message", b)).map((f) => f.type)).toEqual([
      DELETED,
    ]);
    expect(await owed("channel_message", before)).toEqual([]);
  });
});

describe("a messaging account's status owes its fact with the write (W-b)", () => {
  it("a status flip writes the status and ONE owed fact, together", async () => {
    const ext = await account();
    await expect(
      MessagingAccountService.setStatusForUser({
        userId: USER,
        provider: "linkedin",
        externalId: ext,
        status: "disconnected",
      })
    ).resolves.toBe(true);
    const acc = (await accountRow(ext))!;
    expect(acc.status).toBe("disconnected");
    const facts = await owed("messaging_account", acc.id);
    expect(facts.map((f) => f.type)).toEqual([DISCONNECTED]);
    expect(facts[0]!.payload.data).toMatchObject({
      externalId: ext,
      status: "disconnected",
    });
  });

  it("a status flip whose owe fails is rolled back: the account keeps its status", async () => {
    const ext = await account();
    h.failOwe = DISCONNECTED;
    await expect(
      MessagingAccountService.updateStatus(
        ext,
        "linkedin",
        "disconnected",
        USER
      )
    ).rejects.toThrow(/owe failed/);
    const acc = (await accountRow(ext))!;
    expect(acc.status).toBe("connected");
    expect(await owed("messaging_account", acc.id)).toEqual([]);
  });

  it("an unknown account changes nothing and owes nothing", async () => {
    const before = await q<{ n: number }>(
      `select count(*)::int as n from event_outbox`
    );
    await MessagingAccountService.updateStatus(
      "no-such-account",
      "linkedin",
      "disconnected",
      USER
    );
    expect(
      await q<{ n: number }>(`select count(*)::int as n from event_outbox`)
    ).toEqual(before);
  });

  it("an upsert writes the account and ONE owed created fact; a failed owe leaves no account", async () => {
    const ext = `ext-${randomUUID()}`;
    h.failOwe = CREATED;
    await expect(
      MessagingAccountService.upsert({
        userId: USER,
        provider: "linkedin",
        externalId: ext,
        displayName: "Work",
        status: "connected",
      })
    ).rejects.toThrow(/owe failed/);
    expect(await accountRow(ext)).toBeUndefined();

    h.failOwe = null;
    await MessagingAccountService.upsert({
      userId: USER,
      provider: "linkedin",
      externalId: ext,
      displayName: "Work",
      status: "connected",
    });
    const acc = (await accountRow(ext))!;
    expect(
      (await owed("messaging_account", acc.id)).map((f) => f.type)
    ).toEqual([CREATED]);
  });
});
