/**
 * THE EXPLICIT-TARGET EFFECTS (reactions plan R3a), each applied through its
 * own door, driven from a move by the REAL reactions job (`handleReactions`:
 * the rule list, the via, the plan, the guards, the apply, the log) on one
 * PGlite:
 *  - `resume`: a session paused on a hold (the REAL pause door) is resumed
 *    through the held thing's door (`resumeHeldThing`), its move carrying the
 *    rule's cause; a second pass finds nothing to resume;
 *  - `notify`: the owner is told through THE notification door with the
 *    words its builder read from the target's rows, once per rule, move and
 *    target (the dedupe group);
 *  - `run_flow`: an automation's run is opened through the matcher's
 *    run-creation door (run row, claim, the one starter); a retried move
 *    finds the claim held and starts nothing; an automation that is not
 *    active is refused, logged;
 *  - `start_playbook`: the run door is asked to start the playbook on the
 *    thing, at most one live run per thing; a target that is not a thing has
 *    nothing to start.
 * And the negative case every effect shares: a rule whose via names no target
 * (here `outcome_ref`, which only `meet_outcomes` walks) does nothing.
 *
 * Stubbed, and why: the notification door's persistence and transports
 * (CAPTURED: the call is what is under test; the door has its own suites),
 * the playbook run door (CAPTURED: `runPlaybook` is its own suite), pg-boss
 * (the starter's send, CAPTURED), event fan-out.
 *
 * NEGATIVE CONTROL: with `targetsOfVia` naming no target for `subject`
 * (`negctl/` branch), every "applies" case below fails (nothing is planned).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    notices: [] as Array<Record<string, unknown>>,
    sends: [] as Array<{ queue: string; data: Record<string, unknown> }>,
    runs: [] as Array<Record<string, unknown>>,
    runAnswer: null as null | Record<string, unknown>,
    /** The run door throws this. */
    runError: null as null | Error,
    /** The notice's row cannot be written: the door says it as the real one. */
    noticeFails: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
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
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({
    send: async (queue: string, data: Record<string, unknown>) => {
      h.sends.push({ queue, data });
      // The job's id: null is pg-boss's word for "no job was written".
      return randomUUID();
    },
  }),
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async (input: Record<string, unknown>) => {
      if (h.noticeFails) {
        if (input.rethrowFailure) throw new Error("database is down");
        return undefined;
      }
      h.notices.push(input);
      return randomUUID();
    },
  },
}));
vi.mock("../../playbooks/run-playbook.js", () => ({
  runPlaybook: async (input: Record<string, unknown>) => {
    h.runs.push(input);
    if (h.runError) throw h.runError;
    return h.runAnswer ?? { run: { id: randomUUID() }, session: {} };
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { whileWritesFail } from "../../../__tests__/while-writes-fail.js";
import { registerInertProposalRules } from "../../../__tests__/inert-proposal-rules.js";
import { setSessionStatus } from "@synap/database";
import {
  handleReactions,
  reactionsReactor,
  REACTIONS_QUEUE,
} from "@synap/jobs/workers/reactions.js";
import {
  MAX_REACTION_DEPTH,
  registerReactionSource,
  resetReactionRegistryForTests,
  type ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import {
  registerReactionEffect,
  resetReactionEffectsForTests,
} from "@synap/jobs/utils/reaction-effects.js";
import { quietRoomReactionEffect } from "../../../__tests__/quiet-room-effect.js";
import {
  notifyReactionEffect,
  reactionNoticeGroupKey,
  registerReactionNotice,
  resetReactionNoticesForTests,
} from "../notify-effect.js";
import { resumeEffect, resumeReactionEffect } from "../resume-effect.js";
import { closeAskReactionEffect } from "../close-ask-effect.js";
import { runFlowReactionEffect } from "../run-flow-effect.js";
import { startPlaybookReactionEffect } from "../start-playbook-effect.js";
import { createNextOccurrenceReactionEffect } from "../create-next-occurrence-effect.js";
import { tellUnblockedReactionEffect } from "../unblock-effects.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const SPACE = randomUUID();
const NOTICE = "session.closed.criteria_unmet";

/** One declared rule on the thing that moved (`via: subject`). */
function rule(
  id: string,
  when: ReactionDeclaration["when"],
  effect: ReactionDeclaration["do"],
  via: ReactionDeclaration["via"] = { link: "subject" }
): ReactionDeclaration {
  return {
    id,
    title: `Rule ${id}`,
    when,
    via,
    do: effect,
    order: 50,
    source: "declared",
    enabled: true,
  };
}

let rules: ReactionDeclaration[] = [];

async function thing(title = "Lease"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, title, created_at, updated_at)
     values ($1, $2, $3, $4, now(), now())`,
    [id, OWNER, SPACE, title]
  );
  return id;
}

/** A move of `subjectId`, as the log records it (what the job reads). */
async function moved(
  subjectType: string,
  subjectId: string,
  to: string,
  category: string,
  cause: Record<string, unknown> | null = null
): Promise<string> {
  const transitionId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
     values ($1, $2::jsonb, now())`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType,
        subjectId,
        property: "status",
        from: "active",
        to,
        fromCategory: "active",
        category,
        actorKind: "human",
        actorClass: "human",
        userId: OWNER,
        agentUserId: null,
        sessionId: null,
        workspaceId: SPACE,
        reason: null,
        staleExpected: false,
        occurredAt: at,
        recordedAt: at,
        backdated: false,
        hold: null,
        ...(cause ? { cause } : {}),
      }),
    ]
  );
  return transitionId;
}

