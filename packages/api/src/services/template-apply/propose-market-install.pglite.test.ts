/**
 * AN AGENT'S SPACE-PACK INSTALL GOES THROUGH THE ONE TEMPLATE FILING DOOR
 * (R2 W1-W2, plan 7bf4b122 "Space pack install: from friction to feature").
 *
 * Through the REAL `runMarketInstall` (the `market.install` verb's door), the
 * REAL filing door (`admitTemplateApply` + `proposeTemplateApply` + the
 * permission gate), the REAL approve executors (`workspace/create`,
 * `capability.install`) and the REAL landed stamp (`stampLanded`), on one
 * PGlite:
 *  - an agent's install of a Synap space pack files ONE pending
 *    `workspace/create` carrying the definition, what approving brings
 *    (`contents`), the agent's reason (`reasoning`), the door
 *    (`via: market.install`) and the agent's session (`session_id`) — rules
 *    out the thin `capability.install` row (slug, kind, version) it replaced;
 *  - a second space of a live domain is refused AT FILING (`CONFLICT`,
 *    `TEMPLATE_SPACE_EXISTS`) and nothing is filed — rules out the person
 *    approving an install that then fails;
 *  - the person's approval lands the new space, and the approval's landed
 *    stamp names it (`workspace`, `created`) — what the card's "Open space"
 *    and the waking agent read;
 *  - a `capability.install` of a space pack (still filed for a source a
 *    person added) names the space it landed too.
 *
 * Faked (their own suites pin them): the market source and its trust gate
 * (the official source), the catalog signature check, layer-1 reconcile and
 * preflight, layer 2 (`applyPackagePostWorkspace`), the template resolver,
 * delivery side effects.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// The acting person owns the pod: a template install is a pod admin's
// (finding e5d12f7d).
const podAdmins = vi.hoisted(() => new Set<string>());
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => podAdmins.has(userId),
}));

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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    getCatalogSyncStamps: async () => ({}),
    withAdvisoryLock: async (_k1: string, _k2: string, fn: () => unknown) =>
      fn(),
    pendingTemplateDataChanges: async () => [],
    preflightWorkspaceFromDefinition: async () => ({
      dryRun: true,
      ok: true,
      validationErrors: [],
      profiles: {
        create: [],
        reused: [],
        conflicts: [],
        deferred: [],
        scopeConflicts: [],
      },
      entityLinks: { unresolved: [] },
      views: { wouldOrphan: [] },
    }),
    reconcileWorkspaceFromDefinition: async (input: {
      workspaceId: string;
    }) => ({
      workspaceId: input.workspaceId,
      dryRun: false,
      settings: { merged: [] },
      profiles: {
        added: [],
        reused: [],
        promoted: [],
        deferred: [],
        conflicts: [],
      },
      properties: { added: [], conflicts: [] },
      views: { added: [] },
      entityLinks: { added: [] },
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
// The official source, open to an agent's proposal (its gate reads settings
// and the catalog signature standing: their own suites).
vi.mock("../capabilities/market-sources.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const official = {
    id: "synap",
    cacheKey: "synap",
    name: "Synap",
    official: true,
    trust: "official",
    agentsMayPropose: true,
  };
  return {
    ...actual,
    resolveMarketSource: async () => official,
    marketSourceGate: async () => ({ trust: "official" }),
  };
});
vi.mock(
  "../capabilities/official-catalog-trust.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertOfficialDefinition: async () => undefined,
  })
);
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("../preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: async () => undefined,
}));
vi.mock("../package-apply-post-workspace.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyPackagePostWorkspace: async () => ({}),
}));
vi.mock("../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../playbooks/playbook-activators.js", () => ({
  convergePlaybookActivatorsSafely: async () => undefined,
}));

import { runWithActingAgent } from "@synap/database";
import { proposalLanded } from "@synap-core/types/proposals/landed";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../routers/proposals/execution-registry.js";
import { registerWorkspaceExecutors } from "../../routers/proposals/executors/workspace.js";
import { registerCapabilityExecutors } from "../../routers/proposals/executors/capability.js";
import { stampLanded } from "../proposals/stamp-landed.js";
import {
  resolveInstalledFlag,
  runMarketInstall,
} from "../capabilities/marketplace-install.js";

const OWNER = randomUUID();
podAdmins.add(OWNER);
const AGENT = randomUUID();
const SESSION = randomUUID();
const PACK = "lead-desk";
const TWIN_PACK = "deal-room";
const LEGACY_PACK = "brand-kit";
const REASON =
  "To track these 12 leads I'd add the Lead desk space: a lead kind and a pipeline view.";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function catalogPack(slug: string, workspaceName: string) {
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, definition)
     values ('synap', 'template', $1, $2, $3, $4::jsonb)`,
    [
      slug,
      workspaceName,
      `${slug}-1`,
      JSON.stringify({ workspaceName, profiles: [] }),
    ]
  );
}

/** As the verb runs it for an agent: the agent on the request. */
const agentInstalls = (slug: string) =>
  runWithActingAgent(AGENT, () =>
    runMarketInstall({
      slug,
      kind: "template",
      userId: OWNER,
      workspaceId: null,
      agentUserId: AGENT,
      sessionId: SESSION,
      reason: REASON,
    })
  );

