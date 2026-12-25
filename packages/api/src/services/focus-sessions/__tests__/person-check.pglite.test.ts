/**
 * AFTER THE PERSON DECIDED: their choice counts for the check that asks for it,
 * the agent is told what holds its close, and a question it took back says so.
 *
 * The sessions, checks, questions and answers are those of a trial run of
 * 25 Dec 2026 (five leads, all left open after the person had decided). Real:
 * the person's answer door, the grade door, the close's own reading, the
 * `synap_evaluate_session` reply with the judge client against a fake IS.
 * Stubbed as in `judge-unavailable-gate.pglite.test.ts`, and the decision
 * entity's door (its own suite).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the fake IS answers on `/api/judge-criteria`. */
    judge: null as null | (() => Response),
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
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../stage-subject-status.js", () => ({
  writeStageSubjectStatus: async () => ({ status: "skipped" }),
  writeGatePassStatuses: async () => ({ entered: { status: "skipped" } }),
}));
vi.mock("../evaluations/judge-material.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadProducedMaterial: async () => [],
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: vi.fn(async () => ({
    endpoint: "http://is",
    serviceApiKey: "k",
  })),
}));

vi.mock("../../decisions/decision-entity-door.js", () => ({
  createDecisionEntity: async () => "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  updateDecisionEntity: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { sessionEvaluationHandlers } from "../../../routers/mcp/handlers/session-evaluation.js";
import {
  answerSessionSlot,
  describeAnswerRefusal,
  relaySessionAnswer,
} from "../session-answer.js";
import { listOwedSlots } from "../owed-outputs.js";
import { checkSettledByChoice, personCheckLine } from "../person-check.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const OWNER = randomUUID();

const judged = (key: string, statement: string) => ({
  key,
  statement,
  check: { kind: "judge" },
});
const CHOSEN = {
  key: "lead-decision-chosen",
  statement:
    "The person chose pursue, nurture or drop, and the lead records the choice.",
  check: { kind: "human" },
  stageKey: "decide",
};
const CRITERIA = [
  judged("fit-verdict", "Fit verdict"),
  judged(
    "lead-facts-sourced",
    "Every fact added to the lead names where it came from."
  ),
  CHOSEN,
];
const options = [
  { label: "Drop", value: "drop", recommended: true },
  { label: "Nurture", value: "nurture" },
  { label: "Pursue", value: "pursue", caution: "Annecy is two hours away" },
];
const ask = (over: Record<string, unknown> = {}) => ({
  key: "brumelle-annecy-nine-staff-drop-nurture-or-pursu",
  kind: "ask",
  label: "Brumelle (Annecy, nine staff): drop, nurture or pursue?",
  owner: "human",
  blockedReason: "decision",
  why: "You decide each lead yourself.",
  owedSince: "2026-12-25T08:44:03.000Z",
  ask: { mode: "choose", options },
  ...over,
});
/** The first question, which the agent took back 25 seconds before the answer. */
const TAKEN_BACK = ask({
  key: "lead-decision-chosen",
  kind: "output",
  label: "Decision on Brumelle",
  retiredAt: "2026-12-25T08:44:18.477Z",
  retiredReason: "withdrawn",
});

async function session(outputs: unknown[]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, criteria, expected_outputs, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Qualify the lead Brumelle', 'active', $3::jsonb, $4::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, OWNER, JSON.stringify(CRITERIA), JSON.stringify(outputs)]
  );
  return id;
}
const SHOWN = { key: CHOSEN.key, statement: CHOSEN.statement };
const tap = (
  sessionId: string,
  expectedLabel: string,
  value = "drop",
  confirmsCheck: typeof SHOWN | undefined = SHOWN
) =>
  answerSessionSlot({
    sessionId,
    userId: OWNER,
    expectedLabel,
    confirmsCheck,
    value: {
      type: "chip",
      chip: options.find((o) => o.value === value)!,
    },
  } as never);
const grades = async (id: string) =>
  (
    await q<{ criterion_key: string; verdict: string; evaluator_kind: string }>(
      `select criterion_key, verdict, evaluator_kind from session_evaluations where session_id = $1 order by created_at`,
      [id]
    )
  ).rows;
const evaluate = async (sessionId: string) => {
  const out = (await sessionEvaluationHandlers.synap_evaluate_session({
    toolName: "synap_evaluate_session",
    args: { sessionId },
    userId: OWNER,
    apiKeyScopes: ["mcp.write"],
    agentUserId: null,
  } as never)) as { content: Array<{ text: string }> };
  return JSON.parse(out.content[0]!.text) as {
    verdict: { requiredUnmet: number };
    close?: string;
  };
};
const judge = (verdicts: Record<string, "pass" | "fail">) => () =>
  Response.json({
    decider: "llm",
    model: "judge/model-b",
    verdicts: Object.entries(verdicts).map(([key, verdict]) => ({
      key,
      verdict,
      rationale: "read the lead",
    })),
  });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human')`,
    [OWNER]
  );
}, 120_000);
beforeEach(() => {
  h.judge = judge({ "fit-verdict": "pass", "lead-facts-sourced": "pass" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => h.judge!())
  );
});

