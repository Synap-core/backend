/**
 * A START HOLDS AN AGENT TO THE UPDATE DOOR'S ANSWER ON CHECKS
 * (`checksForThePerson`): a criterion of its own checked by evidence, a
 * person or a judge starts at once; one whose check runs a verb is proposed
 * with the whole start, and no session exists until the person says yes.
 * `session.facts` starts at once; `measure.check`, which counts as the
 * session's owner, does only under a key that reads all the owner reads.
 *
 * Real, on PGlite: `createFocusSession` (the one start door behind MCP, Hub
 * REST and tRPC), `updateFocusSession`, the goal filing, the REAL gate
 * (`checkPermissionOrPropose`) with the REAL governance resolver and the seeded
 * default rules. Rows are read back.
 * Stubbed: post-commit delivery, the session room, the agent's declared focus
 * (one PGlite connection: see `governance-seams.pglite.test.ts`).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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
        const db = drizzle(client, { schema });
        // One connection: a read on the module's db inside an open transaction
        // would wait for it for ever.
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
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  return { ...actual, db, getDb: async () => db, eventRepository, sql };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
  getAgentFocusWorkspaceId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/ai-feedback-events.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../ensure-session-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async () => ({ id: globalThis.crypto.randomUUID() }),
    fromProposal: async () => undefined,
  },
}));

import {
  runWithCallingKey,
  runWithDelegatedTurnAgent,
  runWithGrant,
  runWithHeldWritesApproved,
  runWithTurnCallerAgent,
  type KeyGrant,
} from "@synap/database";
import type { SessionCriterion } from "@synap/playbooks";
import {
  eventOutboxDedupeIndexDdl,
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  createFocusSession,
  type CreateFocusSessionParams,
} from "../create-session.js";
import { recheckAnsweredTarget } from "../../../notifications/session-unblock-reactor.js";
import { enrichProposalsForDisplay } from "../../../routers/proposals/display.js";
import { advanceSessionStage } from "../advance-stage.js";
import { evaluateSession } from "../evaluations/evaluate.js";
import { updateFocusSession } from "../update-session.js";

const USER = randomUUID();
const AGENT = randomUUID();
const PROJECT = randomUUID();

const EVIDENCE: SessionCriterion = {
  key: "tests-pass",
  statement: "The tests pass",
  check: { kind: "evidence", evidenceKey: "tests" },
};
const PERSON: SessionCriterion = {
  key: "signoff",
  statement: "The owner signs off",
  check: { kind: "human" },
};
const JUDGE: SessionCriterion = {
  key: "clear",
  statement: "The report is clear",
  check: { kind: "judge" },
};
const VERB: SessionCriterion = {
  key: "list-in-order",
  statement: "The list is in order",
  check: {
    kind: "capability",
    capability: "acme_list_items",
    params: { list: "a" },
  },
};
const MEASURE: SessionCriterion = {
  key: "three-notes",
  statement: "Three notes exist",
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.list",
      params: { profileSlug: "note" },
      threshold: 3,
      comparator: "gte",
    },
  },
};

const FACTS: SessionCriterion = {
  key: "merged",
  statement: "The pull request is merged",
  check: {
    kind: "capability",
    capability: "session.facts",
    params: { fact: "merged" },
  },
};

/** A key that reads all its person reads. */
const FULL: KeyGrant = { scopes: [{ permissions: ["*"] }], clientId: null };
/** A key that works in sessions and reads no note. */
const NARROW: KeyGrant = {
  scopes: [{ permissions: ["session.*", "entity.task.read"] }],
  clientId: null,
};
/** Full in what it may do, limited to one project. */
const ONE_PROJECT: KeyGrant = {
  scopes: [{ permissions: ["*"], projectIds: [PROJECT] }],
  clientId: null,
};

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const start = (p: Partial<CreateFocusSessionParams>) =>
  createFocusSession({
    userId: USER,
    goal: `Work ${randomUUID()}`,
    templateId: null,
    ...p,
  });

