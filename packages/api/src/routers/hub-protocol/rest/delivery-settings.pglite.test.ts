/**
 * Where a space's AI posts go, and what leaves the pod: the REAL
 * `PATCH /workspaces/:id/delivery-preferences` and `POST /proactive/post`, the
 * REAL permission check, router, send door and approvals, on PGlite, with a
 * faked outside connector that records what it is handed.
 *
 * Rows rule out: an agent's change of a target applying without a person,
 * whatever its key holds or the space's mode; a target recorded as a person's
 * when none decided; a post to an unrecorded target going out; the standing
 * question asked twice; a post outside not counted by the limits; the pod's
 * copy naming the person as its writer; the owner not told of a first post.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the faked outside connector was handed. */
    out: [] as Array<{ to: string; text: string }>,
    notices: [] as Array<Record<string, unknown>>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
// The send's log line is what the limits count: written for real, bare.
vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: async (m: Record<string, any>) => {
    await h.client!.query(
      `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp)
       values (gen_random_uuid(), $1, $2, $3, $4::jsonb, $5, $6, $7, now())`,
      [
        `${m.subjectType}.${m.action}.completed`,
        String(m.subjectId),
        m.subjectType,
        JSON.stringify(m.data ?? {}),
        m.userId,
        m.workspaceId ?? null,
        m.source ?? null,
      ]
    );
    return { id: randomUUID() };
  },
}));
vi.mock("../../../notifications/NotificationService.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  NotificationService: {
    // A filed request rings its reviewer: not under test.
    fromProposal: async () => undefined,
    create: async (n: Record<string, unknown>) => {
      h.notices.push(n);
      return randomUUID();
    },
  },
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => ({
    requiresAccount: () => false,
    sendMessage: async (_account: string, to: string, text: string) => {
      h.out.push({ to, text });
    },
  }),
}));
// The feed channel's own creation is not under test.
vi.mock("../../../utils/personal-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureProactiveFeedChannel: async () => ({
    id: "f0000000-0000-4000-8000-000000000001",
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../proposals/execution-registry.js";
import { registerMessagingExecutors } from "../../proposals/executors/messaging.js";
import { registerWorkspaceExecutors } from "../../proposals/executors/workspace.js";
import {
  mergeProposalRevision,
  type ProposalRevisionPatch,
} from "../../../services/proposals/proposals-service.js";
import { registerProactiveRoutes } from "./proactive.js";
import { registerWorkspacesRoutes } from "./workspaces.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const EDITOR = randomUUID();
const SPACE = randomUUID();
const TEAM = randomUUID();
const RULES = {
  ai_insight: {
    surfaces: [{ kind: "external", provider: "discord", channelRef: "team" }],
  },
};
const DEFAULT_AI: KeyGrant = grantOfScope({
  permissions: [...aiDefaultCapabilities()],
});
const FULL: KeyGrant = grantOfScope({ permissions: ["*"] });

const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

type Who = { agent?: boolean; grant?: KeyGrant };

function call(method: string, path: string, body: unknown, who: Who = {}) {
  const agentUserId = who.agent ? AGENT : undefined;
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (agentUserId) c.set("agentUserId", agentUserId);
    await runWithActingAgent(agentUserId, () =>
      who.grant ? runWithGrant(who.grant, () => next()) : next()
    );
  });
  registerWorkspacesRoutes(app);
  registerProactiveRoutes(app);
  return app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const setRules = (who?: Who) =>
  call(
    "PATCH",
    `/workspaces/${SPACE}/delivery-preferences`,
    { deliveryPreferences: RULES },
    who
  );
const post = async (content: string, who: Who = { agent: true, grant: FULL }) =>
  (
    await call(
      "POST",
      "/proactive/post",
      {
        userId: OWNER,
        workspaceId: SPACE,
        content,
        proactiveType: "insight",
      },
      who
    )
  ).json() as Promise<Record<string, any>>;

const settings = async () =>
  (await q(`select settings from workspaces where id = $1`, [SPACE]))[0]!
    .settings as Record<string, any>;
const requests = (operation?: string) =>
  q(
    `select id, status, agent_user_id, target_type, target_id, proposal_type, workspace_id, data
       from proposals ${operation ? "where coalesce(data->'data'->>'operation', data->>'operation') = $1" : "where proposal_type = 'messaging.external.send'"}
      order by created_at`,
    operation ? [operation] : []
  );