describe("the person's choice counts for the check that asks for it", () => {
  it("whatever key the agent asked it under", async () => {
    const id = await session([ask()]);
    const out = await tap(id, ask().label);
    expect(out).toMatchObject({
      status: "answered",
      graded: { recorded: true },
    });
    expect(await grades(id)).toEqual([
      {
        criterion_key: "lead-decision-chosen",
        verdict: "pass",
        evaluator_kind: "human",
      },
    ]);
  });

  it("never when an option is not named in the check: that answer may be a no", () => {
    const slot = (labels: string[], more = {}) =>
      ask({
        ask: {
          mode: "choose",
          options: labels.map((label) => ({ label })),
          ...more,
        },
      }) as never;
    const approved = [
      { ...CHOSEN, statement: "The person approved the draft." },
    ] as never;
    expect(checkSettledByChoice(slot(["Approve", "Change it"]), approved)).toBe(
      null
    );
    const both = [CHOSEN] as never;
    expect(checkSettledByChoice(slot(["Drop", "Wait"]), both)).toBe(null);
    expect(
      checkSettledByChoice(slot(["Drop", "Pursue"], { allowOther: true }), both)
    ).toBe(null);
    // A word inside another is not that word.
    expect(checkSettledByChoice(slot(["Drop", "Lea"]), both)).toBe(null);
    // Two checks ask it: not sure which.
    expect(
      checkSettledByChoice(slot(["Drop", "Pursue"]), [
        CHOSEN,
        { ...CHOSEN, key: "again" },
      ] as never)
    ).toBe(null);
    expect(checkSettledByChoice(slot(["Drop", "Pursue"]), both)).toEqual(SHOWN);
  });

  it("only when the card said so, in the sentence the check still has", async () => {
    const silent = await session([ask()]);
    const out = await answerSessionSlot({
      sessionId: silent,
      userId: OWNER,
      expectedLabel: ask().label,
      value: { type: "chip", chip: options[0]! },
    } as never);
    expect(out).toMatchObject({ status: "answered" });
    expect(await grades(silent)).toEqual([]);

    const changed = await session([ask()]);
    await tap(changed, ask().label, "drop", {
      ...SHOWN,
      statement: "The person chose pursue, nurture or drop.",
    });
    expect(await grades(changed)).toEqual([]);
  });

  it("never by an answer an agent relays", async () => {
    const id = await session([ask()]);
    const out = await relaySessionAnswer({
      sessionId: id,
      userId: OWNER,
      agentUserId: randomUUID(),
      disposition: "answered",
      slotLabel: ask().label,
      quote: "Drop Brumelle",
      value: { type: "chip", chip: options[0]! },
    });
    expect(out.status).toBe("relayed");
    expect(await grades(id)).toEqual([]);
  });

  it("the card is told, in the check's whole sentence, until it is graded", async () => {
    const id = await session([ask()]);
    const card = async () =>
      (
        await listOwedSlots({
          userId: OWNER,
          scope: { workspaceLens: undefined, projectLens: undefined },
          limit: 100,
          needsYouLens: true,
        })
      )
        .filter((s) => s.sessionId === id)
        .map((s) => s.confirmsCheck);
    expect(await card()).toEqual([SHOWN]);
    const { gradeCriterionAsOwner } =
      await import("../evaluations/evaluate.js");
    await gradeCriterionAsOwner({
      sessionId: id,
      userId: OWNER,
      criterionKey: CHOSEN.key,
      verdict: "fail",
    });
    expect(await card()).toEqual([undefined]);
  });

  it("a grade the person already gave stands", async () => {
    const id = await session([ask()]);
    const { gradeCriterionAsOwner } =
      await import("../evaluations/evaluate.js");
    await gradeCriterionAsOwner({
      sessionId: id,
      userId: OWNER,
      criterionKey: "lead-decision-chosen",
      verdict: "fail",
    });
    await tap(id, ask().label);
    expect((await grades(id)).map((g) => g.verdict)).toEqual(["fail"]);
  });

  it("the agent hears before the answer whether it will count, else what to name", async () => {
    const id = await session([ask()]);
    const line = (slot: unknown) =>
      personCheckLine({ sessionId: id, userId: OWNER, slot: slot as never });
    expect(await line(ask())).toContain(
      `also confirms their own check "lead-decision-chosen"`
    );
    const unsure = ask({
      ask: { mode: "choose", options: [{ label: "Yes" }, { label: "Later" }] },
    });
    expect(await line(unsure)).toContain(
      `unblocksTarget {"criterion": "lead-decision-chosen"}`
    );
    expect(
      await line({
        ...unsure,
        unblocksTarget: { criterion: "lead-decision-chosen" },
      })
    ).toBeUndefined();
  });
});

