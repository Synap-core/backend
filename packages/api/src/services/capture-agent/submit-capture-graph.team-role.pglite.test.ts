/**
 * A capture or an import graph asks the person's TEAM ROLE op by op (0595,
 * design 0c7c93e2 step 4), at filing and in the dry run alike: approval
 * writes every op AS the person.
 *
 * Driven through the REAL `submitCaptureGraph` and `dryRunCaptureGraph`, on
 * PGlite with every table; the same stubs as
 * `submit-capture-graph.person-not-member.pglite.test.ts` (governance verdict
 * `execute`, proposal writers, the entity door as a recorder, the link store).
 *
 * Rows, each ruling out a wrong outcome:
 *  - an AI capturing an engagement and a deal for a Field worker (who may
 *    change engagements only) is refused in the role's words, nothing
 *    created, nothing filed (NEGATIVE CONTROL: drop the role check from the
 *    capture, and this goes red);
 *  - the dry run of that graph says the same refusal, never OK (NEGATIVE
 *    CONTROL: drop it from the dry run, and this goes red);
 *  - with `entity.engagement.create` added to the role, a graph of
 *    engagements applies whole and its dry run says nothing: rules out "a
 *    capture refuses whatever a role holds".
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  created: [] as Array<{ title: unknown; actingAgent: string | undefined }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agent-identity-service.js")>()),
  getAgentFocusProjectId: vi.fn(async () => null),
}));
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/agent-governance")
  >()),
  resolveAgentGovernanceDecision: vi.fn(async () => ({ decision: "execute" })),
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: async () => ({ id: randomUUID() }),
}));

/** A proposals row of the same fields the real writers store. */
async function insertProposal(
  status: string,
  input: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const id = (input.id as string | undefined) ?? randomUUID();
  await h.client!.query(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, session_id, data, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, now(), now())`,
    [
      id,
      status,
      input.proposalType,
      input.targetType,
      input.targetId,
      input.workspaceId ?? null,
      input.agentUserId ?? null,
      input.createdBy ?? input.userId,
      input.sessionId ?? null,
      JSON.stringify(input.data ?? {}),
    ]
  );
  return {
    id,
    data: input.data,
    workspaceId: input.workspaceId ?? null,
    projectId: input.projectId ?? null,
    sessionId: input.sessionId ?? null,
  };
}
vi.mock("../../utils/event-backed-proposal.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/event-backed-proposal.js")
  >()),
  createEventBackedProposal: async (input: Record<string, unknown>) => ({
    proposal: await insertProposal("pending", input),
    requestedEvent: null,
    correlationId: "c",
  }),
  createAutoApprovedProposal: async (input: Record<string, unknown>) => ({
    proposal: await insertProposal("auto_approved", input),
    requestedEvent: null,
    completedEvent: null,
    correlationId: "c",
  }),
}));
vi.mock("../../utils/entity-link-idempotency.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/entity-link-idempotency.js")
  >()),
  makeExternalLinkIdempotency: (
    _db: unknown,
    o: { namespace: string; provider: string }
  ) => ({
    namespace: o.namespace,
    provider: o.provider,
    lookup: async () => null,
    register: async () => undefined,
    relationExists: async () => false,
  }),
}));

vi.mock("../../routers/entities.js", () => ({
  entitiesRouter: {
    createCaller: () => ({
      create: async (input: Record<string, unknown>) => {
        const { getActingAgentUserId } = await import("@synap/database");
        h.created.push({
          title: input.title,
          actingAgent: getActingAgentUserId(),
        });
        return { status: "created", id: randomUUID() };
      },
    }),
  },
}));
vi.mock("../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: () => ({ create: async () => ({ id: randomUUID() }) }),
  },
}));

import {
  db,
  ProfileResolutionService,
  runWithActingAgent,
} from "@synap/database";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";

const { submitCaptureGraph, dryRunCaptureGraph } =
  await import("./submit-capture-graph.js");

const HUMAN = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
let ROLE = "";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const REFUSED =
  'Your role "Field worker" does not allow "entity.deal.create" here. The pod\'s owners and admins can change what your role may do in Permissions.';

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await h.client!.exec(
    `create unique index on workspace_members (workspace_id, user_id);`
  );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1, 'h@x', 'Human', 'human', null), ($2, 'a@x', 'Scout', 'agent', $1)`,
    [HUMAN, AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings, archived_at) values ($1, 'Jobs', $2, 'team', '{}'::jsonb, null)`,
    [WS, HUMAN]
  );
  const { rows } = await q<{ id: string }>(
    `insert into grant_roles (id, scope, name, permissions, for_people, base, acts, came_from)
     values (gen_random_uuid(), 'pod', 'Field worker', array['entity.engagement.read','entity.engagement.update','entity.deal.read'], true, 'editor', '{}'::jsonb, 'person') returning id`
  );
  ROLE = rows[0]!.id;
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1, $2, $3, 'editor', $4)`,
    [randomUUID(), WS, HUMAN, ROLE]
  );
}, 120_000);

beforeEach(async () => {
  vi.spyOn(
    ProfileResolutionService.prototype,
    "resolveProfile"
  ).mockResolvedValue(null as never);
  await q(`delete from proposals`);
  await q(
    `update grant_roles set permissions = array['entity.engagement.read','entity.engagement.update','entity.deal.read'] where id = $1`,
    [ROLE]
  );
  h.created.length = 0;
});

const ENGAGEMENTS = [
  {
    ref: "e0",
    profileSlug: "engagement",
    title: "Boiler check, Rue Neuve",
    properties: {},
  },
  {
    ref: "e1",
    profileSlug: "engagement",
    title: "Leak repair, Quai Ouest",
    properties: {},
  },
];
const A_DEAL = {
  ref: "d0",
  profileSlug: "deal",
  title: "Annual contract",
  properties: {},
};

function captureAsAgent(entities: typeof ENGAGEMENTS) {
  return runWithActingAgent(AGENT, () =>
    submitCaptureGraph({
      userId: HUMAN,
      agentUserId: AGENT,
      workspaceId: WS,
      source: "agent",
      summary: "Site visit notes",
      entities,
    } as Parameters<typeof submitCaptureGraph>[0])
  );
}

const dryRun = (entities: typeof ENGAGEMENTS) =>
  dryRunCaptureGraph(db as never, {
    userId: HUMAN,
    workspaceId: WS,
    entities: entities as never,
    relations: [],
  });

const filed = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`)).rows[0]!
    .n;

describe("a capture asks the person's team role, op by op", () => {
  it("refuses a deal a Field worker may not create: nothing created, nothing filed", async () => {
    await expect(
      captureAsAgent([...ENGAGEMENTS, A_DEAL])
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: REFUSED });
    expect(h.created).toEqual([]);
    expect(await filed()).toBe(0);
  });

  it("the dry run says the same refusal, never OK", async () => {
    expect((await dryRun([...ENGAGEMENTS, A_DEAL])).fenceRefusal).toBe(REFUSED);
  });

  it("control: what the role holds applies whole, and its dry run says nothing", async () => {
    await q(
      `update grant_roles set permissions = permissions || array['entity.engagement.create'] where id = $1`,
      [ROLE]
    );
    expect((await dryRun(ENGAGEMENTS)).fenceRefusal).toBeUndefined();
    const result = await captureAsAgent(ENGAGEMENTS);
    expect(result.applied).toBe(true);
    expect(h.created.map((c) => c.title)).toEqual(
      ENGAGEMENTS.map((e) => e.title)
    );
  });
});