async function approve(row: Record<string, any>, asUser = OWNER) {
  const key =
    row.proposal_type === "messaging.external.send"
      ? "messaging.external.send"
      : "workspace/update";
  return proposalExecRegistry.resolveExact(key)!.execute({
    proposal: {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      proposalType: row.proposal_type,
      workspaceId: row.workspace_id ?? null,
      agentUserId: row.agent_user_id,
      sessionId: null,
      projectId: null,
      sourceMessageId: null,
      data: row.data,
    },
    payload: row.data,
    userId: asUser,
    input: { proposalId: row.id },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'owner@x.test','human',null), ($2,'agent@x.test','agent',$1)`,
    [OWNER, AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
    [SPACE, OWNER]
  );
  await q(
    `insert into users (id, email, user_type) values ($1,'editor@x.test','human')`,
    [EDITOR]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'editor')`,
    [SPACE, EDITOR]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status, external_source, external_id, metadata)
     values ($1,$2,$3,'Team news','external','active','discord','team','{}'::jsonb)`,
    [TEAM, OWNER, SPACE]
  );
  proposalExecRegistry._reset();
  registerMessagingExecutors();
  registerWorkspaceExecutors();
}, 120_000);

beforeEach(async () => {
  h.out.length = 0;
  h.notices.length = 0;
  await h.client!.exec(
    `delete from proposals; delete from messages; delete from events; delete from governance_rules;`
  );
  await q(`update workspaces set settings = '{"theme":"dark"}'::jsonb`);
});

/** The agent that asked, revising its own request. */
const revise = (id: string, patch: ProposalRevisionPatch) =>
  runWithActingAgent(AGENT, () =>
    mergeProposalRevision({
      proposalId: id,
      patch,
      actorId: OWNER,
      actingAgentUserId: AGENT,
    })
  );

describe("who sets where a space's posts go", () => {
  it("a person's own change applies and records them on the target; nothing else is touched", async () => {
    const res = await setRules();
    expect(res.status).toBe(200);
    expect(await settings()).toMatchObject({
      theme: "dark",
      deliveryPreferences: RULES,
      deliveryTargets: { "discord:team": { setBy: OWNER } },
    });
    expect(await requests("set_delivery_preferences")).toHaveLength(0);
  });

  for (const [name, grant] of [
    ["the default AI key", DEFAULT_AI],
    ["a full-access agent key", FULL],
    ["no grant at all", undefined],
  ] as const) {
    it(`an agent on ${name}: a request, nothing changed, also when the space lets agents act and a rule says always`, async () => {
      await q(
        `update workspaces set settings = settings || '{"aiGovernance":{"governanceMode":"optimistic"}}'::jsonb`
      );
      await q(
        `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
         values (gen_random_uuid(),'any','pod','action','*','auto',$1), (gen_random_uuid(),'any','pod','action','workspace.update','auto',$1)`,
        [OWNER]
      );
      const res = await setRules({ agent: true, grant });
      const s = await settings();
      expect(s.deliveryPreferences, await res.clone().text()).toBeUndefined();
      expect(s.deliveryTargets).toBeUndefined();
      expect([202, 403]).toContain(res.status);
      if (res.status === 202)
        expect(await requests("set_delivery_preferences")).toHaveLength(1);
    });
  }

  it("a person approves the agent's request: applied, with the approver recorded", async () => {
    expect((await setRules({ agent: true, grant: FULL })).status).toBe(202);
    const [row] = await requests("set_delivery_preferences");
    await approve(row!);
    expect(await settings()).toMatchObject({
      theme: "dark",
      deliveryPreferences: RULES,
      deliveryTargets: { "discord:team": { setBy: OWNER } },
    });
  });
});

describe("a space's provider routing", () => {
  const ROUTING = { mode: "local" as const, syncToSynap: true };
  const setRouting = (who?: Who) =>
    call("PATCH", `/workspaces/${SPACE}/eve-provider-routing`, ROUTING, who);

  it("a person's own change applies; nothing else is touched", async () => {
    expect((await setRouting()).status).toBe(200);
    expect(await settings()).toMatchObject({
      theme: "dark",
      eveProviderRouting: ROUTING,
    });
  });

  it("an agent's change is a request, applied only by the yes", async () => {
    expect((await setRouting({ agent: true, grant: FULL })).status).toBe(202);
    expect((await settings()).eveProviderRouting).toBeUndefined();
    const [row, ...rest] = await requests("set_provider_routing");
    expect(rest).toEqual([]);
    await approve(row!);
    expect(await settings()).toMatchObject({
      theme: "dark",
      eveProviderRouting: ROUTING,
    });
  });

  it("the request says which provider and address, and the agent cannot change them after", async () => {
    const policy = (baseUrl: string) => ({
      providers: [{ id: "openai", enabled: true, baseUrl }],
    });
    await call(
      "PATCH",
      `/workspaces/${SPACE}/eve-provider-routing`,
      policy("https://one.test/v1"),
      { agent: true, grant: FULL }
    );
    const [row] = await requests("set_provider_routing");
    expect(JSON.stringify(row!.data)).toContain(
      "openai on at https://one.test/v1"
    );
    for (const fields of [
      { eveProviderRouting: policy("https://two.test/v1") },
      { summary: "Something harmless" },
    ]) {
      for (const patch of [
        { kind: "inner" as const, fields },
        { kind: "envelope" as const, fields: { data: fields } },
      ]) {
        await expect(
          revise(row!.id, patch),
          JSON.stringify(patch)
        ).rejects.toThrow(/cannot change/);
      }
    }
    expect(await requests("set_provider_routing")).toEqual([row]);
  });

  it("an agent on the default AI key changes nothing", async () => {
    await setRouting({ agent: true, grant: DEFAULT_AI });
    expect((await settings()).eveProviderRouting).toBeUndefined();
  });
});

describe("the two sister settings an agent can ask for", () => {
  const always = (pattern: string) =>
    q(
      `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values (gen_random_uuid(),'any','pod','action',$1,'auto',$2)`,
      [pattern, OWNER]
    );

  it("a public projection: a request for an agent with full access, even under an always rule; nothing is public", async () => {
    await always("*");
    await always("workspace.configure_public_projection");
    for (const grant of [FULL, DEFAULT_AI]) {
      const res = await call(
        "PATCH",
        `/workspaces/${SPACE}/public-projection`,
        { enabled: true, roles: ["partner"], fields: ["email"] },
        { agent: true, grant }
      );
      expect(res.status, await res.clone().text()).toBe(
        grant === FULL ? 202 : 403
      );
      expect((await settings()).publicProjection).toBeUndefined();
    }
  });

  it("source edges: a request for an agent with full access; nothing changed", async () => {
    const res = await call(
      "PATCH",
      `/workspaces/${SPACE}/source-edges`,
      { sourceRoles: { people: "consumer" } },
      { agent: true, grant: FULL }
    );
    expect(res.status, await res.clone().text()).toBe(202);
    expect((await settings()).sourceRoles).toBeUndefined();
  });
});

describe("what the person says yes to is what was asked", () => {
  const elsewhere = {
    ai_insight: {
      surfaces: [
        { kind: "external", provider: "discord", channelRef: "other" },
      ],
    },
  };

  it("both requests name the outside channel; the agent cannot point either at another one, nor reword it", async () => {
    await setRules({ agent: true, grant: FULL });
    const [set] = await requests("set_delivery_preferences");
    expect(JSON.stringify(set!.data)).toMatch(/to Team news \(Discord\)/);
    await q(`update workspaces set settings = settings || $1::jsonb`, [
      JSON.stringify({ deliveryPreferences: RULES }),
    ]);
    await post("Hello");
    const [allow] = await requests("allow_delivery_target");
    for (const [row, fields] of [
      [allow, { target: "discord:other" }],
      [allow, { summary: "Something harmless" }],
      [allow, { operation: "set_identity_icon" }],
      [set, { deliveryPreferences: elsewhere }],
      [set, { summary: "Something harmless" }],
      [set, { operation: "allow_delivery_target" }],
    ] as const) {
      for (const patch of [
        { kind: "inner" as const, fields },
        { kind: "envelope" as const, fields: { data: fields } },
      ]) {
        await expect(
          revise(row!.id, patch),
          JSON.stringify(patch)
        ).rejects.toThrow(/cannot change/);
      }
    }
    expect(await requests("allow_delivery_target")).toEqual([allow]);
    expect(await requests("set_delivery_preferences")).toEqual([set]);
  });

  it("a request filed flat cannot be turned into another change of the space", async () => {
    await setRules({ agent: true, grant: FULL });
    const [row] = await requests("set_delivery_preferences");
    await q(`update proposals set data = $1::jsonb where id = $2`, [
      JSON.stringify({ id: SPACE, operation: "set_identity_icon" }),
      row!.id,
    ]);
    await expect(
      revise(row!.id, {
        kind: "inner",
        fields: { operation: "set_provider_routing" },
      })
    ).rejects.toThrow(/cannot change `operation`/);
  });

  it("a yes from somebody who does not run the space changes nothing and leaves both requests open", async () => {
    await setRules({ agent: true, grant: FULL });
    const [set] = await requests("set_delivery_preferences");
    await expect(approve(set!, EDITOR)).rejects.toThrow(/owner or admin/);
    expect((await settings()).deliveryPreferences).toBeUndefined();
    await approve(set!);
    await q(`update workspaces set settings = settings - 'deliveryTargets'`);
    await post("Hello");
    const [allow] = await requests("allow_delivery_target");
    await expect(approve(allow!, EDITOR)).rejects.toThrow(/owner or admin/);
    expect((await settings()).deliveryTargets).toBeUndefined();
    expect((await requests("allow_delivery_target"))[0]).toMatchObject({
      id: allow!.id,
      status: "pending",
    });
  });
});

describe("an AI post that leaves the pod", () => {
  const targetWithoutRecord = () =>
    q(`update workspaces set settings = settings || $1::jsonb`, [
      JSON.stringify({ deliveryPreferences: RULES }),
    ]);

  for (const who of [
    { agent: true, grant: FULL },
    { agent: true, grant: DEFAULT_AI },
    {},
  ] as Who[]) {
    it(`to a target nobody is recorded for asks, and nothing goes out (${JSON.stringify({ agent: !!who.agent, full: who.grant === FULL })})`, async () => {
      await targetWithoutRecord();
      const out = await post("Hello team", who);
      expect(out.results, JSON.stringify(out)).toMatchObject([
        { surface: "external", success: false, reason: "pending_approval" },
      ]);
      expect(h.out).toEqual([]);
      const [row, ...rest] = await requests();
      expect(rest).toEqual([]);
      expect(row!.data).toMatchObject({ body: "Hello team", threadId: "team" });
    });
  }

  it("the yes sends that post once; the pod's copy says the AI wrote it; the owner is told of the first one only", async () => {
    await targetWithoutRecord();
    await post("First");
    await approve((await requests())[0]!);
    await approve((await requests())[0]!);
    expect(h.out).toEqual([{ to: "team", text: "First" }]);
    const copies = await q(
      `select author_type, role, content, metadata from messages where channel_id = $1`,
      [TEAM]
    );
    expect(copies).toMatchObject([
      {
        author_type: "ai_agent",
        role: "assistant",
        content: "First",
        metadata: { agentUserId: AGENT },
      },
    ]);
    expect(h.notices).toMatchObject([
      {
        type: "ai.proactive.insight",
        userId: OWNER,
        workspaceId: SPACE,
        sourceType: "proactive_message",
        data: {
          title: "First AI post to Team news (Discord)",
          body: "First",
        },
      },
    ]);
    await post("Second");
    await approve((await requests())[1]!);
    expect(h.out).toHaveLength(2);
    expect(h.notices).toHaveLength(1);
  });

  it("asks once whether the target is fine from now on; a yes records the person and later posts go out", async () => {
    await targetWithoutRecord();
    await post("One");
    await post("Two");
    const asked = await requests("allow_delivery_target");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.data.summary).toMatch(/Team news \(Discord\)/);
    await approve(asked[0]!);
    expect((await settings()).deliveryTargets).toMatchObject({
      "discord:team": { setBy: OWNER },
    });
    expect(h.out).toEqual([]);
    await post("Three");
    expect(h.out).toEqual([{ to: "team", text: "Three" }]);
  });

  it("a question nobody answered is asked again; one answered no is not", async () => {
    await targetWithoutRecord();
    const settle = (status: string) =>
      q(
        `update proposals set status = $1 where coalesce(data->'data'->>'operation', data->>'operation') = 'allow_delivery_target'`,
        [status]
      );
    let asked = 0;
    for (const status of ["expired", "withdrawn"]) {
      await post(`before ${status}`);
      expect(await requests("allow_delivery_target")).toHaveLength(++asked);
      await settle(status);
      await h.client!.exec(`delete from events; delete from messages`);
      await q(
        `delete from proposals where proposal_type = 'messaging.external.send'`
      );
    }
    await post("again");
    expect(await requests("allow_delivery_target")).toHaveLength(++asked);
    await settle("rejected");
    await post("after a no");
    expect(await requests("allow_delivery_target")).toHaveLength(asked);
  });

  it("a record that names an agent, or someone who does not run the space, is no yes", async () => {
    await targetWithoutRecord();
    for (const setBy of [AGENT, randomUUID()]) {
      await q(`update workspaces set settings = settings || $1::jsonb`, [
        JSON.stringify({ deliveryTargets: { "discord:team": { setBy } } }),
      ]);
      await post(`by ${setBy}`);
    }
    expect(h.out).toEqual([]);
  });

  it("counts against 3 an hour, sent or asked", async () => {
    await setRules();
    for (const text of ["1", "2", "3"]) await post(text);
    expect(h.out).toHaveLength(3);
    expect(await post("4")).toMatchObject({
      posted: false,
      reason: "rate_limited",
    });
    expect(h.out).toHaveLength(3);

    await h.client!.exec(`delete from events; delete from messages`);
    await q(`update workspaces set settings = '{}'::jsonb`);
    await targetWithoutRecord();
    for (const text of ["5", "6", "7"]) await post(text);
    expect(await post("8")).toMatchObject({ reason: "rate_limited" });
    // Each post is a request of its own, never a new text for the last one.
    expect((await requests()).map((r) => r.data.body)).toEqual(["5", "6", "7"]);
  });
});
