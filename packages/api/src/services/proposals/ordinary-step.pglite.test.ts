/**
 * A tap inside a trusted app that lets a process GO ON TO ITS NEXT STEP, on
 * PGlite (founder, 31 Dec 2026). The rule is `ordinary-step.ts`, asked by
 * `ordinaryApprovalVerdict`; the door is `approveOrdinaryInApp`, which runs the
 * REAL `applyProposalApproval`.
 *
 * Real: PGlite with every table, both halves of the rule, the run and its
 * playbook, the "safe run" rule (`worksInsideThePod`,
 * `preApprovalEligibility`), the verdict, the grant fence, the approval door.
 *
 * Seams replaced: as in `ordinary-run.pglite.test.ts` (trust, the review
 * ladder, the person's sight of the playbook, capability links, the capability
 * registry). The gate's executor is a probe; its own suite is
 * `playbook-stage-gate-executor.test.ts`.
 *
 * Every refusal is the admitted step with ONE thing changed.
 *
 * NOT covered: what the run does after it goes on.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** What the pod admin lets people approve inside the app. */
  decides: ["changes", "followups", "imports"],
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  app: null as null | Record<string, unknown>,
  trusted: true,
  ran: [] as string[],
  visible: true,
  /** Capabilities linked to the playbook, and to the session itself. */
  granted: { playbook: [] as unknown[], session: [] as unknown[] },
  edges: [] as unknown[],
  verbKind: "read" as string,
  registryFails: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: () => ({
    findFirst: async (table: unknown, o: { where: unknown }) =>
      (await (h.db as any).select().from(table).where(o.where).limit(1))[0] ??
      null,
  }),
}));
vi.mock("../../routers/oauth/app-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPersonTokenApp: async () => h.app,
  podAppTrustNow: async () =>
    h.trusted ? { documentSha256: "aaa", decides: h.decides } : null,
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => ({ allowed: true, reason: "owner" }),
  })
);
vi.mock("../playbooks/resolve-playbook-name.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePlaybookByIdVisible: async (o: { playbookId: string }) =>
    h.visible ? { id: o.playbookId } : null,
}));
vi.mock("../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLinksFor: async (_userId: string, type: string) =>
    type === "session" ? h.edges : [],
  resolveGrantedCapabilities: async (
    _edges: unknown,
    o: { fromType: "playbook" | "session" }
  ) => h.granted[o.fromType],
}));
vi.mock("../playbooks/run-tool-profile.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defaultDeps: {
    readRegistry: async () => {
      if (h.registryFails) throw new Error("registry down");
      return {
        index: new Map([["fetch_record", [{ verbKind: h.verbKind }]]]),
        capabilities: [],
      };
    },
  },
}));

