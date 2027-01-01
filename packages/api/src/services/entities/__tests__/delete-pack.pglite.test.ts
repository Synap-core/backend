/**
 * MANY RECORDS REMOVED WITH ONE APPROVAL (`entity/delete_pack`), end to end on
 * PGlite with every @synap/database table: `synap_delete_entity {entityIds}` →
 * the real hub door → the REAL gate → one pending request → the real approve
 * door (`applyProposalApproval`) → the approval job → the real executor → the
 * real `proposals.revert`.
 *
 * Rows, each ruling out a wrong outcome:
 *  - filing: ONE pending request, nothing removed, and what cannot be asked
 *    for (gone, somebody else's, a space where the person may not delete) is
 *    left out with a count;
 *  - approval: a record a PERSON changed since (itself, its body, a role, a
 *    link) stays; one a sync or an agent changed goes; one left out stays; one
 *    gone meanwhile is counted;
 *  - one act: no fact is owed per record, one search job per record;
 *  - an approval that stops midway, approved again, finishes the rest, and
 *    undo still puts ALL of it back;
 *  - undo is one act, and leaves alone what somebody removed again since;
 *  - 6,400 records are one request and one approval.
 *
 * NOT covered: `db.transaction` is a pass-through here (PGlite has one
 * connection), so a chunk's all-or-nothing is Postgres's word, not this
 * file's; presence (a deletion asks for it) has its own suites.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    jobs: [] as Array<{ queue: string; data: Record<string, unknown> }>,
    /** Runs before each search job: something else happening mid-run. */
    onJob: null as null | (() => Promise<void>),
    audits: [] as Array<Record<string, unknown>>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // ONE connection: a body that reads through the global `db` inside its
        // transaction would wait on itself (a pool gives production a second).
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
  getBoss: () => ({
    send: async (queue: string, data: Record<string, unknown>) => {
      h.jobs.push({ queue, data });
      if (queue === "search-index") await h.onJob?.();
      return globalThis.crypto.randomUUID();
    },
  }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return null;
  }),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertPresenceForApproval: vi.fn(async () => null),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  DELETE_PACK_MAX_ITEMS,
  UPDATE_PACK_SCHEMA,
  readDeletePack,
} from "@synap-core/types/proposals/item-pack";
import { entityHandlers } from "../../../routers/mcp/handlers/entity.js";
import {
  createHubProtocolCaller,
  type McpToolContext,
} from "../../../routers/mcp/handlers/shared.js";
import { proposalsRouter } from "../../../routers/proposals.js";
import { signalsRouter } from "../../../routers/signals.js";
import {
  applyProposalApproval,
  completeProposalApproval,
} from "../../../routers/proposals/apply-approval.js";
import { registerEntitiesRoutes } from "../../../routers/hub-protocol/rest/entities.js";
import { grantOfScope, runWithGrant } from "@synap/database";
import { updateEntities } from "../update-entities.js";
import { runAutoApplyJob } from "../../proposals/auto-apply-failed.js";
import { runApprovalJob } from "../../proposals/approval-runs.js";
import { revertableForRow } from "../../../routers/proposals/revert.js";
import { recordGate } from "../../proposals/record-gate.js";
import type { Context } from "../../../context.js";

const OWNER = randomUUID();
const OTHER = randomUUID();
const AGENT = randomUUID();
let KIND = "";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** `count` records of one owner, titled in order. */
async function seed(
  count: number,
  opts: { owner?: string; space?: string | null; kind?: string } = {}
): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID());
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     select r.id, $2, $3::uuid, $4::uuid, 'note', 'Record ' || r.n, '{}'::jsonb
     from unnest($1::uuid[]) with ordinality as r(id, n)`,
    [ids, opts.owner ?? OWNER, opts.space ?? null, opts.kind ?? KIND]
  );
  return ids;
}
/** Which of `ids` are removed, in their order. */
async function removedOf(ids: readonly string[]): Promise<string[]> {
  const { rows } = await q<{ id: string }>(
    `select id from entities where id = any($1::uuid[]) and deleted_at is not null`,
    [ids]
  );
  const gone = new Set(rows.map((r) => r.id));
  return ids.filter((id) => gone.has(id));
}
/** A completed write on `subjectId`, after whatever was filed before it. */
async function changed(
  subjectType: string,
  subjectId: string,
  by: "person" | "agent" | "sync"
): Promise<void> {
  await q(
    `insert into events (id, type, subject_type, subject_id, data, user_id, is_agent, agent_user_id, source, timestamp)
     values (gen_random_uuid(), $1, $2, $3, '{}'::jsonb, $4, $5, $6, $7, now() + interval '1 second')`,
    [
      `${subjectType}.update.completed`,
      subjectType,
      subjectId,
      OWNER,
      by === "agent",
      by === "agent" ? AGENT : null,
      by === "sync" ? "sync" : "api",
    ]
  );
}

type Filed = {
  status: string;
  proposalId: string;
  count: number;
  leftOut: Array<{ reason: string; count: number; ids: string[] }>;
};
/** The tool as the MCP adapter calls it. */
async function ask(entityIds: string[]): Promise<Filed> {
  const scopes = ["mcp.read", "mcp.write"];
  const lensCaller = await createHubProtocolCaller(OWNER, scopes, AGENT);
  const result = await entityHandlers.synap_delete_entity!({
    toolName: "synap_delete_entity",
    args: { entityIds, reasoning: "The list was taken out of its source" },
    userId: OWNER,
    agentUserId: AGENT,
    apiKeyScopes: scopes,
    lensCaller,
    caller: lensCaller,
  } as unknown as McpToolContext);
  const text = (result.content as Array<{ text?: string }>)
    .map((c) => c.text ?? "")
    .join("");
  expect(result.isError, text).not.toBe(true);
  return JSON.parse(text) as Filed;
}

async function proposalRow(id: string) {
  const row = await (
    h.db as typeof import("@synap/database").db
  ).query.proposals.findFirst({ where: (p, { eq }) => eq(p.id, id) });
  return row!;
}
const approve = async (id: string) =>
  applyProposalApproval({
    proposal: await proposalRow(id),
    userId: OWNER,
    input: { proposalId: id },
    ctx: {
      db: h.db,
      authenticated: true,
      userId: OWNER,
    } as unknown as Context,
    background: true,
  });
const person = () =>
  proposalsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: OWNER,
    workspaceId: null,
  } as unknown as Context);
async function lastRun(proposalId: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select * from proposal_apply_runs where proposal_id = $1 order by created_at desc limit 1`,
    [proposalId]
  );
  return rows[0]!;
}
const searchJobs = (operation: string) =>
  h.jobs
    .filter((j) => j.queue === "search-index" && j.data.operation === operation)
    .map((j) => j.data.documentId as string);
