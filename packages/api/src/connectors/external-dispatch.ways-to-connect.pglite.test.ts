/**
 * Dispatch picks the way to connect (design 26e884d9, founder-approved 8 Dec
 * 2026, slice M2; the rows are slice M1's).
 *
 * A tool with several ways to connect installs as one anchor row plus one row
 * per way (`tool-methods.ts`). Before M2 the dispatcher found the anchor by
 * name and refused it ("has no credentialRef"), and a call that reached a
 * way's row by its credential was gated on that unapproved row on its own.
 * This drives the REAL `triggerProviderAction` on PGlite tables generated
 * from the Drizzle schema, with rows written by M1's own writers
 * (`writeToolMethodRows`, `deriveToolVerbs`): the way the verb accepts, of
 * those the person's own connection before a shared one, the preference order
 * between equals; the proposal carries the way and its replay uses it or refuses, never another;
 * a verb no connected way serves is refused naming the ways that unlock it;
 * the gate and the proposal stay on the anchor; a plain tool is unchanged.
 * Only the broker, the code-host read, the gate, the proposal insert and the
 * audit append are stubbed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    /** The person's live broker connections. */
    connections: [] as Array<{
      provider: string;
      connectionId: string;
      createdAt: Date;
    }>,
    /** The broker answers no list (a failed read, not an empty one). */
    brokerDown: false,
    /** The person's verified GitHub connection: read, absent, or unreadable. */
    codeHost: "absent" as "connected" | "absent" | "down",
    proxied: [] as Array<{ providerConfigKey: string; connectionId: string }>,
    decision: "run" as "run" | "propose",
    gated: [] as Array<{ capabilityId: string }>,
    proposals: [] as Array<{
      targetId: string;
      data: Record<string, unknown>;
    }>,
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("./index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listConnectionsResult: async () =>
        h.brokerDown
          ? { ok: false, reason: "unreachable", error: "no answer" }
          : { ok: true, connections: h.connections },
      getConnectionResult: async () => ({ ok: true, connection: null }),
      proxyRequest: async (req: {
        providerConfigKey: string;
        connectionId: string;
      }) => {
        h.proxied.push({
          providerConfigKey: req.providerConfigKey,
          connectionId: req.connectionId,
        });
        return { status: 200, headers: {}, body: { ok: true } };
      },
    },
  }),
}));
vi.mock("../services/github/code-host.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../services/github/code-host.js")>();
  return {
    ...actual,
    readCodeHostConnections: async () => {
      if (h.codeHost === "down")
        throw new actual.CodeHostError(
          502,
          "CODE_HOST_FAILED",
          "The Control Plane did not answer."
        );
      return h.codeHost === "connected"
        ? { connected: true, connections: [{ installationId: "1" }] }
        : { connected: false, connections: [] };
    },
  };
});
vi.mock("../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: async (input: { capabilityId: string }) => {
    h.gated.push({ capabilityId: input.capabilityId });
    return { decision: h.decision };
  },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (p: {
    targetId: string;
    data: Record<string, unknown>;
  }) => {
    h.proposals.push({ targetId: p.targetId, data: p.data });
    return { id: "proposal-1" };
  },
}));

import * as schema from "@synap/database/schema";
import { triggerProviderAction } from "./external-dispatch.js";
import {
  toolMethodRowSpecs,
  writeToolMethodRows,
} from "../services/capabilities/tool-methods.js";
import { deriveToolVerbs } from "../services/capabilities/create-from-definition.js";
import { secretServesWay, type WayRow } from "./ways-to-connect.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk =
      c.primary && type === "uuid"
        ? " primary key default gen_random_uuid()"
        : c.primary
          ? " primary key"
          : "";
    const def =
      c.name === "approved" ||
      c.name === "is_pod_wide" ||
      c.name === "is_default"
        ? " default false"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "status" && type === "text"
            ? " default 'active'"
            : c.name === "metadata" || c.name === "config"
              ? " default '{}'::jsonb"
              : c.name === "capabilities"
                ? " default '[]'::jsonb"
                : c.name === "auth_binding"
                  ? " default 'static'"
                  : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = "22222222-2222-4222-8222-222222222222";