const sessions = async () =>
  (
    await q<{ id: string; criteria: SessionCriterion[] }>(
      `select id, criteria from focus_sessions`
    )
  ).rows;

const pending = async () =>
  (
    await q<{
      id: string;
      governance_reason: string | null;
      data: Record<string, unknown> & { data?: Record<string, unknown> };
    }>(
      `select id, governance_reason, data from proposals where status = 'pending'`
    )
  ).rows;

/** The payload a proposal row carries (the gate nests it under `data`). */
const payloadOf = (row: { data: Record<string, unknown> }) =>
  (row.data.data as Record<string, unknown> | undefined) ?? row.data;

async function goal(over: {
  criteria?: unknown[];
  stages?: unknown[];
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
     values ($1, $2, $3, 'Migrate the site', $4::jsonb, '1', 'active', $5::jsonb, now(), now())`,
    [
      id,
      PROJECT,
      USER,
      JSON.stringify(over.stages ? { stages: over.stages } : {}),
      JSON.stringify(over.criteria ?? []),
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(eventOutboxDedupeIndexDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_metadata, created_by_user_id) values ($1, 'Agent', 'a@x', 'agent', $2::jsonb, $3)`,
    [AGENT, JSON.stringify({ agentType: "claude-code" }), USER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [USER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, null, 'Website', 'active', now(), now())`,
    [PROJECT, USER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from project_tracks; delete from proposals; delete from governance_rules;"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
  await h.client!.exec(migration("0346b_governance_own_organise_default.sql"));
});

describe("an agent's start and the checks it declares", () => {
  it("evidence, a person and a judge: it starts at once", async () => {
    const res = await start({
      agentUserId: AGENT,
      criteria: [EVIDENCE, PERSON, JUDGE],
    });
    expect(res.status).toBe("created");
    expect((await sessions()).map((s) => s.criteria.map((c) => c.key))).toEqual(
      [["tests-pass", "signoff", "clear"]]
    );
    expect(await pending()).toEqual([]);
  });

  it("a check that runs a verb: the start is proposed in words, and no session exists", async () => {
    const res = await start({ agentUserId: AGENT, criteria: [EVIDENCE, VERB] });

    expect(res.status).toBe("proposed");
    expect((res as { message: string }).message).toContain(
      "list-in-order is checked by a capability"
    );
    expect(await sessions()).toEqual([]);
    const [row, ...more] = await pending();
    expect(more).toEqual([]);
    expect(row!.governance_reason).toBe("CRITERIA_CHANGE");
    // The person reads the check they are asked about, as it will be stored.
    expect(payloadOf(row!).criteria).toEqual([EVIDENCE, VERB]);
  });

  it("the update door answers the same criterion the same way", async () => {
    const res = await start({ agentUserId: AGENT, criteria: [EVIDENCE] });
    if (res.status !== "created") throw new Error(res.status);

    await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      agentUserId: AGENT,
      criteria: [EVIDENCE, VERB],
    });

    expect((await sessions())[0]!.criteria.map((c) => c.key)).toEqual([
      "tests-pass",
    ]);
    expect((await pending()).map((r) => r.governance_reason)).toEqual([
      "CRITERIA_CHANGE",
    ]);
  });

  it("a person's own start with the same check starts at once", async () => {
    const res = await start({ criteria: [VERB] });
    expect(res.status).toBe("created");
    expect(await pending()).toEqual([]);
  });
});

describe("a check that only reads", () => {
  /** A stored key of the agent's, bound to a space or to none. */
  const key = async (workspaceId: string | null = null) => {
    const id = randomUUID();
    await q(
      `insert into api_keys (id, user_id, workspace_id, is_active) values ($1, $2, $3, true)`,
      [id, AGENT, workspaceId]
    );
    return id;
  };
  const withKey = <T>(
    grant: KeyGrant | null,
    keyId: string | null,
    fn: () => T
  ) => runWithCallingKey(keyId, () => runWithGrant(grant, fn));
  const asAgent = async (
    grant: KeyGrant | null,
    criteria: SessionCriterion[],
    more: Partial<CreateFocusSessionParams> = {}
  ) =>
    withKey(grant, await key(), () =>
      start({ agentUserId: AGENT, criteria, ...more })
    );

  it("the session's recorded facts: it starts at once", async () => {
    expect((await asAgent(FULL, [FACTS])).status).toBe("created");
    expect((await asAgent(NARROW, [FACTS])).status).toBe("created");
    expect(await pending()).toEqual([]);
  });

  it("a measure under a key with full access starts at once", async () => {
    expect((await asAgent(FULL, [MEASURE])).status).toBe("created");
    expect(await pending()).toEqual([]);
  });

  it.each([
    { key: "limited to some kinds", grant: NARROW, more: {} },
    {
      key: "limited to a project",
      grant: ONE_PROJECT,
      more: { projectId: PROJECT },
    },
    { key: "with no grant recorded", grant: null, more: {} },
  ])(
    "a measure under a key $key waits for the person",
    async ({ grant, more }) => {
      expect((await asAgent(grant, [MEASURE], more)).status).toBe("proposed");
      expect(await sessions()).toEqual([]);
    }
  );

  it("a measure under a key of one space waits; under the agent's own it does not", async () => {
    const startWith = (keyId: string | null) =>
      withKey(FULL, keyId, () =>
        start({ agentUserId: AGENT, criteria: [MEASURE] })
      );
    expect((await startWith(await key(randomUUID()))).status).toBe("proposed");
    expect((await startWith(null)).status).toBe("proposed");
    expect((await startWith(await key())).status).toBe("created");
  });

  it("a measure in a turn of the pod's own AI waits, whoever started the turn", async () => {
    const turn = (fn: () => ReturnType<typeof start>) =>
      runWithGrant(FULL, () =>
        runWithDelegatedTurnAgent(
          { operatorUserId: USER, agentUserId: AGENT },
          fn
        )
      );
    const measured = () => start({ agentUserId: AGENT, criteria: [MEASURE] });
    expect((await turn(measured)).status).toBe("proposed");
    expect(
      (await turn(() => runWithTurnCallerAgent(randomUUID(), measured))).status
    ).toBe("proposed");
  });

  it("a held start the person approved keeps the limits it was made with", async () => {
    const replay = (grant: KeyGrant, approvedWith: string | null = null) =>
      runWithHeldWritesApproved(randomUUID(), () =>
        withKey(grant, approvedWith, () =>
          start({ agentUserId: AGENT, criteria: [MEASURE] })
        )
      );
    expect((await replay(FULL)).status).toBe("created");
    expect((await replay(NARROW)).status).toBe("proposed");
    // Approved with the person's own key of one space: not asked again.
    expect((await replay(FULL, await key(randomUUID()))).status).toBe(
      "created"
    );
  });

  it("a start through an AI door gets the same answer", async () => {
    const res = await start({ throughAiDoor: true, criteria: [VERB] });
    expect(res.status).toBe("proposed");
    expect(await sessions()).toEqual([]);
  });

  /** The agent adds the measure to a session it started. */
  const addMeasure = async (
    grant: KeyGrant,
    more: Partial<SessionCriterion> = {}
  ) => {
    const res = await asAgent(grant, [EVIDENCE]);
    if (res.status !== "created") throw new Error(res.status);
    const sessionId = res.session.id;
    await withKey(grant, await key(), () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        criteria: [EVIDENCE, { ...MEASURE, ...more }],
      })
    );
    const row = (await sessions()).find((s) => s.id === sessionId)!;
    return { sessionId, keys: row.criteria.map((c) => c.key) };
  };
  const gradesOf = async (sessionId: string) =>
    (
      await q(`select id from session_evaluations where session_id = $1`, [
        sessionId,
      ])
    ).rows;

  it("the update door gives the same two answers", async () => {
    expect((await addMeasure(FULL)).keys).toEqual([
      "tests-pass",
      "three-notes",
    ]);
    expect((await addMeasure(NARROW)).keys).toEqual(["tests-pass"]);
  });

  it("the person is told whose reach a waiting measure counts with", async () => {
    await asAgent(NARROW, [MEASURE]);
    await asAgent(NARROW, [VERB]);
    const { rows } = await q<Record<string, unknown>>(
      `select id, status, proposal_type as "proposalType", target_type as "targetType", target_id as "targetId",
              data, workspace_id as "workspaceId", project_id as "projectId", session_id as "sessionId",
              agent_user_id as "agentUserId", created_by as "createdBy", governance_reason as "governanceReason",
              created_at as "createdAt", updated_at as "updatedAt"
         from proposals where status = 'pending' order by created_at`
    );
    const shown = await enrichProposalsForDisplay(rows as never, USER);
    const told = shown.map((p) =>
      JSON.stringify(p).includes("counts everything you can read")
    );
    expect(told.sort()).toEqual([false, true]);
  });

  it("a measure that waits is graded by no door before the yes", async () => {
    const { sessionId } = await addMeasure(NARROW, { stageKey: "work" });

    expect(
      await recheckAnsweredTarget({
        subjectId: sessionId,
        data: {
          sessionId,
          value: "yes",
          unblocksTarget: { criterion: MEASURE.key },
          answeredAt: new Date().toISOString(),
        },
      })
    ).toBe(false);
    await evaluateSession({ sessionId, userId: USER });

    const playbookId = randomUUID();
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
       values ($1, null, $2, 'Tidy', 'Tidy it', 'is-agent', $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
      [
        playbookId,
        USER,
        JSON.stringify([
          { key: "work", name: "Work" },
          { key: "review", name: "Review", gate: { kind: "check" } },
        ]),
      ]
    );
    await q(
      `update focus_sessions set playbook_id = $2, current_stage = 'work' where id = $1`,
      [sessionId, playbookId]
    );
    await advanceSessionStage({
      session: {
        id: sessionId,
        currentStage: "work",
        workspaceId: null,
        projectId: null,
        channelId: null,
        playbookId,
        subjectEntityId: null,
      },
      toStage: "review",
      userId: USER,
      agentUserId: null,
      stageWrite: "door",
    });

    expect(await gradesOf(sessionId)).toEqual([]);
  });

  it("a start from a playbook that needs the person's yes names its space", async () => {
    const templateId = randomUUID();
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
       values ($1, null, $2, 'Tidy', 'Tidy it', 'is-agent', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
      [templateId, USER]
    );
    await expect(
      start({ agentUserId: AGENT, templateId, criteria: [VERB] })
    ).rejects.toThrow('a start from "Tidy"');
    expect(await sessions()).toEqual([]);
    expect(await pending()).toEqual([]);
  });
});

describe("a check the goal asks is the goal's, not the agent's", () => {
  it("a goal criterion named by its key starts at once", async () => {
    const trackId = await goal({ criteria: [MEASURE] });
    const res = await start({
      agentUserId: AGENT,
      trackId,
      criteria: [EVIDENCE],
      goalCriterionKeys: [MEASURE.key],
    });
    expect(res.status).toBe("created");
    expect((await sessions())[0]!.criteria.map((c) => c.key)).toEqual([
      "tests-pass",
      "three-notes",
    ]);
  });

  it("a step's pinned check starts at once, also when another step uses its key", async () => {
    const trackId = await goal({
      stages: [
        {
          key: "draft",
          name: "Draft",
          criteria: [{ ...MEASURE, statement: "One note exists" }],
        },
        { key: "ship", name: "Ship", criteria: [MEASURE] },
      ],
    });
    const res = await start({
      agentUserId: AGENT,
      trackId,
      trackStage: "ship",
      criteria: [MEASURE],
    });
    expect(res.status).toBe("created");
    expect(await pending()).toEqual([]);
  });

  it("another check under the goal's key is the agent's own: proposed", async () => {
    const trackId = await goal({ criteria: [MEASURE] });
    const res = await start({
      agentUserId: AGENT,
      trackId,
      criteria: [{ ...VERB, key: MEASURE.key, fromGoal: trackId }],
    });
    expect(res.status).toBe("proposed");
    expect(await sessions()).toEqual([]);
  });
});