/** What approving did to each named record: `<outcome>[:<reason>]`. */
async function outcomesOf(
  proposalId: string,
  named: Record<string, string>
): Promise<Record<string, string>> {
  const { outcomes } = (await proposalRow(proposalId)).data as unknown as {
    outcomes: Record<string, { outcome: string; reason?: string }>;
  };
  return Object.fromEntries(
    Object.entries(named).map(([name, id]) => [
      name,
      [outcomes[id]?.outcome, outcomes[id]?.reason].filter(Boolean).join(":"),
    ])
  );
}
async function entityFactsOwed(): Promise<number> {
  const { rows } = await q<{ n: number }>(
    `select count(*)::int as n from event_outbox where payload->>'subjectType' = 'entity'`
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human'), ($2, 'other@x.test', 'human')`,
    [OWNER, OTHER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  const { rows } = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb) returning id`
  );
  KIND = rows[0]!.id;
}, 120_000);

beforeEach(() => {
  h.onJob = null;
  h.jobs.length = 0;
  h.audits.length = 0;
});
// The agent's pending cap (10) is another suite's.
afterEach(async () => {
  await q(`update proposals set status = 'rejected' where status = 'pending'`);
});

describe("asking: one request, nothing removed", () => {
  it("files ONE pending request over the records it may ask for, and counts what it left out", async () => {
    const mine = await seed(3);
    const gone = (await seed(1))[0]!;
    await q(`update entities set deleted_at = now() where id = $1`, [gone]);
    const theirs = (await seed(1, { owner: OTHER }))[0]!;
    const never = randomUUID();
    // A space the person only reads in: visible, not theirs to delete.
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Shared', $2)`,
      [space, OTHER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
      [space, OWNER]
    );
    const readOnly = (await seed(1, { owner: OTHER, space }))[0]!;

    const filed = await ask([...mine, mine[0]!, gone, theirs, never, readOnly]);

    expect(filed).toMatchObject({ status: "proposed", count: 3 });
    const why = JSON.stringify(filed.leftOut);
    expect(
      filed.leftOut.reduce((n, l) => n + l.count, 0),
      why
    ).toBe(4);
    expect(
      filed.leftOut.find((l) => /role/.test(l.reason))?.ids,
      `the record they may only read is named as such: ${why}`
    ).toEqual([readOnly]);
    const { rows } = await q<Record<string, unknown>>(
      `select status, agent_user_id, target_type, proposal_type from proposals where status = 'pending'`
    );
    expect(rows).toEqual([
      {
        status: "pending",
        agent_user_id: AGENT,
        target_type: "entity",
        proposal_type: "delete_pack",
      },
    ]);
    expect(
      readDeletePack((await proposalRow(filed.proposalId)).data)
    ).toMatchObject({
      total: 3,
      // Each kind with its own display name: what the review calls it.
      kinds: [{ kind: "note", count: 3, name: "Note" }],
      items: mine.map((ref, i) => ({
        ref,
        kind: "note",
        name: `Record ${i + 1}`,
      })),
    });
    expect(await removedOf(mine)).toEqual([]);
  });

  it("counts the spaces it spans, and what a connected source still syncs", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Studio', $2)`,
      [space, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
      [space, OWNER]
    );
    const inSpace = await seed(3, { space });
    const loose = await seed(1);
    const link = (id: string, connection: string, status = "active") =>
      q(
        `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id, status)
         values (gen_random_uuid(), $1, 'github', $2, $3, $4)`,
        [id, randomUUID(), connection, status]
      );
    // The one connection that is not personal: its source may be named.
    const podWide = randomUUID();
    await q(
      `insert into secrets (id, user_id, name, type, is_pod_wide) values ($1, $2, 'k', 'api_key', true)`,
      [podWide, OWNER]
    );
    await link(inSpace[0]!, podWide);
    // The same record through a second person's connection: still one record.
    await link(inSpace[0]!, "connection-b");
    await link(inSpace[1]!, "direct-import");
    await link(inSpace[2]!, podWide, "disconnected");

    const spanning = await ask([...inSpace, ...loose]);
    expect(
      readDeletePack((await proposalRow(spanning.proposalId)).data)
    ).toMatchObject({
      spaces: [
        { id: space, count: 3 },
        { id: null, count: 1 },
      ],
      synced: { count: 1, providers: ["github"] },
    });

    const plain = await ask(loose);
    expect(
      readDeletePack((await proposalRow(plain.proposalId)).data)
    ).toMatchObject({ spaces: [], synced: null });
  });

  it("what the default Admin row answers for deleting decides what an admin's AI may ask to remove", async () => {
    // A space somebody else owns, where the person is an admin.
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Partners', $2)`,
      [space, OTHER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'admin')`,
      [space, OWNER]
    );
    const admins = (await seed(1, { owner: OTHER, space }))[0]!;
    // CONTROL: a record of their own in no space is always theirs to ask for.
    const loose = (await seed(1))[0]!;
    const adminRowSays = async (said: string | null) => {
      await q(`delete from grant_roles where system_key = 'admin'`);
      await q(
        `insert into grant_roles (scope, name, permissions, for_people, system_key, base, acts, came_from)
         values ('pod', 'Admin', array['*'], true, 'admin', 'admin', $1::jsonb, 'system')`,
        [JSON.stringify(said ? { "record.delete": said } : {})]
      );
    };
    const notTheirs = (filed: Filed) =>
      filed.leftOut.find((l) => /role/.test(l.reason))?.ids ?? [];

    try {
      // The default row asks first: an AI asks only for what its person may
      // do alone, so the record is left out.
      await adminRowSays(null);
      const asking = await ask([admins, loose]);
      expect(asking).toMatchObject({ status: "proposed", count: 1 });
      expect(notTheirs(asking)).toEqual([admins]);

      // The pod edits the Admin row: an admin deletes without asking. The
      // same request now holds the record.
      await adminRowSays("goes_ahead");
      const goes = await ask([admins, loose]);
      expect(goes).toMatchObject({ status: "proposed", count: 2 });
      expect(notTheirs(goes)).toEqual([]);
    } finally {
      await q(`delete from grant_roles where system_key = 'admin'`);
    }
  });

  it("still warns that a source syncs a record, naming no source of a personal connection", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Team', $2)`,
      [space, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [OTHER, "viewer"],
    ] as const) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
        [space, user, role]
      );
    }
    const personal = async (owner: string, provider: string) => {
      const connection = randomUUID();
      await q(
        `insert into secrets (id, user_id, name, type) values ($1, $2, 'k', 'api_key')`,
        [connection, owner]
      );
      const [record] = await seed(1, { space });
      await q(
        `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id, status)
         values (gen_random_uuid(), $1, $2, 'ext', $3, 'active')`,
        [record, provider, connection]
      );
      return record!;
    };
    // Whoever files it, the request is read by whoever decides it: a personal
    // connection is never named in it.
    for (const owner of [OTHER, OWNER]) {
      const filed = await ask([await personal(owner, "notion")]);
      const pack = readDeletePack((await proposalRow(filed.proposalId)).data);
      expect(pack).toMatchObject({ synced: { count: 1, providers: [] } });
      expect(JSON.stringify(pack)).not.toContain("notion");
    }
  });

  it("files nothing when no record can be asked for", async () => {
    const filed = await ask([randomUUID()]);
    expect(filed).toMatchObject({ status: "nothing_to_remove", count: 0 });
    const { rows } = await q(
      `select id from proposals where status = 'pending'`
    );
    expect(rows).toEqual([]);
  });
});

