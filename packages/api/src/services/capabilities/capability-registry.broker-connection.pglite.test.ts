/**
 * An agent's `synap_list_capabilities` says a brokered provider is connected
 * exactly when the broker lists a live connection for the PERSON the agent
 * acts for (finding f904dfc1).
 *
 * Seen live 2026-12-15 with one agent key, at one moment: the listing said
 * github `{connected:false}` while `GET /connectors/providers` and the
 * capability catalog said connected and `github_pr_checks` ran through the
 * person's connection. The doors agreed on WHOSE connections (all read
 * `effectiveUserId`, the person); they disagreed on WHERE: the listing read
 * persisted pointer rows (`secrets.accountHint` on the tool's container), a
 * second source that can lack a live connection, while the others read the
 * broker's live list (`providerConnectionMap`).
 *
 * Driven end to end with nothing hand-built between the seams: an agent key
 * record → the real `resolveKeyIdentity` → the real MCP handler → the real
 * `listCapabilities` over PGlite → the real fold. Only the broker is stubbed,
 * and it lists github for the PERSON only, so a listing that asked under the
 * agent's own id would read false too.
 *
 * The fixture rows are chosen where the old and the new rule DISAGREE:
 *  - live connection, no pointer row → connected (old: false; the finding);
 *  - pointer row, no live connection → not connected (old: true).
 * A broker fault is carried as `unverified`, never read as "not connected".
 *
 * Does NOT cover: an anchor tool (several ways to connect) whose name differs
 * from its broker provider key; the listing judges a provider by
 * `providerIdForTool` (its `nango://` target, else its name).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
      exec: (sql: string) => Promise<unknown>;
    },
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
    /** What the stubbed broker answers; set per test. */
    broker: {
      fault: null as null | { reason: string; error: string },
      liveByUser: new Map<
        string,
        Array<{ provider: string; connectionId: string }>
      >(),
      listedFor: [] as string[],
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/intelligence-client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getDefaultActiveService: async () => {
      throw new Error("no IS in test");
    },
  };
});
// The broker: the one stub. It answers per person, like Nango's end_user.
vi.mock("../../connectors/index.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    resolveBroker: async () => ({
      ok: true,
      source: "env",
      broker: {
        listConnectionsResult: async (userId: string) => {
          h.broker.listedFor.push(userId);
          if (h.broker.fault) return { ok: false, ...h.broker.fault };
          return {
            ok: true,
            connections: h.broker.liveByUser.get(userId) ?? [],
          };
        },
        listIntegrationsResult: async () => ({ ok: true, integrations: [] }),
      },
    }),
  };
});

import * as schema from "@synap/database/schema";
import type { PgTable } from "drizzle-orm/pg-core";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { resolveKeyIdentity } from "../../access/key-identity.js";
import { capabilityHandlers } from "../../routers/mcp/handlers/capability.js";

const PERSON = randomUUID();
const AGENT = randomUUID();
const GITHUB_PACK = randomUUID();
const GITHUB_TOOL = randomUUID();
const STRIPE_PACK = randomUUID();
const STRIPE_TOOL = randomUUID();

const q = (sql: string, params: unknown[] = []) =>
  h.client!.query(sql, params) as Promise<{ rows: Array<Record<string, any>> }>;

type Integration = {
  name: string;
  connection?: {
    required: boolean;
    connected: boolean;
    provider: string;
    unverified?: { reason: string; message: string };
  };
};

/** The agent's key, through the real identity door and the real MCP handler. */
async function listAsAgent(): Promise<Integration[]> {
  const identity = await resolveKeyIdentity({
    userId: AGENT,
    linkedUserId: PERSON,
  });
  const res = (await capabilityHandlers.synap_list_capabilities!({
    toolName: "synap_list_capabilities",
    args: { kind: "source-provider" },
    userId: identity.effectiveUserId,
    agentUserId: identity.agentUserId,
    apiKeyScopes: ["mcp.read"],
  } as never)) as { content: Array<{ text: string }> };
  const body = JSON.parse(res.content[0]!.text) as {
    integrations?: Integration[];
    error?: string;
  };
  expect(body.error, "the listing refused").toBeUndefined();
  return body.integrations ?? [];
}

function row(list: Integration[], name: string): Integration {
  const found = list.find((i) => i.name === name);
  expect(
    found,
    `${name} never reached the listing: every connection assertion would be vacuous`
  ).toBeDefined();
  return found!;
}

