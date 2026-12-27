/**
 * THE REACTIONS REACTOR on PGlite: one deduped job per move, the matching rules
 * applied through their targets' doors with a `cause`, and every outcome logged
 * — applied, proposed, or skipped with why.
 *
 * Real: `setRunStatus`, `setSessionStatus` (the doors and their outbox),
 * the hold's wait-ref check, the reaction log (`events`). Stubbed: the event
 * delivery (`@synap/events`), and — for the guard cases only — an effect, so
 * a conflict or a done move can be planned on purpose.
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

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as unknown[][],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

vi.mock("@synap/events", () => ({
  dispatchLifecycleTransition: vi.fn(async () => true),
  registerReactor: vi.fn(),
  getBoss: () => ({
    send: async (...args: unknown[]) => {
      h.sent.push(args);
      return "job";
    },
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  events,
  focusSessions,
  lifecycleTransitionOutbox,
  playbookRuns,
  proposals,
  waits,
} from "@synap/database/schema";
import { db, registerWaitFactDoor, setRunStatus } from "@synap/database";
import { historyWaitFactDoor } from "@synap/database/testing/fact-doors";
import {
  REACTION_FACT_DEDUP_SECONDS,
  REACTIONS_QUEUE,
  REACTIONS_RETRY,
  RECEIPT_REACTIONS_DELAY_S,
  handleReactions,
  queueReceiptReactions,
  reactionsReactor,
  workReactionsJob,
} from "./reactions.js";
import {
  pauseSessionEffect,
  registerReactionEffect,
  resetReactionEffectsForTests,
  slotTheRunWaitsOn,
  type ReactionEffect,
} from "../utils/reaction-effects.js";
import {
  BUILT_IN_REACTIONS,
  reactionMatches,
  registerReactionSource,
  registerReactionStateSource,
  resetReactionRegistryForTests,
  type ReactionDeclaration,
} from "../utils/reactions.js";
import {
  MOOT_PROPOSALS_REACTION_ID,
  MOOT_SLOT_PROPOSALS_REACTION_ID,
} from "../utils/reactions/built-ins/proposals.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      type.startsWith("timestamp") && c.hasDefault ? " default now()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const STOPPED = "builtin:stopped-run-needs-you";
const ASK = {
  kind: "decision",
  label: "Keep the run going",
  key: "keep-the-run-going",
  owner: "human",
  status: "pending",
  owedSince: "2026-11-17T10:00:00.000Z",
};

async function session(
  slots: unknown[] = [ASK],
  status = "active"
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, updated_at)
     values ($1, 'u1', 'g', $2, $3::jsonb, now())`,
    [id, status, JSON.stringify(slots)]
  );
  return id;
}

async function run(sessionId: string, status = "running"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, status, created_by, executor)
     values ($1, $2, $3, $4, 'u1', 'is-agent')`,
    [id, randomUUID(), sessionId, status]
  );
  return id;
}

/** The run stops early and asks the person (it parks): its transition. */
async function park(runId: string, cause?: Record<string, unknown>) {
  const { transitions } = await setRunStatus(db, {
    runId,
    from: "running",
    to: "waiting_on_you",
    actor: { kind: "system" },
    ...(cause ? { cause: cause as never } : {}),
  });
  return transitions[0]!;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.status;
const lastOwed = async (id: string) =>
  (
    await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox
        where transition->>'subjectId' = $1
        order by (transition->>'recordedAt') desc limit 1`,
      [id]
    )
  ).rows[0]?.transition;
const logOf = async (sourceTransitionId: string) =>
  (
    await q<{
      type: string;
      subject_id: string;
      data: Record<string, unknown>;
    }>(
      `select type, subject_id, data from events
        where subject_type = 'reaction' and data->>'sourceTransitionId' = $1`,
      [sourceTransitionId]
    )
  ).rows;

beforeAll(async () => {
  // @synap/events is mocked whole here: its Wait door never registers.
  registerWaitFactDoor(historyWaitFactDoor);
  for (const t of [
    events,
    focusSessions,
    lifecycleTransitionOutbox,
    // A pause's `until` is its Wait (Waits plan W2), bound by the pause door.
    waits,
    playbookRuns,
    proposals,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
}, 120_000);

/**
 * The proposal built-ins (a decided proposal settles, a move retires what it
 * made moot, an import with nothing left to decide closes) match the moves
 * these cases drive. Their effects are api-side, not under test here:
 * stand-ins that plan nothing keep each case's counts and log its own rule's.
 */
function registerProposalRuleStandIns(): void {
  for (const key of [
    "settle_proposal",
    "retire_moot",
    "close_declined_import_run",
  ] as const) {
    registerReactionEffect({
      key,
      plan: async () => [],
      apply: async () => ({ status: "unchanged" }),
    });
  }
}

beforeEach(() => registerProposalRuleStandIns());

afterEach(() => {
  resetReactionRegistryForTests();
  resetReactionEffectsForTests();
});

/** The built-ins a move payload matches (what queues its job), by id. */
const rulesHearing = (data: Record<string, unknown>, subjectType: string) =>
  BUILT_IN_REACTIONS.filter((r) =>
    reactionMatches(r, {
      subjectType: subjectType as never,
      to: String(data.to),
      category: data.category as never,
      role: (data.role as string | null | undefined) ?? null,
      fromCategory: (data.fromCategory as never) ?? null,
    })
  ).map((r) => r.id);

describe("the reactor", () => {
  it("queues ONE job per move some rule listens to, deduped on the move's id", async () => {
    const boss = { send: vi.fn(async () => "job") };
    const payload = {
      subjectType: "playbook_run",
      action: "transition",
      subjectId: "r1",
      userId: "u1",
      eventId: "t-9",
      data: { transitionId: "t-9", to: "waiting_on_you", category: "paused" },
    };
    expect(reactionsReactor.match!(payload as never)).toBe(true);
    await reactionsReactor.handler(payload as never, { boss: boss as never });
    expect(boss.send).toHaveBeenCalledWith(
      REACTIONS_QUEUE,
      { transitionId: "t-9" },
      // One job per move: a bare key dedups nothing on a standard queue.
      {
        singletonKey: "reaction:t-9",
        singletonSeconds: REACTION_FACT_DEDUP_SECONDS,
      }
    );
    // Not a move at all: no job.
    expect(
      reactionsReactor.match!({ ...payload, action: "update" } as never)
    ).toBe(false);
    // A move no rule listens to (a run back to running, a goal's move: no
    // subject type that can retire a proposal) queues no job.
    const running = { transitionId: "t-9", to: "running", category: "active" };
    expect(
      reactionsReactor.match!({ ...payload, data: running } as never)
    ).toBe(false);
    expect(rulesHearing(running, "playbook_run")).toEqual([]);
    expect(
      reactionsReactor.match!({ ...payload, subjectType: "track" } as never)
    ).toBe(false);
    expect(rulesHearing(payload.data, "track")).toEqual([]);
    // The two subject types that can retire one do queue a job.
    expect(
      reactionsReactor.match!({ ...payload, subjectType: "entity" } as never)
    ).toBe(true);
    expect(rulesHearing(running, "entity")).toEqual([
      "builtin:moved-thing-told-in-its-rooms",
      MOOT_PROPOSALS_REACTION_ID,
    ]);
    expect(rulesHearing(running, "slot")).toEqual([
      "builtin:room-follows-outcome",
      MOOT_SLOT_PROPOSALS_REACTION_ID,
    ]);
  });

  // The revert that turns it red: read `podActs` alone in `actedOnByPod`.
  it("an outside fact the previous release owed, with no `podActs` stamp, is heard when the pod would act on it", () => {
    const heard = (
      observationType: string,
      trust: string,
      data: Record<string, unknown> = {}
    ) =>
      reactionsReactor.match!({
        subjectType: "observation",
        action: "observed",
        subjectId: "o1",
        userId: "u1",
        eventId: "f-1",
        durable: true,
        owedDelivery: "full",
        observationType,
        observationContext: { trust },
        data: { trust, ...data },
      } as never);
    expect(heard("dev.pr_merged", "keyed")).toBe(true);
    expect(heard("dev.pr_closed", "keyed")).toBe(true);
    // A finished run counts when the pod, or a producer's key, reported it.
    expect(heard("ci.finished", "keyed", { producerKey: true })).toBe(true);
    expect(heard("ci.finished", "keyed")).toBe(false);
    // Automations alone hear the rest.
    expect(heard("dev.commit", "keyed")).toBe(false);
  });

  it("a thing's own close queues a job (recurring items); a role's close or a move between closed options does not", () => {
    const close = {
      subjectType: "entity",
      action: "transition",
      subjectId: "e1",
      userId: "u1",
      eventId: "t-7",
      data: {
        transitionId: "t-7",
        to: "done",
        category: "done",
        fromCategory: "active",
        role: null,
      },
    };
    expect(reactionsReactor.match!(close as never)).toBe(true);
    // A role's close and a move between closed options still queue a job,
    // for the entity retire rule, and the repeat rule's filters keep it out
    // of both.
    const roleClose = { ...close.data, role: "client" };
    expect(
      reactionsReactor.match!({ ...close, data: roleClose } as never)
    ).toBe(true);
    expect(rulesHearing(roleClose, "entity")).toEqual([
      MOOT_PROPOSALS_REACTION_ID,
    ]);
    const betweenClosed = {
      ...close.data,
      to: "dropped",
      category: "lost",
      fromCategory: "done",
    };
    expect(
      reactionsReactor.match!({ ...close, data: betweenClosed } as never)
    ).toBe(true);
    expect(rulesHearing(betweenClosed, "entity")).toEqual([
      "builtin:moved-thing-told-in-its-rooms",
      MOOT_PROPOSALS_REACTION_ID,
    ]);
  });
});

describe("default 4: a run that stops early goes to Needs you", () => {
  it("pauses the run's session, held on the person until they answer the ask, with the run's move as its cause", async () => {
    const s = await session();
    const r = await run(s);
    const t = await park(r);

    const out = await handleReactions({ transitionId: t.transitionId });
    expect(out).toEqual({ applied: 1, proposed: 0, skipped: 0 });
    expect(await statusOf(s)).toBe("paused");
    expect(await lastOwed(s)).toMatchObject({
      subjectType: "focus_session",
      from: "active",
      to: "paused",
      category: "paused",
      actorKind: "system",
      hold: {
        on: "person",
        until: { moves: `answer:${s}/keep-the-run-going` },
      },
      cause: {
        reactionId: STOPPED,
        transitionId: t.transitionId,
        chainId: t.transitionId,
        depth: 1,
      },
    });
    const log = await logOf(t.transitionId);
    expect(log).toEqual([
      expect.objectContaining({
        type: "reaction.applied",
        subject_id: STOPPED,
        data: expect.objectContaining({
          target: `focus_session:${s}`,
          to: "paused",
          depth: 1,
          // The person's words: the session by its name, the ask by its label.
          reason:
            "Paused \u201cg\u201d: its run stopped and waits on your answer to \u201cKeep the run going\u201d.",
        }),
      }),
    ]);
    // A redelivered move moves nothing twice: the session is no longer active.
    expect(await handleReactions({ transitionId: t.transitionId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
  });

  it("leaves a session that owes the person nothing, or is not at work, where it stands", async () => {
    const nothingOwed = await session([
      { kind: "document", label: "Doc", key: "doc" },
    ]);
    const t1 = await park(await run(nothingOwed));
    expect(
      (await handleReactions({ transitionId: t1.transitionId })).applied
    ).toBe(0);
    expect(await statusOf(nothingOwed)).toBe("active");

    const gated = await session([ASK], "paused");
    const t2 = await park(await run(gated));
    expect(
      (await handleReactions({ transitionId: t2.transitionId })).applied
    ).toBe(0);
    expect(await logOf(t2.transitionId)).toEqual([]);
  });

  it("is a rule like any other: paused by its owner, it is skipped and the log says so", async () => {
    registerReactionStateSource(async () => new Map([[STOPPED, false]]));
    const s = await session();
    const t = await park(await run(s));
    expect(await handleReactions({ transitionId: t.transitionId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 1,
    });
    expect(await statusOf(s)).toBe("active");
    expect(await logOf(t.transitionId)).toEqual([
      expect.objectContaining({
        type: "reaction.skipped",
        data: expect.objectContaining({ code: "paused" }),
      }),
    ]);
  });

  it("a move another rule made does not fire it (it does not chain)", async () => {
    const s = await session();
    // Default 3 chains (its met outcomes may reach a stage, D2): the cause is
    // a rule that does not.
    const t = await park(await run(s), {
      reactionId: "builtin:approved-output-reaches-status",
      transitionId: randomUUID(),
      chainId: "chain-1",
      depth: 1,
    });
    const out = await handleReactions({ transitionId: t.transitionId });
    expect(out.skipped).toBe(1);
    expect(await statusOf(s)).toBe("active");
    expect((await logOf(t.transitionId))[0]!.data).toMatchObject({
      code: "not_chained",
      chainId: "chain-1",
      depth: 2,
    });
  });

  it("a person's move wins: the compare-and-set finds another status and writes nothing", async () => {
    const s = await session();
    const [write] = await pauseSessionEffect.plan(
      await park(await run(s)),
      {} as ReactionDeclaration
    );
    // The person closed it between the plan and the write.
    await q(`update focus_sessions set status = 'closed' where id = $1`, [s]);
    const out = await pauseSessionEffect.apply(write!, {
      transition: {} as never,
      reaction: {} as never,
      cause: { reactionId: STOPPED, transitionId: "t", chainId: "t", depth: 1 },
    });
    expect(out).toEqual({
      status: "moved_meanwhile",
      detail: "focus_session no longer active",
    });
    expect(await statusOf(s)).toBe("closed");
  });

  it("waits on the newest ask the session owes the person", () => {
    expect(
      slotTheRunWaitsOn([
        { ...ASK, key: "old", label: "Old", owedSince: "2026-11-01T00:00:00Z" },
        { kind: "document", label: "Agent's", key: "agents" },
        { ...ASK, key: "new", label: "New", owedSince: "2026-11-10T00:00:00Z" },
        {
          ...ASK,
          key: "done",
          status: "done",
          owedSince: "2026-11-12T00:00:00Z",
        },
      ])
    ).toEqual({ key: "new", label: "New" });
    expect(slotTheRunWaitsOn([])).toBeNull();
  });
});

describe("the guards, end to end (a stubbed effect plans on purpose)", () => {
  const rule = (id: string, over: Partial<ReactionDeclaration> = {}) =>
    ({
      id,
      title: `Rule ${id}`,
      when: { subjectType: "playbook_run", to: ["waiting_on_you"] },
      via: { link: "run_session" },
      do: { effect: "meet_outcomes" },
      order: 1,
      source: "declared",
      enabled: true,
      ...over,
    }) satisfies ReactionDeclaration;

  function stub(
    plan: ReactionEffect["plan"],
    extra: Partial<ReactionEffect> = {}
  ): ReactionEffect & { applied: unknown[] } {
    const applied: unknown[] = [];
    const effect = {
      key: "meet_outcomes" as const,
      plan,
      async apply(w: unknown) {
        applied.push(w);
        return { status: "applied" as const, transitionIds: [] };
      },
      applied,
      ...extra,
    };
    registerReactionEffect(effect);
    return effect;
  }

  const target = (id: string, to: string, toCategory = "active") => ({
    target: { subjectType: "entity" as const, subjectId: id },
    to,
    toCategory: toCategory as never,
    expectedFrom: "open",
    ownerUserId: "u1",
    detail: {},
    say: { name: `Thing ${id}`, applied: `Changed Thing ${id}.` },
  });

  it("two rules writing one thing with different values: both logged as a conflict, nothing applied", async () => {
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("a"), rule("b")],
    });
    const effect = stub(async (_t, r) => [
      target("e1", r.id === "a" ? "shipped" : "archived"),
    ]);
    const t = await park(await run(await session([])));
    const out = await handleReactions({ transitionId: t.transitionId });
    expect(effect.applied).toEqual([]);
    expect(out.applied).toBe(0);
    const log = await logOf(t.transitionId);
    expect(log.map((l) => [l.subject_id, l.data.code])).toEqual(
      expect.arrayContaining([
        ["a", "conflict"],
        ["b", "conflict"],
      ])
    );
  });

  /**
   * RED when `handleReactions` hands the whole `log` to
   * `recordReactionOutcomes` on a retry: the refusal is logged at each try.
   */
  it("one rule failing on every try: the others' skip is logged once, each failure counted, and the last try still fails", async () => {
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("refuses"), rule("fails", { order: 2 })],
    });
    stub(
      async (_t, r) => [
        target(r.id, "shipped"),
        ...(r.id === "refuses" ? [target("other", "shipped")] : []),
      ],
      {
        async apply(w, ctx) {
          if (ctx.reaction.id === "fails") throw new Error("database is down");
          return { status: "refused", detail: `not ${w.target.subjectId}` };
        },
      }
    );
    const t = await park(await run(await session([])));
    const data = { transitionId: t.transitionId };
    const { retryLimit } = REACTIONS_RETRY;
    for (let retryCount = 0; retryCount <= retryLimit; retryCount++) {
      await expect(
        handleReactions(data, { retryCount, retryLimit })
      ).rejects.toThrow("database is down");
    }
    const log = await logOf(t.transitionId);
    // Two targets, two refusals: one row each, not one per try.
    expect(
      log
        .filter((l) => l.data.code === "refused")
        .map((l) => l.data.target)
        .sort()
    ).toEqual(["entity:other", "entity:refuses"]);
    expect(log.filter((l) => l.data.code === "failed")).toHaveLength(
      retryLimit + 1
    );
  });

  /**
   * RED for the person when `overtakenByAPerson` answers false; RED for the
   * others when it takes any later move as a person's.
   */
  it.each([
    ["a person", "human", null, null, 0],
    ["a person's approval of an agent's move", "agent", "u1", null, 0],
    ["an agent", "agent", null, null, 1],
    ["the system", "system", null, null, 1],
    ["a rule acting in the person's name", "human", null, { by: "rule" }, 1],
  ])(
    "what the plan reads was set after the fact by %s",
    async (_who, actorKind, approvedBy, cause, applied) => {
      registerReactionSource({
        id: "test",
        subjectTypes: ["playbook_run"],
        list: async () => [rule("moves")],
      });
      const thing = randomUUID();
      const effect = stub(async () => [target(thing, "shipped")]);
      const move = (to: string, when: string) =>
        q(
          `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
           values ($1, $2::jsonb, now() + $3::interval)`,
          [
            randomUUID(),
            JSON.stringify({
              subjectType: "entity",
              subjectId: thing,
              to,
              actorKind,
              ...(approvedBy ? { approvedBy } : {}),
              ...(cause ? { cause } : {}),
            }),
            when,
          ]
        );
      const t = await park(await run(await session([])));
      // Before the fact, or to another status than the plan reads: no matter.
      await move("open", "-1 hour");
      await move("shelved", "1 minute");
      const data = { transitionId: t.transitionId };
      expect((await handleReactions(data)).applied).toBe(1);

      await move("open", "1 minute");
      const later = await handleReactions(data);
      expect(later.applied).toBe(applied);
      expect(effect.applied).toHaveLength(1 + applied);
      if (!applied) {
        // Final: logged, the job does not fail.
        expect((await logOf(t.transitionId)).at(-1)!.data).toMatchObject({
          code: "moved_meanwhile",
          detail: "a person set it to open after this happened",
        });
      }
    }
  );

  /** RED when the plan loop has no catch: the second rule never acts. */
  it("a rule whose plan throws stops only itself: the others act once, and its retry acts", async () => {
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("breaks"), rule("works", { order: 2 })],
    });
    let down = true;
    const done = new Set<string>();
    stub(
      async (_t, r) => {
        if (r.id === "breaks" && down) throw new Error("database is down");
        return [target(r.id, "shipped")];
      },
      {
        async apply(w) {
          const id = w.target.subjectId;
          if (done.has(id)) return { status: "unchanged" };
          done.add(id);
          return { status: "applied", transitionIds: [] };
        },
      }
    );
    const t = await park(await run(await session([])));
    const data = { transitionId: t.transitionId };
    await expect(
      handleReactions(data, { retryCount: 0, retryLimit: 9 })
    ).rejects.toThrow("database is down");
    expect([...done]).toEqual(["works"]);

    down = false;
    const again = await handleReactions(data, { retryCount: 1, retryLimit: 9 });
    expect(again.applied).toBe(1);
    expect([...done]).toEqual(["works", "breaks"]);
    expect(
      (await logOf(t.transitionId)).map((l) => [l.subject_id, l.data.code])
    ).toEqual([
      ["breaks", "failed"],
      ["works", "applied"],
      ["breaks", "applied"],
    ]);
  });

  /**
   * "Send again" on a job that failed days ago: the acts' own keys are purged,
   * so the log says what is left. RED when `left` in `handleReactions` is
   * always null: `works` acts a third time, and `new` acts on an old move.
   */
  it.each([
    ["apply", 0],
    ["plan", 1],
  ])(
    "a job sent again days later runs only the rule whose %s failed",
    async (step, planned) => {
      const rules = [rule("works"), rule("breaks", { order: 2 })];
      registerReactionSource({
        id: "test",
        subjectTypes: ["playbook_run"],
        list: async () => rules,
      });
      let down = true;
      const acted: string[] = [];
      stub(
        async (_t, r) => {
          if (r.id === "breaks" && down && step === "plan")
            throw new Error("database is down");
          return [target(r.id, "shipped")];
        },
        {
          // No key of its own: it acts each time it is asked.
          async apply(w, ctx) {
            if (ctx.reaction.id === "breaks" && down)
              throw new Error("database is down");
            acted.push(w.target.subjectId);
            return { status: "applied", transitionIds: [] };
          },
        }
      );
      const t = await park(await run(await session([])));
      const data = { transitionId: t.transitionId };
      for (const retryCount of [0, 1]) {
        await expect(
          handleReactions(data, { retryCount, retryLimit: 1 })
        ).rejects.toThrow("database is down");
      }
      // Within the day a retry asks every rule: its act's key answers it.
      expect(acted).toEqual(["works", "works"]);
      expect(
        (await logOf(t.transitionId)).filter(
          (l) => l.data.code === "failed" && l.data.target === null
        )
      ).toHaveLength(planned * 2);

      await q(
        `update lifecycle_transition_outbox set created_at = now() - interval '3 days' where transition_id = $1`,
        [t.transitionId]
      );
      rules.push(rule("new", { order: 3 }));
      down = false;
      const again = await handleReactions(data, {
        retryCount: 2,
        retryLimit: 2,
      });
      expect(again.applied).toBe(1);
      expect(acted).toEqual(["works", "works", "breaks"]);
    }
  );

  it("D3: a move into done is PROPOSED; an effect that cannot propose skips it, logged", async () => {
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("done-mover")],
    });
    const cannot = stub(async () => [target("e2", "shipped", "done")]);
    const t1 = await park(await run(await session([])));
    expect(await handleReactions({ transitionId: t1.transitionId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 1,
    });
    expect(cannot.applied).toEqual([]);
    expect((await logOf(t1.transitionId))[0]!.data).toMatchObject({
      code: "needs_proposal",
    });

    const proposed: unknown[] = [];
    const proposalId = randomUUID();
    const can = stub(async () => [target("e3", "shipped", "done")], {
      async propose(w, ctx) {
        proposed.push({ w, cause: ctx.cause });
        return { status: "proposed", proposalId };
      },
    });
    const t2 = await park(await run(await session([])));
    expect(await handleReactions({ transitionId: t2.transitionId })).toEqual({
      applied: 0,
      proposed: 1,
      skipped: 0,
    });
    expect(can.applied).toEqual([]);
    expect(proposed).toEqual([
      expect.objectContaining({
        cause: expect.objectContaining({ reactionId: "done-mover", depth: 1 }),
      }),
    ]);
    expect(await logOf(t2.transitionId)).toEqual([
      expect.objectContaining({
        type: "reaction.proposed",
        data: expect.objectContaining({ proposalId }),
      }),
    ]);
  });

  it("an effect whose door is not in this process is skipped and logged, never guessed", async () => {
    resetReactionEffectsForTests(); // meet_outcomes is api-side: unfilled here
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("api-side", { order: 99 })],
    });
    const t = await park(await run(await session([])));
    await handleReactions({ transitionId: t.transitionId });
    expect(await logOf(t.transitionId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subject_id: "api-side",
          data: expect.objectContaining({ code: "effect_unavailable" }),
        }),
      ])
    );
  });

  // The revert that turns it red: return `result` without the throw in
  // `workReactionsJob`.
  it("a rule whose effect is not registered fails its job, and acts once it is", async () => {
    resetReactionEffectsForTests();
    let on = false;
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("api-side", { order: 99 })],
    });
    registerReactionStateSource(async () => new Map([["api-side", on]]));
    const t = await park(await run(await session([])));
    const data = { transitionId: t.transitionId };
    // Paused, the rule has nothing to do: its missing effect fails nothing.
    await workReactionsJob({ data, retryCount: 0, retryLimit: 9 });
    on = true;
    await expect(
      workReactionsJob({ data, retryCount: 1, retryLimit: 9 })
    ).rejects.toThrow("no effect registered for");
    stub(async () => [target("e9", "x")]);
    expect(
      await workReactionsJob({ data, retryCount: 2, retryLimit: 9 })
    ).toMatchObject({ applied: 1 });
  });

  it("a write that throws is logged and fails the job (retried), after the others ran", async () => {
    registerReactionSource({
      id: "test",
      subjectTypes: ["playbook_run"],
      list: async () => [rule("boom")],
    });
    stub(async () => [target("e4", "x")], {
      async apply() {
        throw new Error("door down");
      },
    });
    const s = await session();
    const t = await park(await run(s));
    await expect(
      handleReactions({ transitionId: t.transitionId })
    ).rejects.toThrow("door down");
    // Default 4 still ran in the same job.
    expect(await statusOf(s)).toBe("paused");
    expect(
      (await logOf(t.transitionId)).map((l) => l.data.code).sort()
    ).toEqual(["applied", "failed"]);
  });
});

describe("a receipt born auto_approved (its insert owes no move)", () => {
  async function receipt(status = "auto_approved"): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, created_at)
       values ($1, 'playbook', 'pb-1', 'update', '{}'::jsonb, $2, 'u1', 'agent-1', now())`,
      [id, status]
    );
    return id;
  }

  it("its door queues ONE delayed job; the job runs the approval rules on it as on any approval", async () => {
    h.sent.length = 0;
    const id = await receipt();
    await queueReceiptReactions(id);
    expect(h.sent).toEqual([
      [
        REACTIONS_QUEUE,
        { bornProposalId: id },
        {
          singletonKey: `reaction:born:${id}`,
          singletonSeconds: REACTION_FACT_DEDUP_SECONDS,
          startAfter: RECEIPT_REACTIONS_DELAY_S,
        },
      ],
    ]);

    const seen: unknown[] = [];
    registerReactionEffect({
      key: "meet_outcomes",
      async plan(t) {
        seen.push(t);
        return [
          {
            target: { subjectType: "slot", subjectId: "s/k" },
            to: "done",
            toCategory: "done",
            expectedFrom: "pending",
            ownerUserId: "u1",
            detail: {},
            say: { name: "Recipe", applied: "Met “Recipe”." },
          },
        ];
      },
      async apply() {
        return { status: "applied", transitionIds: [] };
      },
    });
    expect(await handleReactions({ bornProposalId: id })).toEqual({
      applied: 1,
      proposed: 0,
      skipped: 0,
    });
    expect(seen).toEqual([
      expect.objectContaining({
        transitionId: id,
        subjectType: "proposal",
        from: null,
        to: "auto_approved",
        targetType: "playbook",
        targetId: "pb-1",
      }),
    ]);
    expect(await logOf(id)).toEqual([
      expect.objectContaining({
        type: "reaction.applied",
        subject_id: "builtin:outcome-met-where-filed",
      }),
    ]);
  });

  it("a receipt that no longer stands auto_approved (its write failed) runs nothing", async () => {
    let planned = 0;
    registerReactionEffect({
      key: "meet_outcomes",
      async plan() {
        planned++;
        return [];
      },
      async apply() {
        return { status: "unchanged" };
      },
    });
    const id = await receipt("approval_failed");
    expect(await handleReactions({ bornProposalId: id })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
    expect(planned).toBe(0);
  });
});
