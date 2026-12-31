/**
 * `messaging.send` on a conversation names a connected account: it must be one
 * of the caller's own. Another person's account is refused before anything is
 * filed, and the governed send door is never reached. The caller's own account
 * goes on to the door. The key's grant is judged first: a key that may not send
 * there learns nothing about the account (see `channel-send.pglite.test.ts`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    sent: [] as Array<Record<string, unknown>>,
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const db = await h.init();
  return databaseMock(importOriginal, { db, getDb: async () => db });
});
vi.mock("./external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendExternalMessage: async (input: Record<string, unknown>) => {
    h.sent.push(input);
    return { success: true };
  },
}));
// The conversation's visibility has its own tests; here it is the caller's.
vi.mock("../utils/channel-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canUserSeeChannel: async () => true,
}));

import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { BUILTIN_VERBS } from "../services/capabilities/builtin-verbs.js";
import { NOT_YOUR_ACCOUNT_MESSAGE } from "./messaging-account-scope.js";

const USER_A = "user-a";
const USER_B = "user-b";
const CHANNEL = "11111111-1111-4111-8111-111111111111";

function send(userId: string, accountId: string) {
  return BUILTIN_VERBS["messaging.send"]!(
    { channelId: CHANNEL, accountId, content: "hi" },
    { userId } as never
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await db.insert(schema.messagingAccounts).values([
    { id: "row-a", userId: USER_A, provider: "linkedin", externalId: "acct-a" },
    { id: "row-b", userId: USER_B, provider: "linkedin", externalId: "acct-b" },
  ] as never);
  await h.client!.query(
    `insert into channels (id, user_id, channel_type, scope, status, title, external_source, external_id, external_channel_id, metadata, created_at, updated_at)
     values ($1,$2,'external','pod','active','Marie','linkedin','chat-1','chat-1','{}',now(),now())`,
    [CHANNEL, USER_B]
  );
});

beforeEach(() => {
  h.sent.length = 0;
});

describe("messaging.send with a named account", () => {
  it("refuses another person's account and sends nothing", async () => {
    const res = (await send(USER_B, "acct-a")) as Record<string, unknown>;
    expect(res.success).toBe(false);
    expect(res.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(h.sent).toEqual([]);
  });

  it("goes out through the send door for the caller's own account", async () => {
    const res = (await send(USER_B, "acct-b")) as Record<string, unknown>;
    expect(res.success).toBe(true);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ accountId: "acct-b", userId: USER_B });
  });
});