describe("asking: a team role answers at the record's own projects", () => {
  const migration = (file: string) =>
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        `../../../../../database/migrations/${file}`
      ),
      "utf8"
    );

  it("leaves out the record filed in a project whose seat never deletes, and files its sibling of the same kind and space", async () => {
    await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
    await h.client!.exec(migration("0597_team_roles.sql"));
    const space = randomUUID();
    const project = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Roles space', $2)`,
      [space, OTHER]
    );
    // Their role in the space deletes without asking, so removing there is
    // theirs to ask for (`removalRule`). Not its owner: an owner is never
    // limited, on a project either. Their role on P limits P's records.
    const { rows: remover } = await q<{ id: string }>(
      `insert into grant_roles (name, permissions, for_people, base, acts, came_from)
       values ('Remover', array['entity.*.read','entity.*.create','entity.*.update','entity.*.delete'], true, 'editor', '{"record.delete":"goes_ahead"}'::jsonb, 'person') returning id`
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, 'editor', $3)`,
      [space, OWNER, remover[0]!.id]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name, slug, status) values ($1, $2, $3, 'P', $4, 'active')`,
      [project, OTHER, space, `p-${project}`]
    );
    const { rows } = await q<{ id: string }>(
      `insert into grant_roles (name, permissions, for_people, base, acts, came_from)
       values ('Keeper', $1::text[], true, 'editor', '{"record.delete":"never"}'::jsonb, 'person') returning id`,
      [
        [
          "entity.*.read",
          "entity.*.create",
          "entity.*.update",
          "entity.*.delete",
        ],
      ]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, 'editor', $3)`,
      [project, OWNER, rows[0]!.id]
    );
    const [a] = await seed(1, { space });
    const [b] = await seed(1, { space });
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values (gen_random_uuid(), $1, $2, $3, $4, 'belongs_to_project')`,
      [OWNER, space, b, project]
    );

    // A (no project) comes FIRST: a verdict cached per space and kind alone
    // would answer for B with A's.
    const filed = await ask([a!, b!]);

    const why = JSON.stringify(filed.leftOut);
    expect(filed, why).toMatchObject({ status: "proposed", count: 1 });
    expect(filed.leftOut, why).toHaveLength(1);
    expect(filed.leftOut[0]!.ids, why).toEqual([b]);
    expect(filed.leftOut[0]!.reason, why).toMatch(/role/i);
    expect(
      readDeletePack((await proposalRow(filed.proposalId)).data)
    ).toMatchObject({ total: 1, items: [{ ref: a }] });
    expect(await removedOf([a!, b!])).toEqual([]);
  });
});