import { runWithGrant, setSessionStatus, type KeyGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { approveOrdinaryInApp } from "../../routers/proposals/approve-in-app.js";
import { registerProposalExecutor } from "../../routers/proposals/execution-registry.js";
import {
  isOrdinaryShape,
  ordinaryApprovalVerdict,
  type OrdinaryProposalRow,
} from "./ordinary-approval.js";
import { isOrdinaryStepShape } from "./ordinary-step.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const W = randomUUID(); // the space the connection was granted
const W2 = randomUUID(); // another space of the person's
const APP = `app_${randomUUID()}`;
let PERSON = randomUUID();

registerProposalExecutor({
  key: "focus_session/playbook.stage_gate",
  async execute({ proposal }) {
    h.ran.push(proposal.id);
    return { success: true };
  },
});

type Bag = Record<string, unknown>;
const STAGES = (): Bag[] => [
  { key: "prepare", name: "Préparer", category: "started", criteria: [] },
  {
    key: "check",
    name: "Vérifier",
    category: "started",
    gate: { kind: "human" },
  },
  { key: "finish", name: "Finir", category: "completed" },
];
/** The stages with one of them changed. */
const withStage = (key: string, extra: Bag): Bag[] =>
  STAGES().map((s) => (s.key === key ? { ...s, ...extra } : s));

const SYNAP_AI = {
  executor: "is-agent",
  agentUserId: null,
  via: "default",
  passedOver: null,
};

const TOOL_CHECK = [
  { key: "k", check: { kind: "capability", capability: "x.run" } },
];

/** What one gate stands on; a case changes one thing of it. */
interface Over {
  /** The playbook as it is now. */
  live?: Bag;
  /** The copy the run started with. */
  snapshot?: Bag | null;
  run?: Bag;
  session?: Bag;
  /** What its pause waits on; null = a pause that says nothing. */
  hold?: Bag | null;
  data?: Bag;
  row?: Partial<OrdinaryProposalRow>;
}

async function gate(over: Over = {}): Promise<OrdinaryProposalRow> {
  const playbookId = randomUUID();
  const sessionId = randomUUID();
  const runId = randomUUID();
  const definition: Bag = {
    stages: STAGES(),
    tools: ["fetch_record"],
    runner: null,
    criteria: [],
  };
  const live: Bag = {
    ...definition,
    workspaceId: W,
    executor: "is-agent",
    status: "active",
    ...over.live,
  };
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, stages, tools, criteria, runner, version, executor, status, created_at, updated_at)
     values ($1,$2,$3,$4,'Open it','[]'::jsonb,'{"kind":"none"}'::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,1,$9,$10,now(),now())`,
    [
      playbookId,
      live.workspaceId,
      PERSON,
      `Chantier ${playbookId}`,
      JSON.stringify(live.stages),
      JSON.stringify(live.tools),
      JSON.stringify(live.criteria),
      JSON.stringify(live.runner),
      live.executor,
      live.status,
    ]
  );
  const session: Bag = {
    userId: PERSON,
    workspaceId: W,
    status: "paused",
    currentStage: "check",
    trackId: null,
    agentIds: [],
    criteria: [],
    metadata: {},
    ...over.session,
  };
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, playbook_id, current_stage, track_id, agent_ids, criteria, metadata, created_at, started_at, updated_at)
     values ($1,$2,$3,'s','g',$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,now(),now(),now())`,
    [
      sessionId,
      session.userId,
      session.workspaceId,
      session.status,
      playbookId,
      session.currentStage,
      session.trackId,
      session.agentIds,
      JSON.stringify(session.criteria),
      JSON.stringify(session.metadata),
    ]
  );
  if (over.hold !== null) {
    const transitionId = randomUUID();
    await q(
      `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
       values ($1,$2::jsonb,now())`,
      [
        transitionId,
        JSON.stringify({
          transitionId,
          subjectType: "focus_session",
          subjectId: sessionId,
          from: "active",
          to: session.status,
          category: "paused",
          userId: PERSON,
          workspaceId: W,
          hold: {
            on: "decision",
            ref: "stage:check",
            resumeTo: "active",
            since: new Date().toISOString(),
            ...over.hold,
          },
        }),
      ]
    );
  }
  const run: Bag = {
    workspaceId: W,
    playbookId,
    executor: "is-agent",
    status: "running",
    input: { estimate: "D-12" },
    runOn: SYNAP_AI,
    externalAgent: null,
    agentUserId: null,
    ...over.run,
  };
  const orNull = (v: unknown) => (v === null ? null : JSON.stringify(v));
  await q(
    `insert into playbook_runs (id, workspace_id, playbook_id, session_id, executor, status, input, run_on, external_agent, agent_user_id, definition_snapshot, created_by, started_at)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11::jsonb,$12,now())`,
    [
      runId,
      run.workspaceId,
      run.playbookId,
      sessionId,
      run.executor,
      run.status,
      JSON.stringify(run.input),
      orNull(run.runOn),
      orNull(run.externalAgent),
      run.agentUserId,
      over.snapshot === null
        ? null
        : JSON.stringify({ version: 1, ...definition, ...over.snapshot }),
      PERSON,
    ]
  );
  return {
    id: randomUUID(),
    status: "pending",
    workspaceId: W,
    targetType: "focus_session",
    targetId: sessionId,
    proposalType: "playbook.stage_gate",
    sessionId,
    data: {
      sessionId,
      stageKey: "check",
      stageName: "Vérifier",
      playbookId,
      playbookRunId: runId,
      fromStage: "prepare",
      targetName: "Vérifier for D-12",
      changeType: "stage_gate",
      source: "agent",
      sourceId: PERSON,
      summary: "Approve step",
      correlationId: randomUUID(),
      ...over.data,
    },
    ...over.row,
  };
}