const CAPABILITY = "33333333-3333-4333-8333-333333333333";
const TOKEN_SECRET = "44444444-4444-4444-8444-444444444444";
const ORG_HOOKS_SKILL = "55555555-5555-4555-8555-555555555555";

/** The design's github tool: Synap's App (preferred), then a personal token. */
const GITHUB_TOOL = {
  name: "github",
  config: { baseUrl: "https://api.github.com" },
  methods: [
    {
      key: "synap_app",
      label: "Synap's GitHub App",
      credentialRef: "nango://github",
      acts: "bot",
      config: { providerConfigKey: "github-app" },
    },
    {
      key: "token",
      label: "A personal access token",
      credentialRef: "githubToken",
      authBinding: "per_user",
      acts: "person",
    },
  ],
  preference: ["synap_app", "token"],
};
const GITHUB_SKILLS = [
  { name: "github_pr_checks", requires: ["github"] },
  { name: "github_list_org_hooks", requires: ["github"], methods: ["token"] },
];

let anchorId = "";
const wayIds: Record<string, string> = {};

async function sql<T>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await h.client!.query<T>(text, params)).rows;
}

beforeAll(async () => {
  await h.init();
  for (const t of [schema.tools, schema.secrets, schema.links, schema.skills])
    await h.client!.exec(ddlFor(t as unknown as PgTable));

  // M1's install, through its own writers: the anchor (name, approval, verb
  // catalog; no credential) and one row per way.
  const [anchor] = await sql<{ id: string }>(
    `insert into tools (name, kind, created_by, executor, approved, capabilities)
     values ('github', 'provider', $1, 'is-agent', true, $2::jsonb) returning id`,
    [
      OWNER,
      JSON.stringify(
        deriveToolVerbs("github", GITHUB_SKILLS as never, "propose")
      ),
    ]
  );
  anchorId = anchor!.id;
  const { db } = (await import("@synap/database")) as unknown as {
    db: Parameters<typeof writeToolMethodRows>[0];
  };
  await writeToolMethodRows(
    db,
    {
      id: anchorId,
      name: "github",
      kind: "provider",
      description: null,
      executor: "is-agent",
      workspaceId: null,
      createdBy: OWNER,
      agentUserId: null,
    },
    toolMethodRowSpecs(GITHUB_TOOL, (ref) =>
      ref === "githubToken" ? `vault://${TOKEN_SECRET}` : ref
    )!,
    { id: OWNER, podAdmin: true }
  );
  for (const r of await sql<{ id: string; auth_method: string }>(
    `select id, auth_method from tools where method_of = $1`,
    [anchorId]
  ))
    wayIds[r.auth_method] = r.id;
  await sql(
    `insert into links (from_type, from_id, link_type, to_type, to_id)
     values ('tool', $1, 'member_of', 'capability', $2)`,
    [anchorId, CAPABILITY]
  );
  await sql(
    `insert into skills (id, name) values ($1, 'github_list_org_hooks')`,
    [ORG_HOOKS_SKILL]
  );
  // A plain tool, the shape every manifest had before.
  await sql(
    `insert into tools (name, kind, created_by, executor, approved, credential_ref)
     values ('gmail', 'provider', $1, 'is-agent', true, 'nango://gmail')`,
    [OWNER]
  );
});

/** The person's own token for the capability, tagged with its way. */
async function connectToken(): Promise<void> {
  await sql(
    `insert into secrets (id, user_id, name, capability_id, context_type, context_id, auth_method)
     values ($1, $2, 'my token', $3, 'participant', $2, 'token')`,
    [TOKEN_SECRET, OWNER, CAPABILITY]
  );
}

beforeEach(async () => {
  h.connections = [];
  h.brokerDown = false;
  h.codeHost = "absent";
  h.proxied = [];
  h.gated = [];
  h.proposals = [];
  h.decision = "run";
  await sql(`delete from secrets`);
});

const CALL = {
  userId: OWNER,
  provider: "github",
  method: "POST",
  path: "/repos/acme/app/issues/1/comments",
  body: { body: "hi" },
};