async function logOf(reactionId: string) {
  return (
    await q<{ outcome: string; code: string; detail: string | null }>(
      `select data->>'outcome' as outcome, data->>'code' as code, data->>'detail' as detail
         from events where subject_id = $1 order by timestamp`,
      [reactionId]
    )
  ).rows;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The claim ledger's concurrency boundary (the DDL helper emits no index).
  await h.client!.exec(
    `create unique index automation_claims_uniq on automation_claims
       (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)`
  );
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [OWNER]
  );
}, 120_000);

beforeEach(() => {
  h.notices = [];
  h.sends = [];
  h.runs = [];
  h.runAnswer = null;
  h.runError = null;
  h.noticeFails = false;
  resetReactionRegistryForTests();
  resetReactionEffectsForTests();
  resetReactionNoticesForTests();
  for (const e of [
    notifyReactionEffect,
    resumeReactionEffect,
    closeAskReactionEffect,
    runFlowReactionEffect,
    startPlaybookReactionEffect,
    // The pod's built-ins are always on: a thing's close also reaches the
    // recurring-items rule, which plans nothing for a thing with no repeat.
    createNextOccurrenceReactionEffect,
    // A done move also reaches the unblock rule, as at boot.
    tellUnblockedReactionEffect,
    quietRoomReactionEffect,
  ]) {
    registerReactionEffect(e);
  }
  // The proposal rules' effects are stubbed (`inert-proposal-rules.ts`).
  registerInertProposalRules();
  rules = [];
  registerReactionSource({
    id: "test",
    subjectTypes: ["entity", "focus_session", "slot"],
    list: async () => rules,
  });
});