async function proposalRow(id: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, status, agent_user_id, target_type, target_id, proposal_type,
            workspace_id, session_id, data
       from proposals where id = $1`,
    [id]
  );
  return rows[0]!;
}

/** Run an approve executor as the person, then the approval tail's stamp. */
async function approve(key: string, id: string) {
  const r = await proposalRow(id);
  const ex = proposalExecRegistry.resolveExact(key)!;
  const result = await ex.execute({
    proposal: {
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      proposalType: r.proposal_type,
      workspaceId: r.workspace_id ?? null,
      agentUserId: r.agent_user_id,
      sessionId: r.session_id ?? null,
      projectId: null,
      sourceMessageId: null,
      data: r.data,
    },
    payload: r.data,
    userId: OWNER,
    input: { proposalId: id },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
  await stampLanded(id, result);
  return { result, row: await proposalRow(id) };
}

/** What the approval landed, read through THE landed reader. */
const landedOf = (row: Record<string, unknown>) =>
  proposalLanded({
    status: row.status as string,
    proposalType: row.proposal_type as string,
    targetType: row.target_type as string,
    targetId: row.target_id as string,
    data: row.data,
  });

const spacesHolding = async (slug: string) =>
  (
    await q<{ id: string }>(
      `select id from workspaces where package_slug = $1 and archived_at is null`,
      [slug]
    )
  ).rows.map((r) => r.id);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    OWNER,
    "owner@x.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [AGENT, "agent@x.test", OWNER]
  );
  // The agent's focus session, owned by the person it works for.
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Track the leads', 'Track the leads', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
    [SESSION, OWNER, [AGENT]]
  );
  await catalogPack(PACK, "Lead desk");
  await catalogPack(TWIN_PACK, "Deal room");
  await catalogPack(LEGACY_PACK, "Brand kit");
  // A live copy of the deal-room domain, detached from its slug (a 0308
  // instance key): one space per domain refuses a second.
  const twin = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_proposal_id, provisioning_status, settings)
     values ($1, 'Deals (old)', $2, $3, 'ready', '{}'::jsonb)`,
    [twin, OWNER, `${TWIN_PACK}:old`]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), twin, OWNER]
  );
  proposalExecRegistry._reset();
  registerWorkspaceExecutors();
  registerCapabilityExecutors();
}, 120_000);

let PROPOSAL_ID = "";