describe("dispatch picks the way to connect", () => {
  it("both ways connected: the preferred one (Synap's App) runs, governed by the anchor", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    await connectToken();
    const out = await triggerProviderAction(CALL);
    expect(out.success).toBe(true);
    expect(out.authMethod).toBe("synap_app");
    expect(h.proxied).toEqual([
      { providerConfigKey: "github-app", connectionId: "conn-app" },
    ]);
    // The gate ran on the anchor, never on the way's own (unapproved) row.
    expect(h.gated).toEqual([{ capabilityId: anchorId }]);
  });

  it("only the token connected: the token is used, and the proposal stores it on the anchor", async () => {
    await connectToken();
    h.decision = "propose";
    const out = await triggerProviderAction(CALL);
    expect(out.proposed).toBe(true);
    expect(h.proposals).toHaveLength(1);
    expect(h.proposals[0]!.targetId).toBe(anchorId);
    expect(h.proposals[0]!.data).toMatchObject({
      capabilityId: anchorId,
      provider: "github",
      authMethod: "token",
      connectionSelector: null,
    });
    expect(h.proxied).toEqual([]);
  });

  it("a verb only the token serves, with only the App connected: refused, naming the token", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      method: "GET",
      path: "/orgs/acme/hooks",
      verb: "github_list_org_hooks",
    });
    expect(out.success).toBe(false);
    expect(out.status).toBe(424);
    expect(out.errorClass).toBe("no_connection");
    expect(out.connectWith).toEqual([
      { key: "token", label: "A personal access token", acts: "person" },
    ]);
    expect(out.error).toContain("A personal access token");
    expect(out.error).toContain("Nothing ran");
    expect(h.proxied).toEqual([]);
    expect(h.gated).toEqual([]);
  });

  it("the same narrowing holds for a code verb running (verbAct), read off its skill", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      method: "GET",
      path: "/orgs/acme/hooks",
      verbAct: { skillId: ORG_HOOKS_SKILL, toolIds: [anchorId] },
    });
    expect(out.status).toBe(424);
    expect(out.connectWith?.map((w) => w.key)).toEqual(["token"]);
    expect(h.proxied).toEqual([]);
  });

  it("a verb every way serves runs with the App when that is the one connected", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      method: "GET",
      path: "/repos/acme/app/commits/main/check-runs",
      verb: "github_pr_checks",
    });
    expect(out.success).toBe(true);
    expect(out.authMethod).toBe("synap_app");
  });

  it("nothing connected: refused naming every way, most preferred first", async () => {
    const out = await triggerProviderAction(CALL);
    expect(out.status).toBe(424);
    expect(out.connectWith?.map((w) => w.key)).toEqual(["synap_app", "token"]);
    expect(out.error).toContain(
      "Synap's GitHub App or A personal access token"
    );
  });
});

/**
 * The person's own connection first (founder, 31 Dec 2026). "desk" lists two
 * pod-wide keys around the person's own ways, so the package's order and the
 * rule disagree. A shared SIGN-IN cannot exist (the broker lists the person's
 * own accounts only; a pod-wide credential is always a key), so "shared" here
 * is a key. Calls stop at the proposal, which stores the way that was picked;
 * a broker way also runs.
 */
