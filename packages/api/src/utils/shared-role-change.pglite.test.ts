/**
 * Who changes a shared role (`shared-role-change.ts`), at the real doors with
 * the real gate, on PGlite: `entities.updateFacet`, `detachFacet`, the status
 * door and a playbook step that goes through it.
 *
 * Rows rule out: a change by somebody who only reads where the role is used,
 * judged by the seat they hold somewhere else; a seat reaching a record its
 * holder cannot open; a wider right to take a role off; a request that nobody
 * may approve; a change of whose role it is.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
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
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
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
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("./chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("./audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("./domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("./split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

// A process whose second step moves the lead (its tables are not under test).
vi.mock("@synap/jobs/utils/session-process.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadSessionProcess: vi.fn(async () => ({
    stages: [
      { key: "first", name: "First" },
      { key: "second", name: "Second", subjectStatus: "qualified" },
    ],
    profileSlug: "lead",
    statusProperty: "stage",
    humanOnlyStatuses: [],
  })),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../routers/entities.js";
import { moveStatus } from "../services/lifecycle/move-status.js";
import { writeStageSubjectStatus } from "../services/focus-sessions/stage-subject-status.js";
import { dispatchProposalApproval } from "../routers/proposals/execution-registry.js";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { computeCanReviewApproval } from "../routers/proposals/review-authority.js";
import { auditLog } from "./audit-log.js";
import { eq, proposals, runWithActingAgent } from "@synap/database";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";

const [AUTHOR, CLIENTS_EDITOR, WORK_EDITOR, VIEWER, STRANGER, GUEST, ADMIN] =
  Array.from({ length: 7 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
const CLIENTS = randomUUID(); // the role's home
const WORK = randomUUID(); // the role is granted to it
const ELSEWHERE = randomUUID(); // does not use the role
const PRIVATE = randomUUID(); // the author's own
const POD = randomUUID();
const PERSON_KIND = randomUUID();
const LEAD = randomUUID();
const STAGE = randomUUID();
/** Each person's own agent. */
const agentOf = new Map<string, string>();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [
    AUTHOR,
    CLIENTS_EDITOR,
    WORK_EDITOR,
    VIEWER,
    STRANGER,
    GUEST,
    ADMIN,
  ]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    if (id !== GUEST)
      await q(
        `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
        [randomUUID(), id]
      );
    const agent = randomUUID();
    agentOf.set(id, agent);
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [agent, `${agent}@x.test`, id]
    );
  }
  for (const [id, name, slug] of [
    [CLIENTS, "Clients", null],
    [WORK, "Client work", null],
    [ELSEWHERE, "Elsewhere", null],
    [PRIVATE, "Private", null],
    [POD, "Pod", POD_ADMIN_SYSTEM_SLUG],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, $2, $3, $4, '{}'::jsonb)`,
      [id, name, AUTHOR, slug]
    );
  for (const [ws, user, role] of [
    [CLIENTS, AUTHOR, "owner"],
    [PRIVATE, AUTHOR, "owner"],
    [CLIENTS, CLIENTS_EDITOR, "editor"],
    [CLIENTS, VIEWER, "viewer"],
    [WORK, WORK_EDITOR, "editor"],
    // They edit where the role is not used, and only read where it is.
    [ELSEWHERE, VIEWER, "editor"],
    [ELSEWHERE, WORK_EDITOR, "viewer"],
    [ELSEWHERE, STRANGER, "owner"],
    [POD, ADMIN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, workspace_id, is_active)
     values ($1, 'person', 'Person', 'system', 'kind', 'pod', null, true),
            ($2, 'lead', 'Lead', 'shared', 'role', 'pod', $3, true)`,
    [PERSON_KIND, LEAD, CLIENTS]
  );
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
    [LEAD, WORK]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'stage', 'enum', $2::jsonb)`,
    [
      STAGE,
      JSON.stringify({
        enumOptions: [
          { key: "new", label: "New", category: "open" },
          { key: "qualified", label: "Qualified", category: "active" },
        ],
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [LEAD, STAGE]
  );
  // A field that holds a secret.
  const pin = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type) values ($1, 'pin', 'secret')`,
    [pin]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
    [PERSON_KIND, pin]
  );
  registerApproveExecutors();
}, 120_000);

/** A person the author made a lead of; in no space unless said. */
async function newLead(workspaceId: string | null = null) {
  const entityId = randomUUID();
  const facetId = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'person', 'Ada', '{}')`,
    [entityId, AUTHOR, workspaceId, PERSON_KIND]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, properties, metadata)
     values ($1, $2, $3, $4, null, 'new', 'open', '{"stage":"new"}', '{}')`,
    [facetId, entityId, LEAD, AUTHOR]
  );
  return { entityId, facetId };
}
const roleOf = async (facetId: string) =>
  (
    await q<{
      status: string;
      properties: Record<string, unknown>;
      user_id: string;
      workspace_id: string | null;
      deleted_at: unknown;
    }>(
      `select status, properties, user_id, workspace_id, deleted_at from entity_facets where id = $1`,
      [facetId]
    )
  ).rows[0]!;

const as = async (
  userId: string,
  workspaceId: string | null = null,
  agentUserId?: string
) =>
  entitiesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);

const db = async () => (await h.init()) as typeof import("@synap/database").db;
const proposalOf = async (id: string) =>
  (await (await db()).select().from(proposals).where(eq(proposals.id, id)))[0]!;
/** Somebody the pod lets decide it says yes, and the yes holds. */
async function somebodyApproves(id: string): Promise<string> {
  const refused: string[] = [];
  for (const userId of [CLIENTS_EDITOR, WORK_EDITOR, AUTHOR, ADMIN]) {
    const proposal = await proposalOf(id);
    const verdict = await computeCanReviewApproval({
      proposal,
      userId,
      roster: true,
      purpose: "approve",
    });
    if (!verdict.allowed) continue;
    try {
      await dispatchProposalApproval(
        {
          proposal,
          payload: proposal.data,
          userId,
          input: { proposalId: id },
          ctx: { db: await db(), authenticated: true, userId },
          deps: {
            db: await db(),
            emitProposalReviewed: () => undefined,
            reportProposalOutcome: () => undefined,
            stampProjectMembership: async () => undefined,
            resolveMessagingAccountForPlatform: async () => null,
          },
        } as never,
        async () => undefined
      );
      return userId;
    } catch (err) {
      refused.push(String(err));
    }
  }
  throw new Error(`nobody can approve it: ${refused.join(" | ")}`);
}

const MAY = [
  ["whoever added it", AUTHOR, null],
  ["an editor of the role's own space", CLIENTS_EDITOR, CLIENTS],
  ["an editor of a space the role is granted to", WORK_EDITOR, WORK],
  ["the same editor, standing in no space", WORK_EDITOR, null],
  ["the same editor, standing where they only read", WORK_EDITOR, ELSEWHERE],
  ["a pod admin", ADMIN, null],
] as const;

describe("a shared role is changed by whoever edits in a space that uses it", () => {
  it.each(MAY)("%s changes and moves it", async (_who, user, lens) => {
    const { facetId } = await newLead();
    const caller = await as(user, lens);
    await caller.updateFacet({ facetId, properties: { note: "called" } });
    await caller.updateFacet({ facetId, status: "qualified" });
    expect(await roleOf(facetId)).toMatchObject({
      status: "qualified",
      properties: { note: "called" },
      // Still whose it was, and still in no space.
      user_id: AUTHOR,
      workspace_id: null,
      deleted_at: null,
    });
  });

  it.each([
    ["a viewer there who edits elsewhere", VIEWER, ELSEWHERE, "FORBIDDEN"],
    ["a viewer there", VIEWER, CLIENTS, "FORBIDDEN"],
    ["a member of no space that uses it", STRANGER, ELSEWHERE, "NOT_FOUND"],
    ["a guest", GUEST, null, "NOT_FOUND"],
  ] as const)("%s does not", async (_who, user, lens, code) => {
    const { facetId, entityId } = await newLead();
    const before = await roleOf(facetId);
    const caller = await as(user, lens);
    for (const change of [
      { properties: { note: "x" } },
      { status: "qualified" },
    ])
      await expect(
        caller.updateFacet({ facetId, ...change })
      ).rejects.toMatchObject({ code });
    expect(
      await moveStatus({
        entityId,
        facetId,
        to: "qualified",
        actor: { kind: "human", userId: user },
        workspaceId: lens,
      })
    ).toMatchObject({ status: "refused" });
    expect(await roleOf(facetId)).toEqual(before);
  });

  it("a seat does not reach a record they cannot open", async () => {
    const { facetId } = await newLead(PRIVATE);
    const before = await roleOf(facetId);
    await expect(
      (await as(CLIENTS_EDITOR, CLIENTS)).updateFacet({
        facetId,
        status: "qualified",
      })
    ).rejects.toThrow();
    expect(await roleOf(facetId)).toEqual(before);
  });

  it("an archived space gives no seat", async () => {
    const { facetId } = await newLead();
    await q(`update workspaces set archived_at = now() where id = $1`, [WORK]);
    try {
      await expect(
        (await as(WORK_EDITOR)).updateFacet({ facetId, status: "qualified" })
      ).rejects.toThrow();
      expect((await roleOf(facetId)).status).toBe("new");
    } finally {
      await q(`update workspaces set archived_at = null where id = $1`, [WORK]);
    }
  });

  it("taking it off stays with whoever added it and pod admins", async () => {
    const { facetId } = await newLead();
    for (const [user, lens] of [
      [CLIENTS_EDITOR, CLIENTS],
      [WORK_EDITOR, WORK],
    ] as const)
      await expect(
        (await as(user, lens)).detachFacet({ facetId })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("not take it off"),
      });
    expect((await roleOf(facetId)).deleted_at).toBeNull();
    await (await as(ADMIN)).detachFacet({ facetId });
    expect((await roleOf(facetId)).deleted_at).not.toBeNull();
  });
});

describe("the person wearing the role is corrected by the same people", () => {
  const recordOf = async (id: string) =>
    (
      await q<{
        title: string;
        user_id: string;
        workspace_id: string | null;
        properties: Record<string, unknown>;
        deleted_at: unknown;
      }>(
        `select title, user_id, workspace_id, properties, deleted_at from entities where id = $1`,
        [id]
      )
    ).rows[0]!;
  const correction = {
    title: "Ada King",
    properties: { phone: "+33 1", email: "ada@x.test" },
  };
  const corrected = {
    title: "Ada King",
    user_id: AUTHOR,
    workspace_id: null,
    properties: { phone: "+33 1", email: "ada@x.test" },
    deleted_at: null,
  };
  const FIELDS_MAY = MAY.filter(([, user]) => user !== ADMIN);

  it.each(FIELDS_MAY)(
    "%s corrects name, phone and email",
    async (_who, user, lens) => {
      const { entityId } = await newLead();
      await (await as(user, lens)).update({ id: entityId, ...correction });
      expect(await recordOf(entityId)).toEqual(corrected);
    }
  );

  it("several at once, too", async () => {
    const ids = [await newLead(), await newLead()].map((l) => l.entityId);
    const out = await (
      await as(WORK_EDITOR, WORK)
    ).updateMany({
      items: ids.map((id) => ({ id, patch: { title: "Ada King" } })),
    });
    expect(out.applied).toEqual(ids);
  });

  it.each([
    ["a viewer there who edits elsewhere", VIEWER, ELSEWHERE, "FORBIDDEN"],
    ["a viewer there", VIEWER, CLIENTS, "FORBIDDEN"],
    ["a member of no space that uses it", STRANGER, ELSEWHERE, "NOT_FOUND"],
    ["a guest", GUEST, null, "NOT_FOUND"],
  ] as const)("%s does not", async (_who, user, lens, code) => {
    const { entityId } = await newLead();
    const before = await recordOf(entityId);
    await expect(
      (await as(user, lens)).update({ id: entityId, ...correction })
    ).rejects.toMatchObject({ code });
    expect(await recordOf(entityId)).toEqual(before);
  });

  it("the right ends with the role", async () => {
    const { entityId, facetId } = await newLead();
    const caller = await as(WORK_EDITOR, WORK);
    await caller.update({ id: entityId, title: "Ada K." });
    await (await as(AUTHOR)).detachFacet({ facetId });
    await expect(
      caller.update({ id: entityId, ...correction })
    ).rejects.toThrow();
    expect((await recordOf(entityId)).title).toBe("Ada K.");
  });

  it("taken off between the question and the write, nothing is written", async () => {
    const { entityId, facetId } = await newLead();
    vi.mocked(auditLog).mockImplementationOnce(async () => {
      await q(`update entity_facets set deleted_at = now() where id = $1`, [
        facetId,
      ]);
      return null as never;
    });
    await expect(
      (await as(WORK_EDITOR, WORK)).update({ id: entityId, ...correction })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await recordOf(entityId)).title).toBe("Ada");
  });

  it("nothing but its fields: the rest stays its owner's", async () => {
    const { entityId } = await newLead();
    const before = await recordOf(entityId);
    const caller = await as(WORK_EDITOR, WORK);
    for (const act of [
      () => caller.delete({ id: entityId }),
      () => caller.update({ id: entityId, global: true }),
      () => caller.update({ id: entityId, homeWorkspaceId: WORK }),
      () => caller.update({ id: entityId, documentId: null }),
      () =>
        caller.update({
          id: entityId,
          title: "Ada King",
          properties: { sourceFileDocumentId: randomUUID() },
        }),
      () =>
        caller.update({
          id: entityId,
          properties: { phone: "1", doNotContact: false },
        }),
      () => caller.update({ id: entityId, properties: { pin: "1234" } }),
    ])
      await expect(act()).rejects.toThrow();
    const moved = await caller.moveToWorkspace({
      entityIds: [entityId],
      workspaceId: WORK,
    });
    expect(moved.moved).toEqual([]);
    expect(await recordOf(entityId)).toEqual(before);
  });

  it("their agent corrects it, or asks where somebody can say yes", async () => {
    const { entityId } = await newLead();
    const agentUserId = agentOf.get(WORK_EDITOR)!;
    const caller = await as(WORK_EDITOR, WORK, agentUserId);
    const out = (await runWithActingAgent(agentUserId, () =>
      caller.update({
        id: entityId,
        ...correction,
        agentUserId,
        source: "agent",
      })
    )) as { status: string; proposalId?: string };
    if (out.status === "proposed") await somebodyApproves(out.proposalId!);
    expect(await recordOf(entityId)).toEqual(corrected);
  });
});

describe("a playbook step that moves the lead", () => {
  const step = async (entityId: string, userId: string, lens: string) =>
    writeStageSubjectStatus({
      session: {
        id: randomUUID(),
        playbookId: null,
        subjectEntityId: entityId,
        workspaceId: lens,
      },
      toStage: "second",
      userId,
    });

  it.each([
    ["an editor of the role's own space", CLIENTS_EDITOR, CLIENTS],
    ["an editor of a space the role is granted to", WORK_EDITOR, WORK],
  ])("moves it for %s", async (_who, user, lens) => {
    const { entityId, facetId } = await newLead();
    expect(await step(entityId, user, lens)).toMatchObject({
      status: "written",
    });
    expect((await roleOf(facetId)).status).toBe("qualified");
  });

  it("does not for a viewer, and says why", async () => {
    const { entityId, facetId } = await newLead();
    expect(await step(entityId, VIEWER, CLIENTS)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining(
        "somebody who can edit in a space that uses it"
      ),
    });
    expect((await roleOf(facetId)).status).toBe("new");
  });
});

describe("an agent acts through its person", () => {
  const change = async (user: string, lens: string | null, facetId: string) => {
    const agentUserId = agentOf.get(user)!;
    const caller = await as(user, lens, agentUserId);
    return (await runWithActingAgent(agentUserId, () =>
      caller.updateFacet({
        facetId,
        properties: { note: "agent" },
        agentUserId,
        source: "agent",
      })
    )) as { status: string; proposalId?: string };
  };

  it.each([
    ["whoever added it", AUTHOR, CLIENTS],
    ["an editor of the role's own space", CLIENTS_EDITOR, CLIENTS],
    ["an editor of a space the role is granted to", WORK_EDITOR, ELSEWHERE],
  ])(
    "for %s: applied, or filed so somebody can say yes",
    async (_who, user, lens) => {
      const { facetId } = await newLead();
      const out = await change(user, lens, facetId);
      if (out.status === "proposed") {
        expect((await roleOf(facetId)).properties).not.toHaveProperty("note");
        // Filed in a space that uses the role, never where the agent stands.
        expect([CLIENTS, WORK]).toContain(
          (await proposalOf(out.proposalId!)).workspaceId
        );
        await somebodyApproves(out.proposalId!);
      }
      expect((await roleOf(facetId)).properties).toHaveProperty(
        "note",
        "agent"
      );
    }
  );

  it.each([
    ["a viewer", VIEWER, ELSEWHERE],
    ["somebody outside", STRANGER, ELSEWHERE],
  ])(
    "for %s: nothing is changed and nothing is filed",
    async (_who, user, lens) => {
      const { facetId } = await newLead();
      const before = await roleOf(facetId);
      const filed = async () =>
        (await q(`select id from proposals`)).rows.length;
      const had = await filed();
      await expect(change(user, lens, facetId)).rejects.toThrow();
      expect(await roleOf(facetId)).toEqual(before);
      expect(await filed()).toBe(had);
    }
  );
});