describe("an agent's space-pack install files through the one template door", () => {
  it("files ONE pending workspace/create with the definition, contents, reason and session", async () => {
    const out = await agentInstalls(PACK);
    expect(out).toMatchObject({ status: "proposed" });
    PROPOSAL_ID = (out as { proposalId: string }).proposalId;

    const row = await proposalRow(PROPOSAL_ID);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "workspace",
      proposal_type: "create",
      session_id: SESSION,
    });
    const data = row.data as {
      reasoning?: string;
      data: Record<string, unknown>;
    };
    expect(data.reasoning).toBe(REASON);
    expect(data.data).toMatchObject({
      source: "packages.apply",
      via: "market.install",
      packageSlug: PACK,
      packageVersion: `${PACK}-1`,
      definition: { workspaceName: "Lead desk", _meta: { slug: PACK } },
    });
    // What approving brings, for the card: this pack's own space.
    const contents = data.data.contents as { spaces: unknown[] };
    expect(contents.spaces).toContainEqual({
      slug: PACK,
      name: "Lead desk",
      role: "self",
    });
    // Filed only: no space exists yet.
    expect(await spacesHolding(PACK)).toEqual([]);
    // Never the thin row it replaced.
    const { rows } = await q(
      `select id from proposals where proposal_type = 'capability.install'`
    );
    expect(rows).toEqual([]);
  });

  it("a second space of a live domain is refused at filing, and nothing is filed", async () => {
    const before = (await q(`select id from proposals`)).rows.length;
    const err = (await agentInstalls(TWIN_PACK).catch((e) => e)) as {
      code?: string;
      cause?: { code?: string };
      message?: string;
    };
    expect(err.code).toBe("CONFLICT");
    expect(err.cause?.code).toBe("TEMPLATE_SPACE_EXISTS");
    expect(err.message).toContain("Nothing was filed.");
    expect((await q(`select id from proposals`)).rows.length).toBe(before);
  });

  it("the person's approval lands the space, and the landed stamp names it", async () => {
    const { result, row } = await approve("workspace/create", PROPOSAL_ID);
    expect(row.status).toBe("approved");
    const spaces = await spacesHolding(PACK);
    expect(spaces).toHaveLength(1);
    expect(result).toMatchObject({ success: true, primaryId: spaces[0] });
    expect(landedOf(row)).toContainEqual({
      kind: "workspace",
      id: spaces[0],
      role: "created",
    });
  });
});

// What market.search (and the console's catalog page) says of a pack, so the
// AI never offers one already there (R2 point 5). Runs after the approval
// above landed the Lead desk space.
describe("market.search says whether a space pack is installed", () => {
  it("true for the slug a live space holds, false for one none holds", async () => {
    expect(await resolveInstalledFlag("template", PACK)).toBe(true);
    // The deal-room twin holds no slug (a detached copy): not installed.
    expect(await resolveInstalledFlag("template", TWIN_PACK)).toBe(false);
    expect(await resolveInstalledFlag("template", "never-listed")).toBe(false);
  });
});

describe("a capability.install of a space pack names the space it landed", () => {
  it("its approval returns the space as what landed, kind workspace", async () => {
    // The row a source a person added still files (`runMarketInstall`).
    const { rows } = await q<{ id: string }>(
      `insert into proposals (target_type, target_id, proposal_type, status, data, agent_user_id)
       values ('capability', $1, 'capability.install', 'pending', $2::jsonb, $3)
       returning id`,
      [
        `market:template:${LEGACY_PACK}`,
        JSON.stringify({
          slug: LEGACY_PACK,
          kind: "template",
          version: `${LEGACY_PACK}-1`,
          source: "synap",
          listingSha256: null,
          installReach: "pod",
          params: {},
        }),
        AGENT,
      ]
    );
    const id = rows[0]!.id;
    const { result, row } = await approve("capability.install", id);
    const spaces = await spacesHolding(LEGACY_PACK);
    expect(spaces).toHaveLength(1);
    expect(result).toMatchObject({
      success: true,
      primaryId: spaces[0],
      primaryKind: "workspace",
      primaryRole: "created",
    });
    expect(landedOf(row)).toContainEqual({
      kind: "workspace",
      id: spaces[0],
      role: "created",
    });
  });
});
