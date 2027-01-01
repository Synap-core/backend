/**
 * An agent uses its person's own key on a tool with several ways to connect,
 * once the tool is approved (founder, 31 Dec 2026: the rule of 28 Oct 2026 for
 * a tool with one key, `vault-own-capability-key.test.ts`, holds here too).
 *
 * The capability link sits on the anchor row, never on a way's own row, so the
 * own-key check has to look from the anchor: looking from the way refused the
 * agent every time. Driven through the REAL `triggerProviderAction`, pick,
 * gate and vault policy, as a call a decided verb makes to its own tool
 * (`verbAct`): approval is read off the anchor, and a tool that is off goes to
 * the real gate, which denies it.
 *
 * Stubbed: the vault's decrypt (no vault grant exists, so a grant-gated read
 * throws as the real one does), the outward HTTP, and the wording of the
 * "not enabled" refusal.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    /** The Authorization header of each request that left the pod. */
    sentWith: [] as string[],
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
  resolveVaultSecret: async (
    id: string,
    _owner: string,
    _field: string | undefined,
    opts?: { requireGrant?: boolean }
  ) => {
    if (opts?.requireGrant) throw new Error("no_grant");
    return id;
  },
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (_url: string, init: RequestInit = {}) => {
    h.sentWith.push(new Headers(init.headers).get("authorization") ?? "");
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));
vi.mock(
  "../services/capabilities/propose-capability-enable.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveNotEnabledRefusal: async () => ({
      message: "Nothing ran: it is off",
    }),
  })
);

import { db } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { writeToolMethodRows } from "../services/capabilities/tool-methods.js";
import { triggerProviderAction } from "./external-dispatch.js";

const PERSON = "person-a";
const OTHER = "person-b";
const ADMIN = "admin";
const CAPABILITY = "33333333-3333-4333-8333-333333333333";
const OTHER_CAPABILITY = "33333333-3333-4333-8333-333333333334";
const VERB = "55555555-5555-4555-8555-555555555555";
const OWN_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const FIXED_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const TOOL = "11111111-1111-4111-8111-111111111111";

async function sql(text: string, params: unknown[] = []): Promise<void> {
  await h.client!.query(text, params);
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await db.insert(schema.tools).values({
    id: TOOL,
    name: "desk",
    kind: "provider",
    createdBy: ADMIN,
    executor: "is-agent",
    approved: true,
  } as never);
  const way = {
    config: { baseUrl: "https://api.example.com" },
    acts: null,
    gives: [],
    podWide: false,
  };
  await writeToolMethodRows(
    db,
    {
      id: TOOL,
      name: "desk",
      kind: "provider",
      description: null,
      executor: "is-agent",
      workspaceId: null,
      createdBy: ADMIN,
      agentUserId: null,
    },
    [
      {
        ...way,
        key: "fixed_key",
        label: "The tool's key",
        credentialRef: `vault://${FIXED_KEY}`,
        authBinding: "static",
        rank: 0,
      },
      {
        ...way,
        key: "own_key",
        label: "Your own key",
        credentialRef: `vault://${OWN_KEY}`,
        authBinding: "per_user",
        rank: 1,
      },
    ],
    { id: ADMIN, podAdmin: true }
  );
  await sql(
    `insert into links (id, from_type, from_id, link_type, to_type, to_id)
     values (gen_random_uuid(), 'tool', $1, 'member_of', 'capability', $2)`,
    [TOOL, CAPABILITY]
  );
});

beforeEach(async () => {
  h.sentWith.length = 0;
  await sql(`delete from secrets`);
  await sql(`update tools set approved = true where id = $1`, [TOOL]);
});

async function key(
  id: string,
  owner: string,
  o: { podWide?: boolean; capability?: string } = {}
): Promise<void> {
  await sql(
    `insert into secrets (id, user_id, name, capability_id, is_pod_wide, context_type, context_id, auth_method)
     values ($1, $2, 'k', $3, $4, 'participant', $2, $5)`,
    [
      id,
      owner,
      o.capability ?? CAPABILITY,
      o.podWide === true,
      id === OWN_KEY ? "own_key" : "fixed_key",
    ]
  );
}

/** The call an agent makes inside a verb that was already decided. */
function agentCall(userId: string) {
  return triggerProviderAction({
    userId,
    agentUserId: `agent-of-${userId}`,
    provider: "desk",
    method: "POST",
    path: "/v1/act",
    body: { a: 1 },
    verbAct: { skillId: VERB, toolIds: [TOOL] },
  });
}

describe("an agent on a tool with several ways to connect", () => {
  it("approved tool: uses its person's own key, with no second grant", async () => {
    await key(FIXED_KEY, ADMIN, { podWide: true });
    await key(OWN_KEY, PERSON);
    const out = await agentCall(PERSON);
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(out.authMethod).toBe("own_key");
    expect(h.sentWith).toEqual([`Bearer ${OWN_KEY}`]);
  });

  it("tool not approved: refused by the gate, nothing sent", async () => {
    await key(OWN_KEY, PERSON);
    await sql(`update tools set approved = false where id = $1`, [TOOL]);
    const out = await agentCall(PERSON);
    expect(out.success).toBe(false);
    expect(out.status).toBe(403);
    expect(out.error).toContain("it is off");
    expect(h.sentWith).toEqual([]);
  });

  it("another person's agent never picks the key as its own way", async () => {
    await key(OWN_KEY, PERSON);
    const out = await agentCall(OTHER);
    expect(out.success).toBe(false);
    expect(out.errorClass).toBe("no_connection");
    expect(h.sentWith).toEqual([]);
  });

  it("another person's agent is refused a private key set as the tool's fixed key", async () => {
    await key(FIXED_KEY, PERSON);
    const out = await agentCall(OTHER);
    expect(out.success).toBe(false);
    expect(out.status).toBe(403);
    expect(out.error).toContain("no_grant");
    expect(h.sentWith).toEqual([]);
  });

  it("the person's key of another capability still needs its grant", async () => {
    await key(FIXED_KEY, PERSON, { capability: OTHER_CAPABILITY });
    const out = await agentCall(PERSON);
    expect(out.success).toBe(false);
    expect(out.error).toContain("no_grant");
    expect(h.sentWith).toEqual([]);
  });

  it("a team key works for every member's agent, as before", async () => {
    await key(FIXED_KEY, ADMIN, { podWide: true });
    const out = await agentCall(OTHER);
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(h.sentWith).toEqual([`Bearer ${FIXED_KEY}`]);
  });
});