describe("the person's own connection comes before a shared one", () => {
  const ADMIN = "99999999-9999-4999-8999-999999999999";
  const DESK_CAPABILITY = "33333333-3333-4333-8333-333333333334";
  const POD_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const POD_KEY_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const OWN_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
  const HOST_POD_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
  let deskId = "";

  async function installTool(
    name: string,
    methods: Array<Record<string, unknown> & { key: string }>
  ): Promise<string> {
    const [anchor] = await sql<{ id: string }>(
      `insert into tools (name, kind, created_by, executor, approved)
       values ($1, 'provider', $2, 'is-agent', true) returning id`,
      [name, ADMIN]
    );
    const { db } = (await import("@synap/database")) as unknown as {
      db: Parameters<typeof writeToolMethodRows>[0];
    };
    await writeToolMethodRows(
      db,
      {
        id: anchor!.id,
        name,
        kind: "provider",
        description: null,
        executor: "is-agent",
        workspaceId: null,
        createdBy: ADMIN,
        agentUserId: null,
      },
      toolMethodRowSpecs(
        {
          name,
          methods,
          preference: methods.map((m) => m.key),
        } as Parameters<typeof toolMethodRowSpecs>[0],
        (ref) => ref
      )!,
      { id: ADMIN, podAdmin: true }
    );
    return anchor!.id;
  }

  beforeAll(async () => {
    deskId = await installTool("desk", [
      {
        key: "pod_key",
        label: "The team's key",
        credentialRef: `vault://${POD_KEY}`,
      },
      {
        key: "sign_in",
        label: "Your account",
        credentialRef: "nango://desk",
        config: { providerConfigKey: "desk" },
      },
      {
        key: "own_key",
        label: "Your own key",
        credentialRef: `vault://${OWN_KEY}`,
        authBinding: "per_user",
      },
      {
        key: "pod_key_2",
        label: "The team's second key",
        credentialRef: `vault://${POD_KEY_2}`,
      },
    ]);
    await sql(
      `insert into links (from_type, from_id, link_type, to_type, to_id, state)
       values ('tool', $1, 'member_of', 'capability', $2, 'active')`,
      [deskId, DESK_CAPABILITY]
    );
    await installTool("hosted", [
      {
        key: "pod_key",
        label: "The team's key",
        credentialRef: `vault://${HOST_POD_KEY}`,
      },
      {
        key: "app",
        label: "Your GitHub",
        credentialRef: "code-host://github",
      },
    ]);
  });

  async function shareKey(id: string, storedBy = ADMIN): Promise<void> {
    await sql(
      `insert into secrets (id, user_id, name, is_pod_wide)
       values ($1, $2, 'team key', true)`,
      [id, storedBy]
    );
  }
  async function connectOwnKey(): Promise<void> {
    await sql(
      `insert into secrets (id, user_id, name, capability_id, context_type, context_id, auth_method)
       values ($1, $2, 'my key', $3, 'participant', $2, 'own_key')`,
      [OWN_KEY, OWNER, DESK_CAPABILITY]
    );
  }
  function signIn(): void {
    h.connections = [
      { provider: "desk", connectionId: "conn-desk", createdAt: new Date() },
    ];
  }
  /** The way the call was made with, read off the proposal it stopped at. */
  async function pickedWay(
    extra: Partial<Parameters<typeof triggerProviderAction>[0]> = {}
  ): Promise<unknown> {
    h.decision = "propose";
    const out = await triggerProviderAction({
      ...CALL,
      provider: "desk",
      ...extra,
    });
    expect(out.proposed, JSON.stringify(out)).toBe(true);
    return h.proposals.at(-1)!.data.authMethod;
  }

  it("their own sign-in runs, though the shared key is listed first", async () => {
    await shareKey(POD_KEY);
    signIn();
    const out = await triggerProviderAction({ ...CALL, provider: "desk" });
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(out.authMethod).toBe("sign_in");
    expect(h.proxied).toEqual([
      { providerConfigKey: "desk", connectionId: "conn-desk" },
    ]);
  });

  it("a pod-wide key they stored themselves is still a shared one", async () => {
    await shareKey(POD_KEY, OWNER);
    signIn();
    expect(await pickedWay()).toBe("sign_in");
  });

  it("their own key runs, though a shared one is listed first", async () => {
    await shareKey(POD_KEY);
    await connectOwnKey();
    expect(await pickedWay()).toBe("own_key");
  });

  it("two of their own: the package's order decides", async () => {
    await shareKey(POD_KEY);
    await connectOwnKey();
    signIn();
    expect(await pickedWay()).toBe("sign_in");
  });

  it("two shared ones and none of their own: the package's order decides", async () => {
    await shareKey(POD_KEY);
    await shareKey(POD_KEY_2);
    expect(await pickedWay()).toBe("pod_key");
  });

  it("a member with no connection of their own still gets the shared one", async () => {
    await shareKey(POD_KEY_2);
    expect(await pickedWay()).toBe("pod_key_2");
  });

  it("a pinned shared key stays pinned while their own sign-in is connected", async () => {
    await shareKey(POD_KEY);
    signIn();
    expect(await pickedWay({ authMethod: "pod_key" })).toBe("pod_key");
  });

  /** The registry row the pod keeps of a sign-in (`capability-nango-sync`). */
  async function registerSignIn(state = "connected"): Promise<void> {
    await sql(
      `insert into secrets (id, user_id, name, capability_id, account_hint, connection_state)
       values (gen_random_uuid(), $1, 'my desk', $2, 'conn-desk', $3)`,
      [OWNER, DESK_CAPABILITY, state]
    );
  }
  async function refused(): Promise<
    Awaited<ReturnType<typeof triggerProviderAction>>
  > {
    h.decision = "propose";
    const out = await triggerProviderAction({ ...CALL, provider: "desk" });
    expect(out.success, JSON.stringify(out)).toBe(false);
    expect(h.gated).toEqual([]);
    expect(h.proposals).toEqual([]);
    return out;
  }

  it("their own sign-in could not be read: refused, the shared key does not act", async () => {
    await shareKey(POD_KEY);
    await registerSignIn();
    h.brokerDown = true;
    const out = await refused();
    expect(out.status).toBe(503);
    expect(out.error).toContain("Could not list your connections");
  });

  it("the broker is down and they only ever had the shared key: it still runs", async () => {
    await shareKey(POD_KEY);
    h.brokerDown = true;
    expect(await pickedWay()).toBe("pod_key");
  });

  it("the broker is down and the registry cannot say: refused", async () => {
    await shareKey(POD_KEY);
    h.brokerDown = true;
    await sql(`update links set link_type = 'gone' where from_id = $1`, [
      deskId,
    ]);
    try {
      expect((await refused()).status).toBe(503);
    } finally {
      await sql(`update links set link_type = 'member_of' where from_id = $1`, [
        deskId,
      ]);
    }
  });

  it("the broker is down and nothing else is connected: the outage is said, not 'not connected'", async () => {
    h.brokerDown = true;
    const out = await refused();
    expect(out.status).toBe(503);
    expect(out.errorClass).not.toBe("no_connection");
  });

  it("their own sign-in has expired: asked to reconnect, nothing acts in its place", async () => {
    await shareKey(POD_KEY);
    await connectOwnKey();
    signIn();
    await registerSignIn("needs_reauth");
    const out = await refused();
    expect(out.status).toBe(424);
    expect(out.errorClass).toBe("auth");
    expect(out.error).toContain('"Your account" connection has expired');
    expect(out.connectWith?.map((w) => w.key)).toEqual(["sign_in"]);
  });

  it("an agent acting for the person uses the person's own, under the same gate", async () => {
    await shareKey(POD_KEY);
    signIn();
    expect(await pickedWay({ agentUserId: "agent-1" })).toBe("sign_in");
    expect(h.gated).toEqual([{ capabilityId: deskId }]);
    expect(h.proposals.at(-1)!.data.agentUserId).toBe("agent-1");
    expect(h.proxied).toEqual([]);
  });

  it("their verified GitHub comes first when connected, the shared key when not", async () => {
    await shareKey(HOST_POD_KEY);
    h.codeHost = "connected";
    expect(await pickedWay({ provider: "hosted" })).toBe("app");
    h.codeHost = "absent";
    expect(await pickedWay({ provider: "hosted" })).toBe("pod_key");
  });

  it("their GitHub could not be read: refused, the shared key does not act", async () => {
    await shareKey(HOST_POD_KEY);
    h.codeHost = "down";
    h.decision = "propose";
    const out = await triggerProviderAction({ ...CALL, provider: "hosted" });
    expect(out.success).toBe(false);
    expect(out.status).toBe(502);
    expect(h.proposals).toEqual([]);
  });
});

