/**
 * `messaging.send` names a connected account: it must be one of the caller's
 * own. Another person's account is refused before anything is filed, and the
 * governed send door is never reached. The caller's own account passes the
 * check and goes on (here to a conversation that does not exist, so the
 * answer is the conversation's, not the account's).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | { exec: (sql: string) => Promise<unknown> },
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
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("./external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendExternalMessage: async (input: Record<string, unknown>) => {
    h.sent.push(input);
    return { success: true };
  },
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

  it("lets the caller's own account on past the account check", async () => {
    await expect(send(USER_B, "acct-b")).rejects.toThrow(/Channel not found/);
  });
});