describe("the reply says what holds the close", () => {
  it("nothing does once only the person's own check is left", async () => {
    const id = await session([]);
    const out = await evaluate(id);
    expect(out.verdict.requiredUnmet).toBe(0);
    expect(out.close).toContain("Nothing holds the close any more: close it");
    expect(out.close).toContain("lead-decision-chosen (the person checks it)");
  });

  it("a failed check does, by name", async () => {
    h.judge = judge({ "fit-verdict": "pass", "lead-facts-sourced": "fail" });
    const out = await evaluate(await session([]));
    expect(out.verdict.requiredUnmet).toBe(1);
    expect(out.close).toContain("Holds your close: lead-facts-sourced.");
  });

  it("so does a question the person still owes", async () => {
    const out = await evaluate(await session([ask()]));
    expect(out.verdict.requiredUnmet).toBe(0);
    expect(out.close).toMatch(/^Holds your close: brumelle/);
  });
});

describe("a question the agent took back", () => {
  const said = async (id: string) => {
    const out = await tap(id, TAKEN_BACK.label);
    return out.status === "answered"
      ? ""
      : describeAnswerRefusal(out, TAKEN_BACK.label, id).message;
  };

  it("says so, and where the same question stands", async () => {
    const id = await session([TAKEN_BACK, ask()]);
    const open = await said(id);
    expect(open).not.toContain("cancelled");
    expect(open).toContain("the agent took this question back.");
    expect(open).toContain(`The same question stands at "${ask().label}".`);

    await tap(id, ask().label);
    expect(await said(id)).toContain(
      `The same question was answered at "${ask().label}".`
    );
  });

  it("names no other question when the choice is another one", async () => {
    const other = ask({
      ask: { mode: "choose", options: [{ label: "Yes" }, { label: "No" }] },
    });
    expect(await said(await session([TAKEN_BACK, other]))).not.toContain(
      "The same question"
    );
  });
});