describe("an approval replays the way that was reviewed", () => {
  it("pinned to the token that is no longer connected: refused, never swapped for the App", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      authMethod: "token",
      alreadyApproved: true,
      sourceProposalId: "proposal-1",
    });
    expect(out.success).toBe(false);
    expect(out.status).toBe(424);
    expect(out.connectWith?.map((w) => w.key)).toEqual(["token"]);
    expect(h.proxied).toEqual([]);
  });

  it("pinned to the App: runs with the App even while the token is connected", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    await connectToken();
    const out = await triggerProviderAction({
      ...CALL,
      authMethod: "synap_app",
      alreadyApproved: true,
    });
    expect(out.success).toBe(true);
    expect(out.authMethod).toBe("synap_app");
    expect(h.gated).toEqual([]);
  });
});

describe("a way's own row is part of its anchor", () => {
  it("a call by the way's credentialRef is governed by the anchor, with that way pinned", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      provider: "nango://github",
    });
    expect(out.success).toBe(true);
    expect(out.authMethod).toBe("synap_app");
    expect(h.gated).toEqual([{ capabilityId: anchorId }]);
  });

  it("a call by the way's id is pinned to it: the token row is not swapped for the connected App", async () => {
    h.connections = [
      {
        provider: "github-app",
        connectionId: "conn-app",
        createdAt: new Date(),
      },
    ];
    const out = await triggerProviderAction({
      ...CALL,
      provider: wayIds.token!,
    });
    expect(out.status).toBe(424);
    expect(out.connectWith?.map((w) => w.key)).toEqual(["token"]);
  });
});