describe("resume", () => {
  it("resumes the paused thing through its own door, with the rule's cause", async () => {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, criteria, metadata, workspace_id, started_at, created_at, updated_at)
       values ($1, $2, 'Sign the lease', 'Sign the lease', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
      [sessionId, OWNER, SPACE]
    );
    const { transitions } = await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "active",
        to: "paused",
        actor: { kind: "human", userId: OWNER },
        hold: {
          on: "thing",
          reason: "Waits for the contract",
          until: { moves: `entity:${randomUUID()}` },
        },
      } as never
    );
    rules = [
      rule(
        "r-resume",
        { subjectType: "focus_session", to: ["paused"] },
        { effect: "resume" }
      ),
    ];

    const out = await handleReactions({
      transitionId: transitions[0]!.transitionId,
    });

    expect(out.applied).toBe(1);
    const [row] = (
      await q<{ status: string }>(
        `select status from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    expect(row!.status).toBe("active");
    const [resume] = (
      await q<{ cause: { reactionId?: string; depth?: number } }>(
        `select transition->'cause' as cause from lifecycle_transition_outbox
          where transition->>'subjectId' = $1 and transition->>'to' = 'active'`,
        [sessionId]
      )
    ).rows;
    expect(resume!.cause).toMatchObject({ reactionId: "r-resume", depth: 1 });
    expect((await logOf("r-resume")).map((l) => l.code)).toEqual(["applied"]);

    // Nothing stands paused any more: a second pass plans nothing.
    const again = await handleReactions({
      transitionId: transitions[0]!.transitionId,
    });
    expect(again).toEqual({ applied: 0, proposed: 0, skipped: 0 });
  });
});

describe("resume, against a pause that changed", () => {
  it("a resume and a re-pause between the plan and the move: the new pause stands", async () => {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, criteria, metadata, workspace_id, started_at, created_at, updated_at)
       values ($1, $2, 'Lease', 'Lease', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
      [sessionId, OWNER, SPACE]
    );
    const pause = (reason: string) =>
      setSessionStatus(
        h.db as never,
        {
          sessionId,
          from: "active",
          to: "paused",
          actor: { kind: "human", userId: OWNER },
          hold: {
            on: "thing",
            reason,
            until: { moves: `entity:${randomUUID()}` },
          },
        } as never
      );
    const first = await pause("First pause");
    const r = rule(
      "r-resume-race",
      { subjectType: "focus_session", to: ["paused"] },
      { effect: "resume" }
    );
    const target = {
      subjectType: "focus_session" as const,
      subjectId: sessionId,
    };
    const write = await resumeEffect.planFor(
      target,
      {},
      {
        reaction: r,
        transition: first.transitions[0] as never,
      }
    );
    expect(write).not.toBeNull();

    // Meanwhile a person resumes it and pauses it again, on another hold.
    await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "paused",
        to: "active",
        actor: { kind: "human", userId: OWNER },
      } as never
    );
    await pause("Second pause");

    const out = await resumeEffect.apply(write!, {
      transition: first.transitions[0] as never,
      reaction: r,
      cause: { reactionId: r.id, transitionId: "t", chainId: "t", depth: 1 },
    });
    expect(out.status).toBe("moved_meanwhile");
    const [row] = (
      await q<{ status: string }>(
        `select status from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    expect(row!.status).toBe("paused");
  });
});

