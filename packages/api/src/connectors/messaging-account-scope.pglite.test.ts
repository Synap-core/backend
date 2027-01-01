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
  process.env.JWT_SECRET ??= "scope-test-secret";
  const state = {
    client: null as null | { exec: (sql: string) => Promise<unknown> },
    db: null as unknown,
    outward: [] as Array<{ url: string; method: string }>,
    bodies: [] as unknown[],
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
    h.bodies.push(init.body);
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
import { vouchedByWriter } from "../services/capabilities/shared-key-target.js";
import { NOT_YOUR_ACCOUNT_MESSAGE } from "./messaging-account-scope.js";
import { signClaimState, verifyClaimState } from "./messaging-claim-state.js";

const USER_A = "user-a";
const USER_B = "user-b";
const ACCOUNT_A = "acct-of-a";
const ACCOUNT_B = "acct-of-b";
const SECRET = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TOOL_DEF = {
  id: "tool-unipile",
  name: "unipile_linkedin",
  kind: "api",
  executor: "is-agent",
  credentialRef: `vault://${SECRET}`,
  approved: true,
  config: {
    baseUrl: "https://api.unipile.com/v2",
    auth: { in: "header", name: "X-API-KEY", prefix: "" },
  },
};
const TOOL = TOOL_DEF as never;
/** As a pod admin set it: a shared key goes only where one sent it. */
const setByPodAdmin = (tool: unknown) => ({
  ...(tool as object),
  targetVouchedBy: vouchedByWriter(
    { id: USER_A, podAdmin: true },
    tool as never
  ),
});

function call(
  userId: string,
  method: string,
  path: string,
  body?: unknown,
  tool: unknown = TOOL,
  extra: Record<string, unknown> = {}
) {
  return vaultHandler({
    tool: setByPodAdmin(tool) as never,
    input: {
      userId,
      provider: `vault://${SECRET}`,
      method,
      path,
      body,
      ...extra,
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
  h.bodies.length = 0;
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

describe("the check is made on the URL the request goes to", () => {
  const key = { in: "header", name: "X-API-KEY", prefix: "" };
  const noBase = {
    id: "tool-unipile-nobase",
    name: "unipile_nobase",
    config: { auth: key },
  };
  const upperHost = {
    ...TOOL_DEF,
    id: "tool-upper",
    config: { baseUrl: "HTTPS://API.UNIPILE.COM/v2", auth: key },
  };
  const versionInPath = {
    ...TOOL_DEF,
    id: "tool-versionless",
    config: { baseUrl: "https://api.unipile.com", auth: key },
  };
  const otherHost = {
    ...TOOL_DEF,
    id: "tool-otherhost",
    config: { baseUrl: "https://api9.unipile.com:13443/api/v1", auth: key },
  };
  const send = (account: string) => `/${account}/chats/t1/messages/send`;

  it("refuses another account when the tool has no baseUrl and the path is absolute", async () => {
    const res = await call(
      USER_B,
      "POST",
      `https://api.unipile.com/v2${send(ACCOUNT_A)}`,
      { text: "hi" },
      noBase
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(h.outward).toEqual([]);
  });

  it("refuses another account when the host is written in capitals", async () => {
    const res = await call(USER_B, "POST", send(ACCOUNT_A), {}, upperHost);
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses another account when the version sits in the path", async () => {
    const res = await call(
      USER_B,
      "POST",
      `/v2${send(ACCOUNT_A)}`,
      {},
      versionInPath
    );
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses another account on a different unipile.com host", async () => {
    const res = await call(
      USER_B,
      "GET",
      `/accounts/${ACCOUNT_A}`,
      undefined,
      otherHost
    );
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("lets the caller's own account through on each of those forms", async () => {
    for (const [path, tool] of [
      [send(ACCOUNT_B), upperHost],
      [`/v2${send(ACCOUNT_B)}`, versionInPath],
      [`/accounts/${ACCOUNT_B}`, otherHost],
    ] as const) {
      h.outward.length = 0;
      const res = await call(USER_B, "POST", path, {}, tool);
      expect(res.success).toBe(true);
      expect(h.outward).toHaveLength(1);
    }
  });

  it("a shared key does not go to an address only the call names", async () => {
    const res = await call(
      USER_B,
      "POST",
      `https://api.unipile.com/v2${send(ACCOUNT_B)}`,
      {},
      noBase
    );
    expect(res).toMatchObject({ success: false, status: 403 });
    expect(h.outward).toEqual([]);
  });
});

describe("an account named in the query or the body", () => {
  it("is refused when it differs from the path's account (query)", async () => {
    const res = await call(
      USER_B,
      "GET",
      `/${ACCOUNT_B}/chats?account_id=${ACCOUNT_A}`
    );
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it.each(["account_id", "accountId", "accounts"])(
    "is refused when it differs from the path's account (body %s)",
    async (key) => {
      const res = await call(
        USER_B,
        "POST",
        `/${ACCOUNT_B}/chats/t1/messages/send`,
        { text: "hi", [key]: key === "accounts" ? [ACCOUNT_A] : ACCOUNT_A }
      );
      expect(res.success).toBe(false);
      expect(h.outward).toEqual([]);
    }
  );

  it("is refused when the path names no account and the named one is not the caller's", async () => {
    const res = await call(USER_B, "POST", "/auth/link", {
      accountId: ACCOUNT_A,
    });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("goes out when the path names no account and the named one is the caller's", async () => {
    const res = await call(USER_B, "POST", "/auth/link", {
      accountId: ACCOUNT_B,
    });
    expect(res.success).toBe(true);
    expect(h.outward).toHaveLength(1);
  });

  it("goes out when it matches the path's own account", async () => {
    const res = await call(
      USER_B,
      "GET",
      `/${ACCOUNT_B}/chats?account_id=${ACCOUNT_B}`
    );
    expect(res.success).toBe(true);
  });
});

describe("an account named inside a file body or an unreadable call", () => {
  const send = `/${ACCOUNT_B}/chats/t1/messages/send`;
  const file = {
    storageKey: "k",
    filename: "f.txt",
    contentType: "text/plain",
    size: 1,
  };

  it("refuses another account named in a JSON file body, and sends nothing", async () => {
    const res = await call(USER_B, "POST", send, undefined, TOOL, {
      fileBody: {
        encoding: "json-base64",
        json: { text: "hi", account_id: ACCOUNT_A, attachment: "" },
        files: [{ path: ["attachment"], file }],
      },
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(h.outward).toEqual([]);
  });

  it("refuses another account named in the fields of a multipart body, and sends nothing", async () => {
    const res = await call(USER_B, "POST", send, undefined, TOOL, {
      fileBody: {
        encoding: "multipart",
        fields: { accounts: [ACCOUNT_A] },
        files: [{ field: "attachments", file }],
      },
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe(NOT_YOUR_ACCOUNT_MESSAGE);
    expect(h.outward).toEqual([]);
  });

  it("refuses an account value that is not a plain id", async () => {
    const res = await call(USER_B, "POST", send, {
      accountId: { id: ACCOUNT_B },
    });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses a body it cannot read on the provider's host", async () => {
    const res = await call(USER_B, "POST", send, "{ not json");
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses a URL that cannot be composed, whatever the account", async () => {
    const noBase = {
      id: "tool-nobase-2",
      name: "unipile_nobase_2",
      config: { auth: { in: "header", name: "X-API-KEY", prefix: "" } },
    };
    const res = await call(USER_B, "POST", send, {}, noBase);
    expect(res.success).toBe(false);
    expect(res.status).toBe(400);
    expect(h.outward).toEqual([]);
  });
});

describe("a file part named like an account, and the hosted sign-in link", () => {
  const send = `/${ACCOUNT_B}/chats/t1/messages/send`;
  const file = {
    storageKey: "k",
    filename: "f.txt",
    contentType: "text/plain",
    size: 1,
  };

  it("refuses a multipart file part whose name is an account key", async () => {
    const res = await call(USER_B, "POST", send, undefined, TOOL, {
      fileBody: {
        encoding: "multipart",
        fields: { account_id: ACCOUNT_B },
        files: [{ field: "account_id[0]", file }],
      },
    });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses a JSON file slot named like an account key", async () => {
    const res = await call(USER_B, "POST", send, undefined, TOOL, {
      fileBody: {
        encoding: "json-base64",
        json: { accountId: ACCOUNT_B },
        files: [{ path: ["accountId"], file }],
      },
    });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses another account named in JSON carried as a string field", async () => {
    const res = await call(USER_B, "POST", send, {
      payload: JSON.stringify({ accountId: ACCOUNT_A }),
    });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  const sentState = () =>
    (JSON.parse(String(h.bodies[0])) as { state?: string }).state;

  it("puts the caller's signed state on a hosted sign-in link request that names none", async () => {
    const res = await call(USER_B, "POST", "/auth/link", {
      providers: ["linkedin"],
    });
    expect(res.success).toBe(true);
    expect(verifyClaimState(sentState())).toBe(USER_B);
    expect(JSON.parse(String(h.bodies[0])).providers).toEqual(["linkedin"]);
  });

  it("puts it on a request that has no body at all", async () => {
    const res = await call(USER_B, "POST", "/auth/link");
    expect(res.success).toBe(true);
    expect(verifyClaimState(sentState())).toBe(USER_B);
  });

  it("lets a state the pod signed for the caller through", async () => {
    const mine = signClaimState(USER_B);
    const res = await call(USER_B, "POST", "/auth/link", { state: mine });
    expect(res.success).toBe(true);
    expect(sentState()).toBe(mine);
  });

  it.each([
    ["another person's signed state", () => signClaimState(USER_A)],
    ["a bare user id", () => USER_B],
    ["an empty state", () => ""],
  ])("refuses %s, and sends nothing", async (_n, make) => {
    const res = await call(USER_B, "POST", "/auth/link", { state: make() });
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });

  it("refuses a hosted sign-in link request whose body is not an object", async () => {
    const res = await call(USER_B, "POST", "/auth/link", "state=x");
    expect(res.success).toBe(false);
    expect(h.outward).toEqual([]);
  });
});
