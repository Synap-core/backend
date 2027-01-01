/**
 * A send by thread alone (no conversation to scope it) names an account: it
 * must be one of the caller's own, and it must be named. Real door code on
 * PGlite; only the connector and the worker lookup are stubbed, so a refused
 * send provably never reached the connector.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | { exec: (sql: string) => Promise<unknown> },
}));
const sendMessage = vi.fn(async () => undefined);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: await import("@synap/database/schema"),
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    workerAutomationOfSession: async () => null,
  };
});

vi.mock("./index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => ({
    sendMessage,
    requiresAccount: () => true,
  }),
}));

import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { sendExternalMessage } from "./external-dispatch.js";
import { NOT_YOUR_ACCOUNT_MESSAGE } from "./messaging-account-scope.js";

const OWNER = "owner-1";
const OTHER = "owner-2";

function send(accountId: string) {
  return sendExternalMessage({
    threadId: "thread-1",
    accountId,
    body: "hello",
    userId: OWNER,
    workspaceId: null,
  });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await db.insert(schema.messagingAccounts).values([
    {
      id: "row-1",
      userId: OWNER,
      provider: "linkedin",
      externalId: "acct-own",
    },
    {
      id: "row-2",
      userId: OTHER,
      provider: "linkedin",
      externalId: "acct-other",
    },
  ] as never);
});

beforeEach(() => {
  sendMessage.mockClear();
});

describe("a send by thread alone", () => {
  it("refuses an account that is another person's, and sends nothing", async () => {
    const out = await send("acct-other");
    expect(out.success).toBe(false);
    expect(out.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("refuses an empty account, and sends nothing", async () => {
    const out = await send("");
    expect(out.success).toBe(false);
    expect(out.errorClass).toBe("validation");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("goes out for the caller's own account", async () => {
    const out = await send("acct-own");
    expect(out.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith("acct-own", "thread-1", "hello");
  });
});
