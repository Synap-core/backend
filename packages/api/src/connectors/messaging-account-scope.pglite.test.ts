/**
 * A provider action that names a messaging account is checked against the
 * caller's own accounts (`messaging_accounts`), through the real vault handler
 * of a pod-wide key and on PGlite tables derived from the Drizzle schema.
 *
 *   - a send naming someone else's account is refused and nothing goes out;
 *   - the same send naming the caller's own account goes out;
 *   - a path that reaches another account by dot segments, an encoded
 *     separator or a missing account id is refused;
 *   - the account list returns the caller's own accounts only;
 *   - the hosted-auth link (no account) is not held back.
 *
 * Stubbed: the vault decrypt (the key resolves) and the outward HTTP, at the
 * lowest seam (`safePublicFetch`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | { exec: (sql: string) => Promise<unknown> },
    db: null as unknown,
    outward: [] as Array<{ url: string; method: string }>,
    providerBody: {} as unknown,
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
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/vault-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveVaultSecret: async () => "pod-key",
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (url: string, init: RequestInit = {}) => {
    h.outward.push({ url, method: String(init.method ?? "GET") });
    return new Response(JSON.stringify(h.providerBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));

import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { __vaultHandlerForTests as vaultHandler } from "./external-dispatch.js";
import { NOT_YOUR_ACCOUNT_MESSAGE } from "./messaging-account-scope.js";

const USER_A = "user-a";
const USER_B = "user-b";
const ACCOUNT_A = "acct-of-a";
const ACCOUNT_B = "acct-of-b";
const SECRET = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TOOL = {
  id: "tool-unipile",
  name: "unipile_linkedin",
  config: {
    baseUrl: "https://api.unipile.com/v2",
    auth: { in: "header", name: "X-API-KEY", prefix: "" },
  },
} as never;

function call(userId: string, method: string, path: string, body?: unknown) {
  return vaultHandler({
    tool: TOOL,
    input: {
      userId,
      provider: `vault://${SECRET}`,
      method,
      path,
      body,
    } as never,
  });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await db.insert(schema.secrets).values({
    id: SECRET,
    userId: USER_A,
    name: "Unipile key",
    encryptedData: "x",
    iv: "x",
    authTag: "x",
    isPodWide: true,
  } as never);
  await db.insert(schema.messagingAccounts).values([
    {
      id: "row-a",
      userId: USER_A,
      provider: "linkedin",
      externalId: ACCOUNT_A,
    },
    {
      id: "row-b",
      userId: USER_B,
      provider: "linkedin",
      externalId: ACCOUNT_B,
    },
  ] as never);
});

beforeEach(() => {
  h.outward.length = 0;
  h.providerBody = { ok: true };
});

describe("an action on a messaging account", () => {
  it("is refused for an account that is not the caller's, and nothing goes out", async () => {
    const res = await call(
      USER_B,
      "POST",
      `/${ACCOUNT_A}/chats/t1/messages/send`,
      { text: "hi" }
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(h.outward).toEqual([]);
  });

  it("goes out for the caller's own account", async () => {
    const res = await call(
      USER_B,
      "POST",
      `/${ACCOUNT_B}/chats/t1/messages/send`,
      { text: "hi" }
    );
    expect(res.success).toBe(true);
    expect(h.outward).toEqual([
      {
        url: `https://api.unipile.com/v2/${ACCOUNT_B}/chats/t1/messages/send`,
        method: "POST",
      },
    ]);
  });

  it("covers reads of an account too (`/accounts/{id}`)", async () => {
    const res = await call(USER_B, "GET", `/accounts/${ACCOUNT_A}`);
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it.each([
    ["dot segments", `/${ACCOUNT_B}/../${ACCOUNT_A}/chats`],
    ["an encoded dot segment", `/${ACCOUNT_B}/%2e%2e/${ACCOUNT_A}/chats`],
    ["an encoded separator", `/${ACCOUNT_B}%2f..%2f${ACCOUNT_A}/chats`],
    ["no account at all", "/"],
  ])("is refused when the path is made by %s", async (_n, p) => {
    const res = await call(USER_B, "GET", p);
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("does not hold back the hosted-auth link (it names no account)", async () => {
    const res = await call(USER_B, "POST", "/auth/link", { providers: ["x"] });
    expect(res.success).toBe(true);
    expect(h.outward).toHaveLength(1);
  });

  it("lists only the caller's own accounts", async () => {
    h.providerBody = {
      data: [
        { id: ACCOUNT_A, provider: "linkedin" },
        { id: ACCOUNT_B, provider: "linkedin" },
        { id: "someone-else", provider: "whatsapp" },
      ],
      total_count: 3,
      next_cursor: null,
    };
    const res = await call(USER_B, "GET", "/accounts/");
    expect(res.success).toBe(true);
    expect(res.body).toEqual({
      data: [{ id: ACCOUNT_B, provider: "linkedin" }],
      total_count: 1,
      next_cursor: null,
    });
  });
});