describe("the Hub route, POST /entities/batch-delete", () => {
  /** The route behind a stub of what the hub auth middleware sets. */
  function post(
    body: Record<string, unknown>,
    as: { userId?: string | null; scopes?: string[]; agentUserId?: string } = {}
  ) {
    const app = new OpenAPIHono();
    app.use("*", async (c, next) => {
      const set = c.set as unknown as (key: string, value: unknown) => void;
      if (as.userId !== null) set("userId", as.userId ?? OWNER);
      set("scopes", as.scopes ?? ["hub-protocol.read", "hub-protocol.write"]);
      if (as.agentUserId) set("agentUserId", as.agentUserId);
      await next();
    });
    registerEntitiesRoutes(app as never);
    return app.request("/entities/batch-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  const waiting = async () =>
    (await q(`select id from proposals where status = 'pending'`)).rows.length;

  it.each([
    ["a key that may not write", { scopes: ["hub-protocol.read"] }, {}],
    ["nobody signed in", { userId: null }, {}],
    ["another person named in the body", {}, { userId: OTHER }],
  ])("%s: refused, nothing filed", async (_who, as, body) => {
    const entityIds = await seed(1);
    expect((await post({ entityIds, ...body }, as)).status).toBe(403);
    expect(await waiting()).toBe(0);
    expect(await removedOf(entityIds)).toEqual([]);
  });

  it.each([
    ["none", 0],
    ["one more than the most", DELETE_PACK_MAX_ITEMS + 1],
  ])("%s: refused as a bad request", async (_n, n) => {
    const entityIds = Array.from({ length: n }, () => randomUUID());
    expect((await post({ entityIds })).status).toBe(400);
    expect(await waiting()).toBe(0);
  });

  it("takes the most it says it takes", async () => {
    const entityIds = Array.from({ length: DELETE_PACK_MAX_ITEMS }, () =>
      randomUUID()
    );
    const res = await post({ entityIds });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "nothing_to_remove",
      leftOut: [{ count: DELETE_PACK_MAX_ITEMS }],
    });
  });

  it.each([
    ["an agent's key", { agentUserId: AGENT }],
    ["a person's own key", {}],
  ])(
    "%s: always a request, and an id not theirs is left out",
    async (_k, as) => {
      const mine = await seed(2);
      const [theirs] = await seed(1, { owner: OTHER });
      const res = await post(
        { entityIds: [...mine, theirs], reasoning: "Taken out of its source" },
        as
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        status: "proposed",
        count: 2,
        leftOut: [{ count: 1, ids: [theirs] }],
      });
      expect(await waiting()).toBe(1);
      expect(await removedOf([...mine, theirs!])).toEqual([]);
    }
  );
});