const GRANT: KeyGrant = {
  clientId: APP,
  scopes: [{ permissions: ["proposal.approve_ordinary"], workspaceIds: [W] }],
};

const verdict = (row: OrdinaryProposalRow) =>
  runWithGrant(GRANT, () =>
    ordinaryApprovalVerdict({
      proposal: row,
      userId: PERSON,
      ctx: { agentUserId: null },
      roster: false,
    })
  );
const admitted = async (over?: Over) =>
  expect(await verdict(await gate(over))).toMatchObject({
    ok: true,
    kind: "steps",
  });
const refused = async (over: Over, why = "step_needs_the_sheet") =>
  expect(await verdict(await gate(over))).toEqual({ ok: false, why });

async function tap(row: OrdinaryProposalRow, expectedRevision = 0) {
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, created_at, updated_at)
     values ($1,'pending',$2,$3,$4,$5::jsonb,'[]'::jsonb,'[]'::jsonb,$6,now(),now())`,
    [
      row.id,
      row.proposalType,
      row.targetType,
      row.targetId,
      JSON.stringify(row.data),
      row.workspaceId,
    ]
  );
  return runWithGrant(GRANT, () =>
    approveOrdinaryInApp({
      ctx: { authenticated: true, userId: PERSON, agentUserId: null } as never,
      userId: PERSON,
      proposalId: row.id,
      expectedRevision,
      roster: false,
    })
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 60_000);

beforeEach(async () => {
  h.decides = ["changes", "followups", "imports"];
  PERSON = randomUUID();
  h.ran.length = 0;
  h.trusted = true;
  h.visible = true;
  h.granted = { playbook: [], session: [] };
  h.edges = [];
  h.verbKind = "read";
  h.registryFails = false;
  h.app = {
    publicId: APP,
    name: "Menteo",
    mode: "oauth",
    oauthClientId: "https://menteo.example/client.json",
    ownerUserId: PERSON,
  };
  await q(`delete from apps`);
  await q(
    `insert into apps (id, owner_user_id, public_id, name, metadata) values ($1,$2,$3,'Menteo','{}'::jsonb)`,
    [randomUUID(), PERSON, APP]
  );
});

describe("one step: the tap lets it go on", () => {
  it("applies through the door, and only on what the person saw", async () => {
    const row = await gate();
    expect((await tap(row)).success).toBe(true);
    expect(h.ran).toEqual([row.id]);
    await expect(tap(await gate(), 1)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.ran).toEqual([row.id]);
  });

  it("a refused one opens the pod's page, and nothing runs", async () => {
    await expect(
      tap(await gate({ live: { tools: ["send_message"] } }))
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: expect.objectContaining({
        reasonCode: "OPEN_THE_SHEET",
        why: "step_needs_the_sheet",
      }),
    });
    expect(h.ran).toEqual([]);
  });

  it("a run the pod found waiting a long time; one an agent asked for", async () => {
    await admitted({ session: { status: "stale" } });
    const asked = randomUUID();
    await admitted({
      run: { agentUserId: asked },
      session: { agentIds: [asked] },
    });
  });

  it("a child that only came from another run", async () => {
    const row = await gate();
    const parent = await gate();
    h.edges = [
      {
        linkType: "spawned_from",
        fromId: row.targetId,
        toId: parent.targetId,
        metadata: {},
      },
    ];
    expect(await verdict(row)).toMatchObject({ ok: true });
  });

  it("an app that is not trusted does not", async () => {
    h.trusted = false;
    await refused({}, "app_not_trusted");
  });

  it("an app where follow-ups are turned off does not", async () => {
    h.decides = ["changes", "imports"];
    await refused({}, "turned_off_here");
    h.decides = ["followups"];
    await admitted();
  });
});

describe("the request: any key that is not a gate's", () => {
  it.each<[string, Over]>([
    [
      "it takes a finished record out of its status",
      { data: { reopens: { from: "paid", to: "draft", label: "x" } } },
    ],
    ["a goal's step", { data: { trackId: randomUUID() } }],
    ["another session than its target", { data: { sessionId: randomUUID() } }],
    ["operations", { data: { operations: [{ op: "create_entity" }] } }],
    ["another change", { data: { changeType: "update" } }],
    ["no step", { data: { stageKey: "" } }],
    ["a key nobody knows", { data: { frobnicate: true } }],
    ["no target", { row: { targetId: null } }],
  ])("%s", async (_what, over) => {
    await refused(over, "not_ordinary");
  });

  it("only this door, and the five doors' own shape still refuses it", async () => {
    const row = await gate();
    expect(isOrdinaryStepShape(row)).toBe(true);
    expect(isOrdinaryStepShape({ ...row, targetType: "track" })).toBe(false);
    expect(
      isOrdinaryStepShape({ ...row, proposalType: "dev.deploy_approval" })
    ).toBe(false);
    expect(isOrdinaryShape(row)).toBe(false);
  });

  it("another space than the one granted", async () => {
    await refused({ row: { workspaceId: W2 } }, "not_granted_here");
  });
});

describe("the run it holds", () => {
  it.each<[string, Over]>([
    ["someone else's", { session: { userId: randomUUID() } }],
    ["of another space", { session: { workspaceId: W2 } }],
    ["one that is going on already", { session: { status: "active" } }],
    ["one that ended", { session: { status: "closed" } }],
    [
      "one that stands on another step",
      { session: { currentStage: "finish" } },
    ],
    ["one of a goal", { session: { trackId: randomUUID() } }],
    [
      "a step of another run",
      { session: { metadata: { stageOf: { sessionId: "x" } } } },
    ],
    [
      "one someone else was added to",
      { session: { agentIds: [randomUUID()] } },
    ],
    ["one checked by a tool", { session: { criteria: TOOL_CHECK } }],
    ["with no live run", { run: { status: "completed" } }],
    ["whose run is of another space", { run: { workspaceId: W2 } }],
    ["whose run is of another playbook", { run: { playbookId: randomUUID() } }],
    ["whose run is an agent's", { run: { executor: "external-agent" } }],
    [
      "whose run an agent took",
      { run: { runOn: { ...SYNAP_AI, agentUserId: randomUUID() } } },
    ],
    [
      "whose run was chosen for an agent",
      { run: { runOn: { ...SYNAP_AI, executor: "external-agent" } } },
    ],
    ["whose run says no one", { run: { runOn: null } }],
    [
      "whose run has an outside task",
      { run: { externalAgent: { status: "running" } } },
    ],
    [
      "whose steps were given to someone",
      { run: { input: { stageRunners: { finish: { role: "dev" } } } } },
    ],
    ["whose run kept no copy", { snapshot: null }],
  ])("%s", async (_what, over) => {
    await refused(over);
  });

  it.each<[string, Bag | null]>([
    ["someone paused by hand", { on: "unspecified", ref: null }],
    ["that waits for a person", { on: "person", ref: `person:${W2}` }],
    ["that waits for the decision on another step", { ref: "stage:finish" }],
    ["that waits for a decision nobody named", { ref: null }],
    ["held on the step by something else than its decision", { on: "thing" }],
    ["whose pause says nothing", null],
  ])("one %s", async (_what, hold) => {
    await refused({ hold });
  });

  it("one resumed, then paused by hand while the request waited", async () => {
    const row = await gate();
    expect(await verdict(row)).toMatchObject({ ok: true });
    const by = { kind: "human" as const, userId: PERSON };
    const move = (from: "active" | "paused", to: "active" | "paused") =>
      setSessionStatus(h.db as never, {
        sessionId: row.targetId!,
        from,
        to,
        actor: by,
      });
    await move("paused", "active");
    await move("active", "paused");
    await expect(tap(row)).rejects.toMatchObject({
      cause: expect.objectContaining({ why: "step_needs_the_sheet" }),
    });
    expect(h.ran).toEqual([]);
  });

  it("one given a capability by hand", async () => {
    h.granted.session = [{ kind: "tool", id: "x" }];
    await refused({});
  });

  it("one another run waits on, or takes an output of", async () => {
    const row = await gate();
    const waiting = await gate({
      session: { metadata: { suspended: { childSessionId: row.targetId } } },
    });
    const parent = await gate();
    const from = (toId: string | null, metadata: Bag) => [
      { linkType: "spawned_from", fromId: row.targetId, toId, metadata },
    ];
    for (const edges of [
      from(waiting.targetId, {}),
      from(parent.targetId, { forOutput: "Plan" }),
      from(randomUUID(), {}),
    ]) {
      h.edges = edges;
      expect(await verdict(row)).toEqual({
        ok: false,
        why: "step_needs_the_sheet",
      });
    }
  });
});

describe("the step: one that says something about the record", () => {
  const both = (stages: Bag[]): Over => ({
    live: { stages },
    snapshot: { stages },
  });
  it.each<[string, Over]>([
    [
      "it opens on a status",
      both(withStage("check", { subjectStatus: "review" })),
    ],
    [
      "the step left reaches a status",
      both(withStage("prepare", { onApproved: "scripted" })),
    ],
    [
      "the step before it does, when the request does not say which was left",
      {
        ...both(withStage("prepare", { onApproved: "scripted" })),
        data: { fromStage: null },
      },
    ],
    [
      "another step it came from does",
      {
        ...both(withStage("finish", { onApproved: "sent" })),
        data: { fromStage: "finish" },
      },
    ],
    ["it came from a step nobody knows", { data: { fromStage: "zz" } }],
    [
      "it does not wait for a person",
      both(withStage("check", { gate: { kind: "check" } })),
    ],
    [
      "it waits for another request",
      both(
        withStage("check", {
          gate: { kind: "human", proposalType: "dev.plan_approval" },
        })
      ),
    ],
  ])("%s", async (_what, over) => {
    await refused(over);
  });

  it("a later step's status is the run's to write, through its own rules", async () => {
    await admitted(both(withStage("finish", { subjectStatus: "done" })));
  });
});

describe("the playbook: one that could reach further, then or now", () => {
  const finish = (extra: Bag): Bag => ({ stages: withStage("finish", extra) });
  const cases: Array<[string, Bag]> = [
    ["it can send", { tools: ["fetch_record", "send_message"] }],
    ["it uses whatever the space bound", { tools: ["need:mail"] }],
    ["a later step can send", finish({ tools: ["send_message"] })],
    [
      "the step opened can publish",
      { stages: withStage("check", { tools: ["publish_post"] }) },
    ],
    [
      "an earlier step can send",
      { stages: withStage("prepare", { tools: ["send_message"] }) },
    ],
    [
      "a send behind a later gate",
      finish({ tools: ["send_message"], gate: { kind: "human" } }),
    ],
    ["a later step goes to an agent", finish({ runner: { role: "dev" } })],
    [
      "a later step runs another playbook",
      finish({ uses: { playbookId: randomUUID() } }),
    ],
    ["a later step fans out", finish({ forEach: { from: "x" } })],
    ["a step field nobody classified", finish({ autoSend: true })],
    ["it goes to an agent", { runner: { role: "dev" } }],
    ["it is checked by a tool", { criteria: TOOL_CHECK }],
    ["a step is checked by a tool", finish({ criteria: TOOL_CHECK })],
  ];

  it.each(cases)("now: %s", async (_what, over) => {
    await refused({ live: over });
  });
  it.each(cases)("when the run started: %s", async (_what, over) => {
    await refused({ snapshot: over });
  });

  it.each<[string, Bag]>([
    ["it runs on agents now", { executor: "external-agent" }],
    ["it was turned off", { status: "paused" }],
    ["it is a draft again", { status: "draft" }],
    ["it moved to another space", { workspaceId: W2 }],
  ])("%s", async (_what, live) => {
    await refused({ live });
  });

  it("the pod's own measure is no tool", async () => {
    await admitted({
      live: {
        criteria: [
          {
            key: "k",
            check: { kind: "capability", capability: "measure.check" },
          },
        ],
      },
    });
  });

  it("a capability linked to it; one the person cannot see", async () => {
    h.granted.playbook = [{ kind: "tool", id: "x" }];
    await refused({});
    h.granted.playbook = [];
    h.visible = false;
    await refused({});
  });

  it("a record read some installed tool serves with an act, or unread", async () => {
    h.verbKind = "action";
    await refused({});
    h.verbKind = "read";
    h.registryFails = true;
    await refused({});
  });
});