describe("close_ask", () => {
  /** A session owing the person one question, `q1`. */
  async function asking(): Promise<string> {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, criteria, metadata, workspace_id, started_at, created_at, updated_at)
       values ($1, $2, 'Lease', 'Lease', 'active', $3::jsonb, '[]'::jsonb, '{}'::jsonb, $4, now(), now(), now())`,
      [
        sessionId,
        OWNER,
        JSON.stringify([
          {
            key: "q1",
            label: "Sign the lease now?",
            kind: "decision",
            owner: "human",
            owedSince: new Date().toISOString(),
          },
        ]),
        SPACE,
      ]
    );
    return sessionId;
  }
  const slotOf = async (sessionId: string) =>
    (
      await q<{ slot: Record<string, unknown> }>(
        `select expected_outputs->0 as slot from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.slot;

  it("retires the question resolved through the close a Wait uses, no answer written", async () => {
    const sessionId = await asking();
    rules = [
      {
        ...rule(
          "r-close",
          { subjectType: "slot", to: ["owed"] },
          { effect: "close_ask" }
        ),
        terminal: "apply",
        terminalWhy: "test: the rule's owner closes it",
      },
    ];
    const transitionId = await moved("slot", `${sessionId}/q1`, "owed", "open");

    const out = await handleReactions({ transitionId });

    expect(out.applied).toBe(1);
    const slot = await slotOf(sessionId);
    expect(slot).toMatchObject({
      retiredReason: "resolved",
      resolvedBy: { ref: `slot:${sessionId}/q1`, eventId: transitionId },
    });
    expect(slot.answer).toBeUndefined();
  });

  /** The moves that retired the session's question. */
  const closesOf = async (sessionId: string) =>
    (
      await q<{ rule: string }>(
        `select transition->'cause'->>'reactionId' as rule
           from lifecycle_transition_outbox
          where transition->>'sessionId' = $1 and transition->>'to' = 'retired'`,
        [sessionId]
      )
    ).rows.map((r) => r.rule);
  const closing = (id: string): ReactionDeclaration => ({
    ...rule(id, { subjectType: "slot", to: ["owed"] }, { effect: "close_ask" }),
    terminal: "apply",
    terminalWhy: "test: the rule's owner closes it",
  });

  it("a redelivered move closes the question once", async () => {
    const sessionId = await asking();
    rules = [closing("r-close-twice")];
    const transitionId = await moved("slot", `${sessionId}/q1`, "owed", "open");
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    const closed = await slotOf(sessionId);
    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(await slotOf(sessionId)).toEqual(closed);
    expect(await closesOf(sessionId)).toEqual(["r-close-twice"]);
  });

  it("a close that failed fails the job, and its retry closes it once", async () => {
    const sessionId = await asking();
    rules = [closing("r-close-retry")];
    const transitionId = await moved("slot", `${sessionId}/q1`, "owed", "open");
    await whileWritesFail(h.client, "focus_sessions", () =>
      expect(handleReactions({ transitionId })).rejects.toThrow()
    );
    expect((await slotOf(sessionId)).retiredAt).toBeUndefined();
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect(await closesOf(sessionId)).toEqual(["r-close-retry"]);
  });

  it("D3: closing it is the person's call unless the rule opts out", async () => {
    const sessionId = await asking();
    rules = [
      rule(
        "r-close-d3",
        { subjectType: "slot", to: ["owed"] },
        { effect: "close_ask" }
      ),
    ];
    await handleReactions({
      transitionId: await moved("slot", `${sessionId}/q1`, "owed", "open"),
    });
    expect((await slotOf(sessionId)).retiredAt).toBeUndefined();
    expect((await logOf("r-close-d3")).map((l) => l.code)).toEqual([
      "needs_proposal",
    ]);
  });
});

describe("notify", () => {
  it("tells the owner through the notification door, with its builder's words", async () => {
    const id = await thing("Signed lease");
    registerReactionNotice(NOTICE, async ({ facts }) => ({
      sourceType: "entity",
      sourceId: id,
      data: {
        sessionTitle: facts.name,
        statusLabel: "Done",
        unmetSummary: "-",
      },
    }));
    rules = [
      rule(
        "r-notify",
        { subjectType: "entity", category: ["done"] },
        { effect: "notify", notification: NOTICE }
      ),
    ];
    const transitionId = await moved("entity", id, "done", "done");

    const out = await handleReactions({ transitionId });

    expect(out.applied).toBe(1);
    expect(h.notices).toEqual([
      expect.objectContaining({
        type: NOTICE,
        userId: OWNER,
        workspaceId: SPACE,
        sourceId: id,
        data: expect.objectContaining({ sessionTitle: "Signed lease" }),
        groupKey: reactionNoticeGroupKey("r-notify", transitionId, {
          subjectType: "entity",
          subjectId: id,
        }),
      }),
    ]);
  });

  /** RED without `rethrowFailure` on the effect: the notice is dropped. */
  it("a notice that could not be written fails the job, and the retry sends it", async () => {
    const id = await thing("Signed lease");
    registerReactionNotice(NOTICE, async () => ({
      sourceType: "entity",
      sourceId: id,
      data: {},
    }));
    rules = [
      rule(
        "r-notify-fault",
        { subjectType: "entity", category: ["done"] },
        { effect: "notify", notification: NOTICE }
      ),
    ];
    const transitionId = await moved("entity", id, "done", "done");
    h.noticeFails = true;
    await expect(handleReactions({ transitionId })).rejects.toThrow(
      "database is down"
    );
    h.noticeFails = false;
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect(h.notices).toHaveLength(1);
  });

  it("never plans a type with no dedupe window: a retried move would send it twice", async () => {
    const id = await thing();
    registerReactionNotice("track.loop_stopped", async () => ({
      sourceType: "entity",
      sourceId: id,
      data: {},
    }));
    rules = [
      rule(
        "r-notify-no-window",
        { subjectType: "entity", category: ["done"] },
        { effect: "notify", notification: "track.loop_stopped" }
      ),
    ];
    const out = await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(out.applied).toBe(0);
    expect(h.notices).toEqual([]);
  });

  it("sends nothing for a type no builder wrote words for", async () => {
    const id = await thing();
    rules = [
      rule(
        "r-notify-unbuilt",
        { subjectType: "entity", category: ["done"] },
        { effect: "notify", notification: NOTICE }
      ),
    ];
    await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(h.notices).toEqual([]);
  });
});