describe("an agent, or a key, limited to some kinds", () => {
  let TASK = "";
  beforeAll(async () => {
    const { rows } = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
       values (gen_random_uuid(),'task','Task','kind','system','pod',null,true,'{}'::jsonb) returning id`
    );
    TASK = rows[0]!.id;
  });
  const limitAgent = (metadata: Record<string, unknown> | null) =>
    q(`update users set agent_metadata = $2::jsonb where id = $1`, [
      AGENT,
      metadata && JSON.stringify(metadata),
    ]);
  afterEach(() => limitAgent(null));
  // `seed` types every record 'note': the kind is its profile's, as each limit
  // reads it, never that column.
  const tasks = () => seed(2, { kind: TASK });
  /** Through the Hub route, as the agent; `grant`: what its key is limited to. */
  async function file(entityIds: string[], grant?: string[]) {
    const app = new OpenAPIHono();
    app.use("*", async (c, next) => {
      const set = c.set as unknown as (key: string, value: unknown) => void;
      set("userId", OWNER);
      set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      set("agentUserId", AGENT);
      await runWithGrant(
        grant ? grantOfScope({ permissions: grant }, null) : null,
        next
      );
    });
    registerEntitiesRoutes(app as never);
    const res = await app.request("/entities/batch-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entityIds }),
    });
    const body = (await res.json()) as Filed;
    expect(res.status, JSON.stringify(body)).toBe(200);
    return body;
  }

  it("the kind it may delete is filed", async () => {
    await limitAgent({ capabilities: ["entity.task.delete"] });
    expect(await file(await tasks())).toMatchObject({
      status: "proposed",
      count: 2,
      kinds: [{ kind: "task", count: 2 }],
      leftOut: [],
    });
  });

  it("another kind is refused, nothing filed", async () => {
    await limitAgent({ capabilities: ["entity.task.delete"] });
    const notes = await seed(2);
    const filed = await file(notes);
    expect(filed).toMatchObject({
      status: "nothing_to_remove",
      count: 0,
      leftOut: [{ count: 2, ids: notes }],
    });
    expect(filed.leftOut[0]!.reason).toMatch(/capability/);
  });

  it.each(["first", "last"])(
    "of a mix, the other kind is left out with its count (it comes %s)",
    async (where) => {
      await limitAgent({ capabilities: ["entity.task.delete"] });
      const [mine, notes] = [await tasks(), await seed(3)];
      expect(
        await file(
          where === "first" ? [...notes, ...mine] : [...mine, ...notes]
        )
      ).toMatchObject({
        status: "proposed",
        count: 2,
        kinds: [{ kind: "task", count: 2 }],
        leftOut: [{ count: 3, ids: notes }],
      });
    }
  );

  const BOTH = ["entity.task.delete", "entity.note.delete"];
  it("a mix of kinds it may each delete is ONE request", async () => {
    await limitAgent({ capabilities: BOTH });
    expect(await file([...(await tasks()), ...(await seed(3))])).toMatchObject({
      status: "proposed",
      count: 5,
      leftOut: [],
    });
  });

  it("the same for a key limited to both kinds", async () => {
    const mixed = [...(await tasks()), ...(await seed(3))];
    // What a key may not read it cannot name: it holds the reads too.
    expect(await file(mixed, ["entity.read", ...BOTH])).toMatchObject({
      status: "proposed",
      count: 5,
      leftOut: [],
    });
  });

  it("many updates in one request: the same rule", async () => {
    await limitAgent({
      capabilities: ["entity.task.update"],
      writesRequireProposal: true,
    });
    const ids = await tasks();
    await q(`update entities set type = 'task' where id = any($1::uuid[])`, [
      ids,
    ]);
    const [note] = await seed(1);
    const result = await updateEntities({
      ctx: {
        db: h.db,
        authenticated: true,
        userId: OWNER,
        workspaceId: null,
      } as unknown as Context,
      agentUserId: AGENT,
      items: [...ids, note!].map((id) => ({ id, patch: { title: "New" } })),
    });
    expect(result.denied.map((d) => d.id)).toEqual([note]);
    expect(result.proposed).toMatchObject({ count: 2, ids });
  });
});

describe("the pages that count or list it", () => {
  it("needs-you names the request, never its records", async () => {
    const ids = await seed(30);
    const { proposalId } = await ask(ids);
    const caller = {
      db: h.db,
      authenticated: true,
      userId: OWNER,
      workspaceId: null,
    } as unknown as Context;
    const said = JSON.stringify([
      await proposalsRouter.createCaller(caller).groups({}),
      await signalsRouter
        .createCaller(caller)
        .needsYou({ include: ["context"] }),
    ]);
    expect(said.split(proposalId).length).toBeGreaterThan(2);
    expect(said).toContain("30 notes");
    expect(ids.filter((id) => said.includes(id))).toEqual([]);
  });
});

describe("approving", () => {
  it("keeps what a person changed since (the record, its body, a role, a link), not what a sync or an agent did", async () => {
    const ids = await seed(7);
    const at = {
      plain: ids[0]!,
      self: ids[1]!,
      body: ids[2]!,
      role: ids[3]!,
      link: ids[4]!,
      sync: ids[5]!,
      agent: ids[6]!,
    };
    const doc = randomUUID();
    await q(`update entities set document_id = $1 where id = $2`, [
      doc,
      at.body,
    ]);
    const filed = await ask(ids);

    await changed("entity", at.self, "person");
    await changed("document", doc, "person");
    const facet = randomUUID();
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, updated_at) values ($1, $2, $3, $4, now() + interval '1 second')`,
      [facet, at.role, KIND, OWNER]
    );
    await changed("entity_facet", facet, "person");
    const relation = randomUUID();
    await q(
      `insert into relations (id, source_entity_id, target_entity_id, type, user_id, created_at) values ($1, $2, $3, 'relates_to', $4, now() + interval '1 second')`,
      [relation, at.link, randomUUID(), OWNER]
    );
    await changed("relation", relation, "person");
    await changed("entity", at.sync, "sync");
    await changed("entity", at.agent, "agent");

    const result = await approve(filed.proposalId);

    // A small one applies in the request.
    expect(result.queued).toBeUndefined();
    expect(await outcomesOf(filed.proposalId, at)).toEqual({
      plain: "applied",
      self: "refused:changed",
      body: "refused:changed",
      role: "refused:changed",
      link: "refused:changed",
      sync: "applied",
      agent: "applied",
    });
    expect(await removedOf(ids)).toEqual([at.plain, at.sync, at.agent]);
    expect(result).toMatchObject({
      success: true,
      effect: { applied: "verified", rows: 3 },
    });
    expect((await proposalRow(filed.proposalId)).status).toBe("approved");
  });

  it("keeps a record whose change is not logged yet, or whose body is still being typed", async () => {
    const ids = await seed(6);
    const at = {
      owed: ids[0]!,
      typing: ids[1]!,
      saved: ids[2]!,
      byAgent: ids[3]!,
      bySync: ids[4]!,
      before: ids[5]!,
    };
    const body = async (record: string, draftAt: string | null) => {
      const doc = randomUUID();
      await q(
        `insert into documents (id, user_id, title, type, working_state, working_state_updated_at)
         values ($1, $2, 'Body', 'markdown', $3, $4::timestamptz)`,
        [doc, OWNER, draftAt ? "draft" : null, draftAt]
      );
      await q(`update entities set document_id = $1 where id = $2`, [
        doc,
        record,
      ]);
      return doc;
    };
    const soon = () => new Date(Date.now() + 1_000).toISOString();
    const saved = await body(at.saved, null);
    await body(at.before, "2020-01-01T00:00:00Z");
    const filed = await ask(ids);
    await body(at.typing, soon());
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id, created_at)
       values (gen_random_uuid(), $1, 2, 'x', 'user', $2, $3::timestamptz)`,
      [saved, OWNER, soon()]
    );
    // Committed with its write; its history row comes with the delivery.
    const owe = (id: string, more: Record<string, unknown> = {}) =>
      q(
        `insert into event_outbox (id, seq, type, subject_key, payload, user_id, attempts, created_at)
         values (gen_random_uuid(), 1, 'entity.update.completed', $1, $2::jsonb, $3, 0, $4::timestamptz)`,
        [
          `entity:${id}`,
          JSON.stringify({
            subjectType: "entity",
            subjectId: id,
            action: "update",
            data: {},
            delivery: "full",
            ...more,
          }),
          OWNER,
          soon(),
        ]
      );
    await owe(at.owed);
    await owe(at.byAgent, { agentUserId: AGENT });
    await owe(at.bySync, { origin: "sync" });
    await approve(filed.proposalId);
    expect(await outcomesOf(filed.proposalId, at)).toEqual({
      owed: "refused:changed",
      typing: "refused:changed",
      saved: "refused:changed",
      byAgent: "applied",
      bySync: "applied",
      before: "applied",
    });
  });

  it("keeps what the person left out, and counts what is gone already", async () => {
    const ids = await seed(3);
    const at = { plain: ids[0]!, out: ids[1]!, gone: ids[2]! };
    const filed = await ask(ids);
    await person().rejectItem({
      proposalId: filed.proposalId,
      itemRef: at.out,
    });
    await q(`update entities set deleted_at = now() where id = $1`, [at.gone]);
    const result = await approve(filed.proposalId);
    expect(await outcomesOf(filed.proposalId, at)).toEqual({
      plain: "applied",
      out: "skipped_by_reviewer",
      gone: "refused:gone",
    });
    expect(await removedOf([at.plain, at.out])).toEqual([at.plain]);
    expect(result.refusals).toEqual(["Already gone: 1."]);
  });

  it("a record out of the approver's reach is refused as such, never called gone", async () => {
    const ids = await seed(2);
    const at = { plain: ids[0]!, theirs: ids[1]! };
    const filed = await ask(ids);
    await q(`update entities set user_id = $1 where id = $2`, [
      OTHER,
      at.theirs,
    ]);
    await approve(filed.proposalId);
    expect(await outcomesOf(filed.proposalId, at)).toEqual({
      plain: "applied",
      theirs: "refused:not_allowed",
    });
    expect(await removedOf(ids)).toEqual([at.plain]);
  });

  it("is ONE act: no fact and no history line per record; the search index follows", async () => {
    const ids = await seed(3);
    const filed = await ask(ids);
    const owedBefore = await entityFactsOwed();
    h.jobs.length = 0;
    h.audits.length = 0;
    await approve(filed.proposalId);
    expect(await removedOf(ids)).toEqual(ids);
    expect(await entityFactsOwed()).toBe(owedBefore);
    expect(h.audits.filter((a) => a.subjectType === "entity")).toEqual([]);
    expect(searchJobs("delete").sort()).toEqual([...ids].sort());
  });

  it("approved twice, it happens once", async () => {
    const filed = await ask(await seed(2));
    await approve(filed.proposalId);
    expect(await approve(filed.proposalId)).toMatchObject({
      alreadyApproved: true,
    });
  });

  it("a large one runs in the worker; stopped midway, approved again it finishes the rest", async () => {
    const ids = await seed(450);
    const filed = await ask(ids);
    // The third chunk of 200 fails once: the first two are done by then.
    await h.client!.exec(`
      create function stop_here() returns trigger as $$
      begin raise exception 'stopped'; end $$ language plpgsql;
      create trigger stop_here before update on entities for each row
        when (old.id = '${ids[430]}') execute function stop_here();`);

    const queued = await approve(filed.proposalId);
    expect(queued).toMatchObject({
      queued: true,
      approvalRun: { kind: "removal", total: 450, state: "queued" },
    });
    expect(await removedOf(ids)).toEqual([]);
    expect(await runApprovalJob({ runId: queued.approvalRun!.runId })).toEqual({
      status: "failed",
    });
    expect(await removedOf(ids)).toEqual(ids.slice(0, 400));
    expect(await lastRun(filed.proposalId)).toMatchObject({
      status: "failed",
      done: 400,
      total: 450,
      failed: 0,
    });

    await h.client!.exec(`drop trigger stop_here on entities`);
    const again = await approve(filed.proposalId);
    expect(await runApprovalJob({ runId: again.approvalRun!.runId })).toEqual({
      status: "succeeded",
    });
    expect(await removedOf(ids)).toEqual(ids);
    // Nothing the first attempt removed reads as kept by the second...
    expect(await lastRun(filed.proposalId)).toMatchObject({
      status: "succeeded",
      done: 450,
      failed: 0,
    });
    // ...so undo puts ALL of it back.
    expect(
      await person().revert({ proposalId: filed.proposalId })
    ).toMatchObject({ restoredCount: 450 });
    expect(await removedOf(ids)).toEqual([]);
  });
});

describe("a removal that does not finish", () => {
  /** Approve 450 records; the third chunk of 200 fails. */
  async function stoppedMidway() {
    const ids = await seed(450);
    const filed = await ask(ids);
    await h.client!.exec(`
      create or replace function fail_here() returns trigger as $$
      begin raise exception 'stopped'; end $$ language plpgsql;
      create trigger fail_here before update on entities for each row
        when (old.id = '${ids[430]}') execute function fail_here();`);
    const { approvalRun } = await approve(filed.proposalId);
    await runApprovalJob({ runId: approvalRun!.runId });
    await h.client!.exec(`drop trigger fail_here on entities`);
    expect(await removedOf(ids)).toHaveLength(400);
    return { ids, proposalId: filed.proposalId };
  }
  const agent = () =>
    proposalsRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: OWNER,
      agentUserId: AGENT,
      workspaceId: null,
    } as unknown as Context);

  it.each([
    [
      "rejected",
      (proposalId: string) => person().reject({ proposalId, reason: "Wait" }),
    ],
    ["withdrawn", (proposalId: string) => person().withdraw({ proposalId })],
  ])(
    "%s while it runs, it stops, says how far it got, and can be undone",
    async (status, close) => {
      const ids = await seed(450);
      const { proposalId } = await ask(ids);
      const { approvalRun } = await approve(proposalId);
      let jobs = 0;
      h.onJob = async () => {
        // Between the first chunk's commit and the second's.
        if (++jobs === 200) await close(proposalId);
      };
      expect(await runApprovalJob({ runId: approvalRun!.runId })).toEqual({
        status: "failed",
      });
      h.onJob = null;

      expect(await removedOf(ids)).toEqual(ids.slice(0, 200));
      const row = await proposalRow(proposalId);
      expect(row.status).toBe(status);
      expect(String((await lastRun(proposalId)).error)).toContain(
        "200 of 450 records were deleted"
      );
      expect(revertableForRow(row as never)).toBe(true);
      expect(await person().revert({ proposalId })).toMatchObject({
        success: true,
        restoredCount: 200,
      });
      expect(await removedOf(ids)).toEqual([]);
      const after = await proposalRow(proposalId);
      // Undone, and still what was decided.
      expect(after.status).toBe(status);
      expect(revertableForRow(after as never)).toBe(false);
    }
  );

  /** An end nobody decided, as every sweep makes it. */
  const sweep = async (proposalId: string) => {
    const { transitionProposal, NOT_PARTLY_APPLIED, and, eq, proposals } =
      await import("@synap/database");
    return transitionProposal(
      h.db as never,
      {
        to: "expired",
        ended: { reason: "lapsed" },
        where: and(eq(proposals.id, proposalId), NOT_PARTLY_APPLIED),
      } as never
    ).returning({ id: proposals.id });
  };

  it("failed midway: no sweep ends it while records are gone", async () => {
    const { proposalId } = await stoppedMidway();
    expect((await proposalRow(proposalId)).status).toBe("approval_failed");
    expect(await sweep(proposalId)).toEqual([]);
  });

  it("failed midway: the agent that asked cannot withdraw it", async () => {
    const { proposalId } = await stoppedMidway();
    await expect(agent().withdraw({ proposalId })).rejects.toThrow(
      /already applied/
    );
  });

  it("failed midway: nor reject it", async () => {
    const { proposalId } = await stoppedMidway();
    await expect(
      agent().reject({ proposalId, reason: "Not needed" })
    ).rejects.toThrow(/already applied/);
  });

  it("a crashed run left it pending with records gone: its agent can neither withdraw nor reject it", async () => {
    const ids = await seed(3);
    const { proposalId } = await ask(ids);
    await q(
      `update proposals set data = data || jsonb_build_object('outcomes', jsonb_build_object($2::text, jsonb_build_object('outcome', 'applied', 'at', now()))) where id = $1`,
      [proposalId, ids[0]]
    );
    await expect(agent().withdraw({ proposalId })).rejects.toThrow(
      /already applied/
    );
    await expect(
      agent().reject({ proposalId, reason: "Not needed" })
    ).rejects.toThrow(/already applied/);
    expect((await proposalRow(proposalId)).status).toBe("pending");
  });

  describe("the pod's own retry after an undo", () => {
    /** Failed midway, its retry scheduled as the hand-back does it. */
    async function retryScheduled() {
      const made = await stoppedMidway();
      const { data } = await proposalRow(made.proposalId);
      const { failure } = data as unknown as {
        failure: { errorId?: string };
      };
      const errorId = failure.errorId ?? null;
      const patch = {
        failure: {
          ...failure,
          handling: {
            owner: "system",
            why: "retrying",
            at: new Date().toISOString(),
            errorId,
            errorClass: "transient",
            returns: {},
          },
        },
        autoApply: {
          revision: 0,
          approvedBy: OWNER,
          approvedAt: new Date().toISOString(),
          input: {},
          runs: 0,
          retries: 0,
          claimed: null,
        },
      };
      await q(`update proposals set data = data || $2::jsonb where id = $1`, [
        made.proposalId,
        JSON.stringify(patch),
      ]);
      return { ...made, errorId };
    }
    const retry = (proposalId: string, errorId: string | null) =>
      runAutoApplyJob({ proposalId, errorId, trigger: "retry" });

    it("with no undo it runs, and finishes the removal", async () => {
      const { ids, proposalId, errorId } = await retryScheduled();
      expect(await retry(proposalId, errorId)).toEqual({ status: "succeeded" });
      expect(await removedOf(ids)).toHaveLength(450);
    });

    it("undone, it removes nothing; the person's new approval still can", async () => {
      const { ids, proposalId, errorId } = await retryScheduled();
      await person().revert({ proposalId });
      const { data } = await proposalRow(proposalId);
      expect(data).not.toHaveProperty("autoApply");
      expect(data).toMatchObject({
        failure: { handling: { owner: "person" } },
      });
      expect(await retry(proposalId, errorId)).toEqual({ status: "skipped" });
      expect(await removedOf(ids)).toEqual([]);

      const again = await approve(proposalId);
      await runApprovalJob({ runId: again.approvalRun!.runId });
      expect(await removedOf(ids)).toHaveLength(450);
    });

    it("undone while the retry waits for its turn, it removes nothing", async () => {
      const { ids, proposalId } = await retryScheduled();
      // The retry claimed the failure and read the request...
      await q(
        `update proposals set data = jsonb_set(data, '{autoApply,claimed}', '"claim"') where id = $1`,
        [proposalId]
      );
      const claimed = await proposalRow(proposalId);
      // ...then the undo took the lock first.
      await person().revert({ proposalId });
      await expect(
        completeProposalApproval(
          {
            proposal: claimed,
            userId: OWNER,
            input: { proposalId },
            ctx: {
              db: h.db,
              authenticated: true,
              userId: OWNER,
            } as unknown as Context,
          },
          null
        )
      ).rejects.toThrow();
      expect(await removedOf(ids)).toEqual([]);
      expect((await proposalRow(proposalId)).data).not.toHaveProperty(
        "autoApply"
      );
    });
  });

  it("a record purged since does not keep Undo offered for ever, nor the request open", async () => {
    const { ids, proposalId } = await stoppedMidway();
    await q(`delete from entities where id = $1`, [ids[0]]);
    expect(await person().revert({ proposalId })).toMatchObject({
      restoredCount: 399,
    });
    await expect(person().revert({ proposalId })).rejects.toThrow(
      /Only approved/
    );
    expect(await sweep(proposalId)).toHaveLength(1);
  });

  it("failed midway: a person undoes it, and then a sweep may end it", async () => {
    const { ids, proposalId } = await stoppedMidway();
    expect(await person().revert({ proposalId })).toMatchObject({
      restoredCount: 400,
    });
    expect(await removedOf(ids)).toEqual([]);
    expect(await sweep(proposalId)).toHaveLength(1);
  });

  it("is not undone while it is being applied", async () => {
    const { ids, proposalId } = await stoppedMidway();
    await approve(proposalId);
    await expect(person().revert({ proposalId })).rejects.toThrow(
      /being applied right now/
    );
    expect(await removedOf(ids)).toHaveLength(400);
  });
});

describe("an UPDATE pack whose approval fails", () => {
  it("keeps what it applied, and approving again finishes it", async () => {
    const ids = await seed(2);
    const id = randomUUID();
    const batchId = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id, agent_user_id)
       values ($1, 'pending', 'update_pack', 'entity', $2, $3::jsonb, $4, $5, $4)`,
      [
        id,
        batchId,
        JSON.stringify({
          changeType: "update_pack",
          targetType: "entity",
          data: {
            id: batchId,
            schema: UPDATE_PACK_SCHEMA,
            batchId,
            items: ids.map((ref, i) => ({
              ref,
              id: ref,
              subject: { kind: "note", name: `Record ${i + 1}` },
              patch: { title: `Renamed ${i + 1}` },
              before: { title: `Record ${i + 1}` },
            })),
          },
        }),
        AGENT,
        OWNER,
      ]
    );
    // Both items land; the request's own move to approved is what fails.
    await h.client!.exec(`
      create function fail_approval() returns trigger as $$
      begin raise exception 'stopped'; end $$ language plpgsql;
      create trigger fail_approval before update on proposals for each row
        when (new.status = 'approved') execute function fail_approval();`);
    await expect(approve(id)).rejects.toThrow();
    await h.client!.exec(`drop trigger fail_approval on proposals`);

    const named = { first: ids[0]!, second: ids[1]! };
    const both = { first: "applied", second: "applied" };
    const failed = await proposalRow(id);
    expect(failed.status).toBe("approval_failed");
    expect(failed.data).toHaveProperty("failure");
    expect(await outcomesOf(id, named)).toEqual(both);

    // Without them, each item would now read as changed since it was asked.
    await approve(id);
    expect((await proposalRow(id)).status).toBe("approved");
    expect(await outcomesOf(id, named)).toEqual(both);
  });
});