async function pointerRow(opts: {
  pack: string;
  accountHint: string | null;
}): Promise<void> {
  await q(
    `insert into secrets (user_id, name, encrypted_data, iv, auth_tag, capability_id, account_hint)
     values ($1,'pointer','x','x','x',$2,$3)`,
    [PERSON, opts.pack, opts.accountHint]
  );
}

beforeAll(async () => {
  await h.init();
  const s = schema as unknown as Record<string, PgTable>;
  await h.client!.exec(
    pgliteSchemaDdl([
      s.tools!,
      s.skills!,
      s.vaultGrants!,
      s.links!,
      s.secrets!,
      s.capabilities!,
      s.intelligenceCommands!,
      s.workspaces!,
      s.workspaceMembers!,
      s.apiKeys!,
      s.podMembers!,
      s.users!,
      s.projectMembers!,
      s.governanceRules!,
    ])
  );
  await q(
    `insert into users (id, email, user_type) values ($1,'p@x','human')`,
    [PERSON]
  );
  await q(
    `insert into users (id, email, user_type, agent_type) values ($1,'a@x','agent','claude-code')`,
    [AGENT]
  );
  // github: brokered, as installed (an anchor carries no credentialRef; its
  // name is the provider key). stripe: vault-backed (its key IS the connection).
  for (const [pack, tool, name, ref] of [
    [GITHUB_PACK, GITHUB_TOOL, "github", null],
    [STRIPE_PACK, STRIPE_TOOL, "stripe", `vault://${randomUUID()}`],
  ] as const) {
    await q(`insert into capabilities (id, name) values ($1,$2)`, [pack, name]);
    await q(
      `insert into tools (id, created_by, name, kind, credential_ref, approved, status)
       values ($1,$2,$3,'provider',$4,true,'active')`,
      [tool, PERSON, name, ref]
    );
    await q(
      `insert into links (from_type, from_id, to_type, to_id, link_type) values ('tool',$1,'capability',$2,'member_of')`,
      [tool, pack]
    );
  }
  await pointerRow({ pack: STRIPE_PACK, accountHint: null });
});

beforeEach(async () => {
  h.broker.fault = null;
  h.broker.liveByUser = new Map();
  h.broker.listedFor = [];
  await q(`delete from secrets where capability_id = $1`, [GITHUB_PACK]);
});

describe("synap_list_capabilities, agent key: a brokered provider is connected per the broker's live list for the person", () => {
  it("THE FINDING: the person's live github connection, no pointer row → connected", async () => {
    h.broker.liveByUser.set(PERSON, [
      { provider: "github", connectionId: "conn-person" },
    ]);
    const github = row(await listAsAgent(), "github");
    expect(github.connection).toMatchObject({
      required: true,
      connected: true,
      provider: "github",
    });
    expect(github.connection!.unverified).toBeUndefined();
    // Whose list: the person's, never the agent's own pod user.
    expect(h.broker.listedFor).toContain(PERSON);
    expect(h.broker.listedFor).not.toContain(AGENT);
  });

  it("a connection only the AGENT's own pod user holds does not count", async () => {
    h.broker.liveByUser.set(AGENT, [
      { provider: "github", connectionId: "conn-agent" },
    ]);
    const github = row(await listAsAgent(), "github");
    expect(github.connection).toMatchObject({ connected: false });
  });

  it("a pointer row the broker no longer lists → not connected (the mirror is not the truth)", async () => {
    await pointerRow({ pack: GITHUB_PACK, accountHint: "conn-gone" });
    const github = row(await listAsAgent(), "github");
    expect(github.connection).toMatchObject({ connected: false });
    expect(github.connection!.unverified).toBeUndefined();
  });

  it("a broker fault is unverified, never read as 'not connected'", async () => {
    h.broker.fault = { reason: "unreachable", error: "ECONNREFUSED" };
    const github = row(await listAsAgent(), "github");
    expect(github.connection).toMatchObject({
      connected: false,
      unverified: { reason: "unreachable", message: "ECONNREFUSED" },
    });
  });

  it("a vault-backed provider still reads its stored secret, not the broker", async () => {
    h.broker.fault = { reason: "unreachable", error: "ECONNREFUSED" };
    const stripe = row(await listAsAgent(), "stripe");
    expect(stripe.connection).toMatchObject({
      connected: true,
      provider: "stripe",
    });
    expect(stripe.connection!.unverified).toBeUndefined();
  });
});
