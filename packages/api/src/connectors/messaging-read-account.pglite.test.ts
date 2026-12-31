/**
 * A messaging read through the import bridge names a provider account: it
 * must be one of the caller's own, checked before the connector is asked.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | { exec: (sql: string) => Promise<unknown> },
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { pullToImport } from "../services/connector-import-bridge.js";
import { NOT_YOUR_ACCOUNT_MESSAGE } from "./messaging-account-scope.js";

const getMessages = vi.fn(async () => []);
const connector = { type: "unipile-test", kind: "messaging", getMessages };

function read(userId: string, accountId: string) {
  return pullToImport({
    ctx: { workspaceId: "ws-1", userId, trpcCtx: {}, sessionId: null },
    connector: connector as never,
    request: { kind: "messaging", accountId, threadId: "t1" },
  });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await db.insert(schema.messagingAccounts).values([
    {
      id: "row-1",
      userId: "user-a",
      provider: "linkedin",
      externalId: "acct-a",
    },
    {
      id: "row-2",
      userId: "user-b",
      provider: "linkedin",
      externalId: "acct-b",
    },
  ] as never);
});

beforeEach(() => getMessages.mockClear());

describe("a messaging read through the import bridge", () => {
  it("refuses another person's account and asks the connector nothing", async () => {
    await expect(read("user-b", "acct-a")).rejects.toThrow(
      NOT_YOUR_ACCOUNT_MESSAGE
    );
    expect(getMessages).not.toHaveBeenCalled();
  });

  it("reads the caller's own account", async () => {
    await read("user-b", "acct-b");
    expect(getMessages).toHaveBeenCalledWith("acct-b", "t1");
  });
});