describe("run_flow", () => {
  async function automation(
    status = "active",
    metadata: Record<string, unknown> = {}
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, metadata, created_at, updated_at)
       values ($1, $2, $3, 'File the lease', 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb, $4, $5::jsonb, now(), now())`,
      [id, SPACE, OWNER, status, JSON.stringify(metadata)]
    );
    return id;
  }

  it("refuses an automation whose rule's review date has passed, as the matcher does", async () => {
    const id = await thing();
    const ruleId = randomUUID();
    await q(
      `insert into skills (id, name, metadata, created_at, updated_at)
       values ($1, 'Lapsed rule', $2::jsonb, now(), now())`,
      [
        ruleId,
        JSON.stringify({ rule: { expiresAt: "2020-01-01T00:00:00.000Z" } }),
      ]
    );
    const automationId = await automation("active", { ruleId });
    rules = [
      rule(
        "r-run-expired",
        { subjectType: "entity", category: ["done"] },
        { effect: "run_flow", automationId }
      ),
    ];
    await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(h.sends).toEqual([]);
    expect(await logOf("r-run-expired")).toEqual([
      expect.objectContaining({ outcome: "skipped", code: "refused" }),
    ]);
  });

  it("opens one run through the run-creation door; a retried move starts nothing", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-run",
        { subjectType: "entity", category: ["done"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const transitionId = await moved("entity", id, "done", "done");

    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect(await handleReactions({ transitionId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });

    const runs = (
      await q<{ id: string; status: string; subject: string }>(
        `select id, status, subject_entity_id as subject from automation_runs where automation_id = $1`,
        [automationId]
      )
    ).rows;
    // The retry's run row lost the claim and was kept as skipped.
    expect(runs.map((r) => r.status).sort()).toEqual(["running", "skipped"]);
    expect(runs.every((r) => r.subject === id)).toBe(true);
    const started = h.sends.filter((s) => s.queue === "automation-execute");
    expect(started).toHaveLength(1);
    expect(started[0]!.data).toMatchObject({
      automationId,
      workspaceId: SPACE,
      cause: { by: "automation", automationId, depth: 1 },
    });
  });

  it("never runs an automation its chain already ran (the self-cycle list)", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-run-cycle",
        { subjectType: "entity", category: ["done"] },
        { effect: "run_flow", automationId }
      ),
    ];
    // The automation's own run moved the thing: its write carries its link.
    const runId = randomUUID();
    await handleReactions({
      transitionId: await moved("entity", id, "done", "done", {
        by: "automation",
        automationId,
        transitionId: runId,
        chainId: runId,
        depth: 1,
        seenAutomationIds: [automationId],
      }),
    });
    expect(h.sends).toEqual([]);
    expect(await logOf("r-run-cycle")).toEqual([
      expect.objectContaining({ outcome: "skipped", code: "refused" }),
    ]);
  });

  it("refuses an automation that is not active, and logs why", async () => {
    const id = await thing();
    const automationId = await automation("paused");
    rules = [
      rule(
        "r-run-paused",
        { subjectType: "entity", category: ["done"] },
        { effect: "run_flow", automationId }
      ),
    ];
    await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(h.sends).toEqual([]);
    expect(await logOf("r-run-paused")).toEqual([
      expect.objectContaining({ outcome: "skipped", code: "refused" }),
    ]);
  });
});

describe("start_playbook", () => {
  async function playbook(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, name, created_at, updated_at)
       values ($1, $2, 'Close the lease', now(), now())`,
      [id, SPACE]
    );
    return id;
  }

  it("asks the run door to start the playbook on the thing, one live run per thing", async () => {
    const id = await thing();
    const playbookId = await playbook();
    rules = [
      rule(
        "r-start",
        { subjectType: "entity", category: ["done"] },
        { effect: "start_playbook", playbookId }
      ),
    ];
    const out = await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(out.applied).toBe(1);
    expect(h.runs).toEqual([
      expect.objectContaining({
        playbookId,
        workspaceId: SPACE,
        userId: OWNER,
        subjectId: id,
        idempotentBySubject: true,
        onMissingRequired: "owe",
      }),
    ]);
  });

  /** RED when any `TRPCError` is a refusal: the first case does not throw. */
  it("a server fault the run door wrapped is retried; a refusal is said and is not", async () => {
    const id = await thing();
    const playbookId = await playbook();
    rules = [
      rule(
        "r-start-fault",
        { subjectType: "entity", category: ["done"] },
        { effect: "start_playbook", playbookId }
      ),
    ];
    const transitionId = await moved("entity", id, "done", "done");
    h.runError = new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await expect(handleReactions({ transitionId })).rejects.toThrow();
    h.runError = new TRPCError({ code: "FORBIDDEN", message: "Not yours" });
    expect((await handleReactions({ transitionId })).skipped).toBe(1);
    h.runError = null;
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect((await logOf("r-start-fault")).map((l) => l.code).sort()).toEqual([
      "applied",
      "failed",
      "refused",
    ]);
  });

  it("a live run on the thing is the answer: nothing new, nothing logged as applied", async () => {
    const id = await thing();
    const playbookId = await playbook();
    h.runAnswer = { run: null, session: {}, reused: true };
    rules = [
      rule(
        "r-start-reused",
        { subjectType: "entity", category: ["done"] },
        { effect: "start_playbook", playbookId }
      ),
    ];
    const out = await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(out.applied).toBe(0);
    expect(await logOf("r-start-reused")).toEqual([]);
  });

  it("a target that is not a thing has nothing to start", async () => {
    const playbookId = await playbook();
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, criteria, workspace_id, created_at, updated_at)
       values ($1, $2, 'g', 'active', '[]'::jsonb, '[]'::jsonb, $3, now(), now())`,
      [sessionId, OWNER, SPACE]
    );
    rules = [
      rule(
        "r-start-session",
        { subjectType: "focus_session", to: ["closed"] },
        { effect: "start_playbook", playbookId }
      ),
    ];
    await handleReactions({
      transitionId: await moved("focus_session", sessionId, "closed", "done"),
    });
    expect(h.runs).toEqual([]);
  });
});

describe("a via that names no target", () => {
  it("does nothing, for every explicit-target effect", async () => {
    const id = await thing();
    registerReactionNotice(NOTICE, async () => ({
      sourceType: "entity",
      sourceId: id,
      data: {},
    }));
    const noTarget = { link: "outcome_ref" } as const;
    rules = [
      rule(
        "r-none-notify",
        { subjectType: "entity", category: ["done"] },
        { effect: "notify", notification: NOTICE },
        noTarget
      ),
      rule(
        "r-none-start",
        { subjectType: "entity", category: ["done"] },
        { effect: "start_playbook", playbookId: randomUUID() },
        noTarget
      ),
    ];
    const out = await handleReactions({
      transitionId: await moved("entity", id, "done", "done"),
    });
    expect(out).toEqual({ applied: 0, proposed: 0, skipped: 0 });
    expect(h.notices).toEqual([]);
    expect(h.runs).toEqual([]);
  });
});

/**
 * R4: a DURABLE fact as a trigger. The fact is what the event outbox
 * delivers in full: its `event_outbox` row (when it was owed, its chain) and
 * THE `events` row appended under the same id and time. The job reads both
 * again, never the delivery's payload.
 */
describe("R4: a durable fact fires its rules", () => {
  async function delivered(
    type: string,
    subjectType: string,
    subjectId: string,
    cause: Record<string, unknown> | null = null,
    delivery: "full" | "shadow" = "full"
  ): Promise<string> {
    const id = randomUUID();
    const at = new Date("2026-12-15T10:00:00.000Z");
    const [, action] = type.split(".");
    await q(
      `insert into event_outbox (id, type, subject_key, payload, user_id, workspace_id, cause, event_id, emitted_at, created_at)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $1, $8, $8)`,
      [
        id,
        type,
        `${subjectType}:${subjectId}`,
        JSON.stringify({
          subjectType,
          action,
          subjectId,
          data: {},
          delivery,
        }),
        OWNER,
        SPACE,
        cause ? JSON.stringify(cause) : null,
        at.toISOString(),
      ]
    );
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
       values ($1, $2, $3, $4, $5, '{}'::jsonb, $6, $7)`,
      [id, at.toISOString(), type, subjectId, subjectType, OWNER, SPACE]
    );
    return id;
  }

  async function automation(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, metadata, created_at, updated_at)
       values ($1, $2, $3, 'File the lease', 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', '{}'::jsonb, now(), now())`,
      [id, SPACE, OWNER]
    );
    return id;
  }

  it("one fact fires its rule once: one run, and a retried job starts nothing (the key is rule + fact)", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-fact-run",
        { on: "fact", type: ["entity.create.completed"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const eventId = await delivered("entity.create.completed", "entity", id);

    expect((await handleReactions({ eventId })).applied).toBe(1);
    expect((await handleReactions({ eventId })).applied).toBe(0);

    const started = h.sends.filter((s) => s.queue === "automation-execute");
    expect(started).toHaveLength(1);
    expect(started[0]!.data).toMatchObject({
      automationId,
      cause: { by: "automation", automationId, depth: 1 },
    });
    const [claim] = (
      await q<{ claim_key: string }>(
        `select claim_key from automation_claims where claim_key like $1`,
        [`%${eventId}%`]
      )
    ).rows;
    // The act's own key names the fact: a second fact is a second run.
    expect(claim?.claim_key).toContain(eventId);
    expect(await logOf("r-fact-run")).toEqual([
      expect.objectContaining({ outcome: "applied", code: "applied" }),
    ]);
  });

  it("carries the chain the fact's outbox row recorded, one link deeper", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-fact-chain",
        { on: "fact", type: ["entity.create.completed"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const chainId = randomUUID();
    const eventId = await delivered("entity.create.completed", "entity", id, {
      by: "automation",
      automationId: randomUUID(),
      transitionId: randomUUID(),
      chainId,
      depth: 1,
    });
    expect((await handleReactions({ eventId })).applied).toBe(1);
    const started = h.sends.filter((s) => s.queue === "automation-execute");
    expect(started[0]!.data).toMatchObject({
      cause: { chainId, depth: 2 },
    });
  });

  it("a fact the catalog does not let a rule hear (logged only) fires nothing", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-fact-logged",
        { on: "fact", type: ["focus_session.update.completed"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const eventId = await delivered(
      "focus_session.update.completed",
      "focus_session",
      id
    );
    expect(await handleReactions({ eventId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
    expect(h.sends).toEqual([]);
  });

  it("a fact rule naming an effect that reads a move's statuses plans nothing, said once", async () => {
    const id = await thing();
    rules = [
      rule(
        "r-fact-move",
        { on: "fact", type: ["entity.create.completed"] },
        { effect: "pause_session" },
        { link: "run_session" }
      ),
    ];
    const eventId = await delivered("entity.create.completed", "entity", id);
    expect((await handleReactions({ eventId })).skipped).toBe(1);
    expect(await logOf("r-fact-move")).toEqual([
      expect.objectContaining({
        code: "effect_unavailable",
        detail: "effect pause_session does not act on a fact",
      }),
    ]);
  });

  it("a fact owed in SHADOW plans nothing, even when its job is queued", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-fact-shadow",
        { on: "fact", type: ["entity.create.completed"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const eventId = await delivered(
      "entity.create.completed",
      "entity",
      id,
      null,
      "shadow"
    );
    expect(await handleReactions({ eventId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
    expect(h.sends).toEqual([]);
  });

  it("a fact rule that re-fires on the facts its own acts cause stops at the depth cap", async () => {
    const id = await thing();
    const automationId = await automation();
    rules = [
      rule(
        "r-fact-loop",
        { on: "fact", type: ["entity.create.completed"] },
        { effect: "run_flow", automationId }
      ),
    ];
    const chainId = randomUUID();
    const link = (depth: number) => ({
      by: "automation",
      automationId: randomUUID(),
      transitionId: randomUUID(),
      chainId,
      depth,
    });
    // One link under the cap: it runs, at the cap.
    const under = await delivered(
      "entity.create.completed",
      "entity",
      id,
      link(MAX_REACTION_DEPTH - 1)
    );
    expect((await handleReactions({ eventId: under })).applied).toBe(1);
    expect(
      h.sends.filter((s) => s.queue === "automation-execute")[0]!.data
    ).toMatchObject({ cause: { chainId, depth: MAX_REACTION_DEPTH } });
    // The fact that run's write owes carries the cap (the doors owe their
    // fact with their cause): the rule hears it and stops.
    const atCap = await delivered(
      "entity.create.completed",
      "entity",
      id,
      link(MAX_REACTION_DEPTH)
    );
    const out = await handleReactions({ eventId: atCap });
    expect(out.applied).toBe(0);
    expect(out.skipped).toBe(1);
    expect(await logOf("r-fact-loop")).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "chain_depth" })])
    );
  });

  it("the reactor queues ONE job per durable fact a rule hears, keyed on the fact; never a shadow delivery or an unheard type", async () => {
    registerReactionSource({
      id: "facts",
      subjectTypes: [],
      factTypes: ["entity.create.completed"],
      list: async () => rules,
    });
    const send = vi.fn(async () => "job");
    // THE outbox delivery of a fact owed in full (`owedSideEffect`).
    const fact = {
      subjectType: "entity",
      action: "create",
      subjectId: "e-1",
      userId: OWNER,
      workspaceId: SPACE,
      eventId: "ev-1",
      durable: true,
      owedDelivery: "full",
      data: {},
    };
    expect(reactionsReactor.match!(fact as never)).toBe(true);
    await reactionsReactor.handler(fact as never, { boss: { send } } as never);
    expect(send).toHaveBeenCalledWith(
      REACTIONS_QUEUE,
      { eventId: "ev-1" },
      expect.objectContaining({ singletonKey: "reaction:fact:ev-1" })
    );
    // Not durable (an older fire-and-forget emit): the outbox's is the one.
    expect(
      reactionsReactor.match!({ ...fact, durable: undefined } as never)
    ).toBe(false);
    // The door's older fire-and-forget emit of a fact:
    // durable, the same eventId, but no owed delivery. A crash between the
    // commit and that emit loses it, so it queues nothing.
    const fireAndForget = { ...fact, owedDelivery: undefined };
    expect(reactionsReactor.match!(fireAndForget as never)).toBe(false);
    // The outbox's delivery of a SHADOW fact (it reaches the matcher alone).
    expect(
      reactionsReactor.match!({ ...fact, owedDelivery: "shadow" } as never)
    ).toBe(false);
    // A type no rule hears.
    expect(
      reactionsReactor.match!({ ...fact, action: "restore" } as never)
    ).toBe(false);
  });
});