describe("a plain tool (one credentialRef) dispatches exactly as before", () => {
  it("runs on its own row, carries no way, and its proposal stores none", async () => {
    h.connections = [
      { provider: "gmail", connectionId: "conn-gmail", createdAt: new Date() },
    ];
    const ran = await triggerProviderAction({ ...CALL, provider: "gmail" });
    expect(ran.success).toBe(true);
    expect(ran.authMethod).toBeUndefined();
    expect(h.proxied).toEqual([
      { providerConfigKey: "gmail", connectionId: "conn-gmail" },
    ]);
    h.decision = "propose";
    await triggerProviderAction({ ...CALL, provider: "gmail" });
    expect(h.proposals[0]!.data.authMethod).toBeNull();
  });
});

describe("whose key a plain tool runs with", () => {
  const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";
  async function askWith(binding: string) {
    await sql(`delete from tools where name = 'company'`);
    await sql(
      `insert into tools (name, kind, created_by, executor, approved, credential_ref, auth_binding)
       values ('company', 'provider', $1, 'is-agent', true, $2, $3)`,
      [OWNER, `vault://${KEY}`, binding]
    );
    h.decision = "propose";
    return triggerProviderAction({ ...CALL, provider: "company" });
  }

  it.each(["static", "fixed"])("%s: the tool's own key", async (binding) => {
    const out = await askWith(binding);
    expect(out.proposed, JSON.stringify(out)).toBe(true);
  });

  it("a word this pod does not know is refused by name, never read as the default", async () => {
    const out = await askWith("team");
    expect(out.success).toBe(false);
    expect(out.status).toBe(400);
    expect(out.error).toContain('unknown auth binding "team"');
    expect(h.proposals).toEqual([]);
  });
});

/**
 * A run-time connection pick (a connection sync pinned to its account; a code
 * skill's `callProvider` carries the run's pick here since finding 2bec0cd5)
 * runs on the account it names when that is the person's own connection of
 * the called tool's capability, and is refused otherwise: never the newest
 * account in its place.
 */
