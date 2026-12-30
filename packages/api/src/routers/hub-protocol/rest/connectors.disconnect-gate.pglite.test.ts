/**
 * `DELETE /connectors/connections/:id` and `POST /connectors/disconnect`: a
 * call that is not the person's own ASKS, and the person's own call
 * disconnects at once. On PGlite, through the REAL Hub routes, the REAL gate
 * and proposal writer, the REAL approve dispatch and executor, and the REAL
 * `disconnectOwnedConnection`; mocked: the broker, one list per person.
 *
 * Before the fix every one of these calls revoked the account at once: each
 * "stays" and "one request" assertion below is red without it.
 *
 * Not covered: a real provider, and the auth door that sets these request
 * variables from a key (`_middleware/auth*.test.ts`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
        const db = drizzle(client, { schema: schema as never });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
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
    /** The broker's live accounts: connection id to its person. */
    accounts: new Map<string, string>(),
    broker: {
      listConnectionsResult: async (userId: string) => ({
        ok: true as const,
        connections: [...state.accounts]
          .filter(([, owner]) => owner === userId)
          .map(([connectionId]) => ({
            connectionId,
            provider: "google-mail",
          })),
      }),
      revokeConnection: async (connectionId: string) => {
        state.accounts.delete(connectionId);
      },
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({ ok: true, broker: h.broker }),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { CLI_INTEGRATION_HUB_ID } from "../../../access/grant-door-fence.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../proposals.js";
import { registerConnectorsRoutes } from "./connectors.js";
import type { HubVariables } from "./_shared.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const OTHER = randomUUID();

/** What the auth door resolves for each kind of caller acting for OWNER. */
const AGENT_KEY = { agentUserId: AGENT, keyType: "hub_inbound" };
const SYNAP_AI_TURN = { keyType: "is_internal" };
const SERVICE_KEY = {
  keyType: "service",
  keyPrincipal: { kind: "human", userId: OWNER },
};
const INTEGRATION_KEY = {
  keyType: "hub_inbound",
  keyHubId: "integration:raycast",
  keyPrincipal: { kind: "human", userId: OWNER },
};
const PERSON_SESSION = {};
const CLI_KEY = {
  keyType: "hub_inbound",
  keyHubId: CLI_INTEGRATION_HUB_ID,
  keyPrincipal: { kind: "human", userId: OWNER },
};
const PERSON_KEY = {
  keyType: "user_pat",
  keyPrincipal: { kind: "human", userId: OWNER },
};

type Door = "DELETE" | "POST";

async function cut(
  id: string,
  caller: Record<string, unknown>,
  door: Door = "DELETE"
) {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.write"]);
    for (const [k, v] of Object.entries(caller)) c.set(k as never, v as never);
    await next();
  });
  registerConnectorsRoutes(app);
  const res =
    door === "DELETE"
      ? await app.request(`/connectors/connections/${id}`, { method: "DELETE" })
      : await app.request("/connectors/disconnect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectionId: id }),
        });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const approveAs = (userId: string, proposalId: string) =>
  proposalsRouter
    .createCaller({ authenticated: true, userId } as never)
    .approve({ proposalId, expectedRevision: 0 });

function connect(owner = OWNER): string {
  const id = `conn-${randomUUID()}`;
  h.accounts.set(id, owner);
  return id;
}

const isConnected = (id: string) => h.accounts.has(id);

async function filed() {
  const { rows } = await q<{
    id: string;
    status: string;
    target_type: string;
    target_id: string;
    proposal_type: string;
    workspace_id: string | null;
  }>(
    `select id, status, target_type, target_id, proposal_type, workspace_id from proposals`
  );
  return rows;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, user_type) values ($1, 'human'), ($2, 'human')`,
    [OWNER, OTHER]
  );
  // The person's own Synap AI: who an unnamed AI turn is attributed to.
  await q(
    `insert into users (id, user_type, created_by_user_id, is_personal_agent) values ($1, 'agent', $2, true)`,
    [AGENT, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  h.accounts.clear();
  await q(`delete from proposals`);
});

describe.each<Door>(["DELETE", "POST"])("%s: an agent key", (door) => {
  it("asks: the account stays, and a second call files nothing new", async () => {
    const id = connect();
    const first = await cut(id, AGENT_KEY, door);
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ status: "proposed" });
    expect(first.body.reviewUrl).toContain(String(first.body.proposalId));

    const second = await cut(id, AGENT_KEY, door);
    expect(second.status).toBe(202);
    expect(second.body.proposalId).toBe(first.body.proposalId);
    expect(await filed()).toEqual([
      expect.objectContaining({
        id: first.body.proposalId,
        status: "pending",
        target_type: "connection",
        target_id: id,
        proposal_type: "delete_account",
        workspace_id: null,
      }),
    ]);
    expect(isConnected(id)).toBe(true);
  });

  it("an unknown id is a 404 and files nothing", async () => {
    expect((await cut("conn-nope", AGENT_KEY, door)).status).toBe(404);
    expect(await filed()).toEqual([]);
  });

  it("another person's account is a 404, never proposed", async () => {
    const id = connect(OTHER);
    expect((await cut(id, AGENT_KEY, door)).status).toBe(404);
    expect(await filed()).toEqual([]);
    expect(isConnected(id)).toBe(true);
  });
});

describe("the two doors and the decision", () => {
  it("both doors answer the same request", async () => {
    const id = connect();
    const first = await cut(id, AGENT_KEY, "DELETE");
    const second = await cut(id, AGENT_KEY, "POST");
    expect(second.body.proposalId).toBe(first.body.proposalId);
    expect(await filed()).toHaveLength(1);
  });

  it("the person's approval disconnects it; asking again is a 404", async () => {
    const id = connect();
    const { body } = await cut(id, AGENT_KEY);
    await approveAs(OWNER, String(body.proposalId));
    expect(isConnected(id)).toBe(false);
    expect((await filed())[0]!.status).toBe("approved");
    expect((await cut(id, AGENT_KEY)).status).toBe(404);
  });

  it("somebody else cannot approve it", async () => {
    const id = connect();
    const { body } = await cut(id, AGENT_KEY);
    await expect(approveAs(OTHER, String(body.proposalId))).rejects.toThrow();
    expect(isConnected(id)).toBe(true);
  });
});

describe("a call that names no agent and is not the person's own", () => {
  it.each([
    ["Synap AI's turn", SYNAP_AI_TURN],
    ["a service key", SERVICE_KEY],
    ["another integration's key", INTEGRATION_KEY],
  ])("%s asks too, once", async (_name, caller) => {
    const id = connect();
    const first = await cut(id, caller);
    const second = await cut(id, caller);
    expect([first.status, second.status]).toEqual([202, 202]);
    expect(second.body.proposalId).toBe(first.body.proposalId);
    expect(await filed()).toHaveLength(1);
    expect(isConnected(id)).toBe(true);
  });
});

describe("the person", () => {
  it.each([
    ["their session", PERSON_SESSION, "DELETE"],
    ["their own token", PERSON_KEY, "DELETE"],
    ["their own CLI", CLI_KEY, "POST"],
  ] as const)(
    "%s disconnects at once, with no request",
    async (_name, caller, door) => {
      const id = connect();
      const res = await cut(id, caller, door);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
      expect(isConnected(id)).toBe(false);
      expect(await filed()).toEqual([]);
    }
  );

  it("an unknown id is a 404", async () => {
    expect((await cut("conn-nope", PERSON_SESSION)).status).toBe(404);
  });
});