describe("undo", () => {
  it("is ONE act, and leaves alone what somebody removed again since", async () => {
    const ids = await seed(3);
    const filed = await ask(ids);
    await approve(filed.proposalId);
    await q(
      `update entities set deleted_at = now() + interval '1 hour' where id = $1`,
      [ids[1]]
    );
    h.jobs.length = 0;
    h.audits.length = 0;
    const undone = await person().revert({ proposalId: filed.proposalId });
    expect(undone).toMatchObject({ success: true, restoredCount: 2 });
    expect(await removedOf(ids)).toEqual([ids[1]]);
    expect((await proposalRow(filed.proposalId)).status).toBe("reverted");
    expect(searchJobs("upsert").sort()).toEqual([ids[0], ids[2]].sort());
    expect(
      h.audits.filter((a) => a.phase === "completed").map((a) => a.action)
    ).toEqual(["restore"]);
  });

  it("undone and put back to review, approving removes them again", async () => {
    const ids = await seed(3);
    const filed = await ask(ids);
    await approve(filed.proposalId);
    await person().revert({ proposalId: filed.proposalId, reopen: true });
    expect(await removedOf(ids)).toEqual([]);
    expect((await proposalRow(filed.proposalId)).status).toBe("pending");
    await approve(filed.proposalId);
    expect(await removedOf(ids)).toEqual(ids);
  });
});