describe("a run-time connection pick on a plain tool", () => {
  const GMAIL_CAPABILITY = "66666666-6666-4666-8666-666666666666";
  const OTHER_MEMBER = "77777777-7777-4777-8777-777777777777";
  const MY_SECOND = "88888888-8888-4888-8888-888888888881";
  const THEIRS = "88888888-8888-4888-8888-888888888882";

  beforeAll(async () => {
    const [gmail] = await sql<{ id: string }>(
      `select id from tools where name = 'gmail'`
    );
    await sql(
      `insert into links (from_type, from_id, link_type, to_type, to_id)
       values ('tool', $1, 'member_of', 'capability', $2)`,
      [gmail!.id, GMAIL_CAPABILITY]
    );
  });

  async function connectGmail(): Promise<void> {
    // The person's two Google accounts: the default (newest) and a second
    // one; and another member's account of the same capability.
    h.connections = [
      {
        provider: "gmail",
        connectionId: "conn-gmail-newest",
        createdAt: new Date(),
      },
      {
        provider: "gmail",
        connectionId: "conn-gmail-second",
        createdAt: new Date(Date.now() - 86_400_000),
      },
    ];
    await sql(
      `insert into secrets (id, user_id, name, capability_id, account_hint)
       values ($1, $2, 'my second gmail', $3, 'conn-gmail-second'),
              ($4, $5, 'their gmail', $3, 'conn-gmail-theirs')`,
      [MY_SECOND, OWNER, GMAIL_CAPABILITY, THEIRS, OTHER_MEMBER]
    );
    await sql(
      `insert into secrets (id, user_id, name, capability_id, account_hint, is_default)
       values (gen_random_uuid(), $1, 'my gmail', $2, 'conn-gmail-newest', true)`,
      [OWNER, GMAIL_CAPABILITY]
    );
  }
  const READ = { ...CALL, provider: "gmail", method: "GET", body: undefined };

  it("the person's own second account: the call runs on it, not on the newest", async () => {
    await connectGmail();
    const out = await triggerProviderAction({
      ...READ,
      connectionSelector: { connectionId: MY_SECOND },
    });
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(h.proxied).toEqual([
      { providerConfigKey: "gmail", connectionId: "conn-gmail-second" },
    ]);
  });

  it("another member's account: refused, nothing sent", async () => {
    await connectGmail();
    const out = await triggerProviderAction({
      ...READ,
      connectionSelector: { connectionId: THEIRS },
    });
    expect(out.success).toBe(false);
    expect(out.status).toBe(400);
    expect(out.error).toContain(
      `Connection "${THEIRS}" is not a valid connection`
    );
    expect(h.proxied).toEqual([]);
  });

  it("no pick: the default account (non-vacuity of the pick above)", async () => {
    await connectGmail();
    const out = await triggerProviderAction(READ);
    expect(out.success).toBe(true);
    expect(h.proxied).toEqual([
      { providerConfigKey: "gmail", connectionId: "conn-gmail-newest" },
    ]);
  });
});

describe("the rule's parts", () => {
  it("the verb catalog carries a verb's ways on the ONE tool they name only", () => {
    const [onGithub] = deriveToolVerbs(
      "github",
      [GITHUB_SKILLS[1]] as never,
      "propose"
    );
    expect(onGithub!.methods).toEqual(["token"]);
    const [elsewhere] = deriveToolVerbs(
      "other",
      [
        {
          name: "two_tools",
          requires: ["github", "other"],
          providerSpec: { tool: "github" },
          methods: ["token"],
        },
      ] as never,
      "propose"
    );
    expect(elsewhere!.methods).toBeUndefined();
    const [plain] = deriveToolVerbs(
      "github",
      [GITHUB_SKILLS[0]] as never,
      "propose"
    );
    expect("methods" in plain!).toBe(false);
  });

  it("an untagged credential serves the one way of its kind, and none when two share it", () => {
    const way = (key: string, credentialRef: string) =>
      ({ authMethod: key, credentialRef }) as WayRow;
    const app = way("synap_app", "nango://github");
    const token = way("token", "vault://t");
    const ownApp = way("own_app", "vault://k");
    const key = {
      authMethod: null,
      accountHint: null,
      providerIntegrationId: null,
    };
    expect(secretServesWay(key, "token", [app, token])).toBe(true);
    expect(secretServesWay(key, "synap_app", [app, token])).toBe(false);
    expect(secretServesWay(key, "token", [app, token, ownApp])).toBe(false);
    expect(
      secretServesWay({ ...key, authMethod: "own_app" }, "own_app", [
        app,
        token,
        ownApp,
      ])
    ).toBe(true);
  });
});
