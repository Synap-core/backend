/**
 * TEAM ROLES: a capture's duplicate candidates (the title search of
 * `capture.structure`) name only records the reader's role reads. The REAL
 * `capture.structure` and the REAL grant on PGlite (every table, the real
 * 0597 role rows); stubbed at module boundaries only: the structurer (it
 * answers one entity titled like the deal), the index (it answers with the
 * deal, as it does for any match of the person's seat), profiles, placement,
 * context assembly, routing memory, relation types, embeddings, the
 * read-only guard and intake recording.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const DEAL = "d0000000-0000-4000-8000-000000000001";
const IS_BODY = {
  entities: [
    {
      tempId: "t1",
      profileSlug: "note",
      title: "Acme Inc",
      confidence: 0.9,
      properties: {},
    },
  ],
  relations: [],
  followUp: null,
};

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    ProfileResolutionService: class {
      async getAccessibleProfiles() {
        return [
          {
            id: "p-note",
            slug: "note",
            displayName: "Note",
            profileKind: "kind",
          },
          {
            id: "p-person",
            slug: "person",
            displayName: "Person",
            profileKind: "kind",
          },
        ];
      }
      async getEffectiveLifecycles() {
        return new Map();
      }
      async getEffectiveProperties() {
        return [];
      }
    },
    resolveWorkspacePlacement: async () => ({
      candidates: [],
      rung: 6,
      workspaceId: null,
      reason: "no ontology signal",
      confidence: null,
    }),
    assembleStructureContext: async () => ({
      instructions: undefined,
      guidelines: [],
      guidelineStatus: "ok",
    }),
  };
});
vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: { structure: async () => structuredClone(IS_BODY) },
  }),
}));
vi.mock("../../utils/is-structure-retry.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // One attempt: the retry policy is not under test, and its backoff is slow.
  callStructureWithRetry: async (call: () => Promise<unknown>) => ({
    result: await call(),
    attempts: 1,
    lastReason: undefined,
  }),
}));
vi.mock("@synap/search", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  searchService: {
    // The index answers with the deal, as for any match of the person's seat.
    searchCollection: async () => ({
      results: [
        {
          id: DEAL,
          collection: "entities",
          document: { id: DEAL, title: "Acme Inc", entityType: "deal" },
        },
      ],
      found: 1,
    }),
  },
}));
vi.mock("../../services/routing-memory.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchRoutingMemory: async () => undefined,
}));
vi.mock("../../utils/relation-types.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listEffectiveRelationTypes: async () => [],
}));
vi.mock(
  "../../services/retrieval/hybrid-recall.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    embedQuery: async () => ({ embedding: null }),
  })
);
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock(
  "../../services/intake/record-structure-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    recordStructureIntake: async () => ({
      sessionId: "33333333-3333-4333-8333-333333333333",
      intake: { requestedSessionIgnored: false },
    }),
  })
);

import { randomUUID as uuid } from "node:crypto";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runWithPersonGrantOf } from "../../access/person-grant.js";

const { captureRouter } = await import("../capture.js");

const OWNER = "cd-owner";
const FW = "cd-field-worker";
const ED = "cd-editor";
const W = uuid();
const DEAL_PROFILE = uuid();
const FIELD_ROLE = uuid();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
    [FIELD_ROLE, ["entity.engagement.read", "event.read"]]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [uuid(), uuid(), uuid(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [uuid(), uuid(), uuid(), OWNER, FW, ED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active)
     values ($1,'deal','Deal','kind','system','workspace',true)`,
    [DEAL_PROFILE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, created_at, updated_at)
     values ($1,$2,$3,$4,'deal','Acme Inc',now(),now())`,
    [DEAL, OWNER, W, DEAL_PROFILE]
  );
}, 120_000);

async function duplicatesFor(user: string) {
  const caller = captureRouter.createCaller({
    authenticated: true,
    userId: user,
    // The space a capture is made in comes from the request, as the header
    // sets it.
    workspaceId: W,
    sessionId: null,
    agentUserId: null,
  } as never);
  return runWithPersonGrantOf(user, () =>
    caller.structure({ text: "Acme Inc renewal call" })
  );
}

describe("a capture's duplicates name only records the reader's role reads", () => {
  it("the control (a system row) is offered the deal as a duplicate", async () => {
    const out = await duplicatesFor(ED);
    expect(JSON.stringify(out.dedupCandidates)).toContain(DEAL);
  });

  it("the Field worker gets no title or id of the deal back", async () => {
    const out = await duplicatesFor(FW);
    const t = JSON.stringify(out);
    expect(t).not.toContain(DEAL);
    // CONTROL: the capture itself still answers.
    expect(out.proposals.length).toBeGreaterThan(0);
  });
});