describe("the size it was made for", () => {
  it("6,400 records are ONE request, one approval and one undo", async () => {
    const ids = await seed(6_400);
    const at = [performance.now()];
    const filed = await ask(ids);
    at.push(performance.now());
    expect(filed).toMatchObject({ status: "proposed", count: 6_400 });
    const queued = await approve(filed.proposalId);
    await runApprovalJob({ runId: queued.approvalRun!.runId });
    at.push(performance.now());
    expect(await removedOf(ids)).toHaveLength(6_400);
    const { rows } = await q<{ bytes: number }>(
      `select octet_length(data::text)::int as bytes from proposals where id = $1`,
      [filed.proposalId]
    );
    const undone = await person().revert({ proposalId: filed.proposalId });
    at.push(performance.now());
    expect(undone).toMatchObject({ restoredCount: 6_400 });
    console.info(
      `delete-pack 6,400: file ${Math.round(at[1]! - at[0]!)} ms, apply ${Math.round(at[2]! - at[1]!)} ms, undo ${Math.round(at[3]! - at[2]!)} ms, row ${rows[0]!.bytes} bytes`
    );
    // The bound the cap is chosen for: a full request stays near 2 MB.
    expect((rows[0]!.bytes / 6_400) * DELETE_PACK_MAX_ITEMS).toBeLessThan(
      3_000_000
    );
  }, 120_000);

  it("a page of requests may name more records than one statement takes parameters", async () => {
    const data = { ids: Array.from({ length: 70_000 }, () => randomUUID()) };
    const gate = await recordGate(
      [{ targetType: "entity", targetId: null, data }],
      OWNER
    );
    expect(gate.withheld.size).toBe(0);
  }, 60_000);
});
