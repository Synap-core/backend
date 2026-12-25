/**
 * `evaluateSession({ criterionKeys })` grades ONLY the criteria a fact is
 * about — the event re-check (`dev-loop/recheck-criteria.ts`) depends on it:
 * a merged PR must re-grade the criteria on that PR and never spend a check
 * on the rest of the session.
 *
 * Real: `evaluateSession` and its pending filter, over a PGlite session row.
 * Stubbed: the evaluation ledger (`record.ts` — what is RECORDED is the
 * assertion; its own retry/escalation has its own tests).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  recorded: [] as Array<{ criterionKey: string; verdict: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: { focusSessions: actual.focusSessions as never },
    }),
  };
});
vi.mock("./record.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    listSessionEvaluations: async () => [],
    recordSessionEvaluation: async (p: {
      criterionKey: string;
      verdict: string;
    }) => {
      h.recorded.push({ criterionKey: p.criterionKey, verdict: p.verdict });
      return { status: "recorded", exhausted: false };
    },
  };
});

vi.mock("../../capabilities/execute-capability.js", () => ({
  executeCapability: async () => ({ kind: "run", result: { passed: true } }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { focusSessions } from "@synap/database";
import { evaluateSession } from "./evaluate.js";

const USER = "user-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const CRITERIA = [
  {
    key: "pr-backend-255",
    statement: "PR merged",
    check: { kind: "evidence", evidenceKey: "merged" },
  },
  {
    key: "ci",
    statement: "CI green",
    check: { kind: "evidence", evidenceKey: "pr-backend-255" },
  },
  {
    key: "docs",
    statement: "Docs written",
    check: { kind: "evidence", evidenceKey: "docs" },
  },
];
const EVIDENCE = {
  merged: { passed: true },
  "pr-backend-255": { passed: true },
  docs: { passed: true },
};

let sessionId = "";

beforeAll(async () => {
  await h.client!.exec(ddlFor(focusSessions as unknown as PgTable));
  sessionId = randomUUID();
  await h.client!.query(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Ship', 'active', '[]'::jsonb, $3::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [sessionId, USER, JSON.stringify(CRITERIA)]
  );
}, 120_000);
afterAll(async () => {
  await h.client?.close();
});
beforeEach(() => {
  h.recorded.length = 0;
});

describe("evaluateSession criterionKeys", () => {
  it("grades only the criteria whose key or evidence key is listed", async () => {
    const r = await evaluateSession({
      sessionId,
      userId: USER,
      evidence: EVIDENCE,
      kinds: ["evidence"],
      criterionKeys: ["pr-backend-255"],
    });
    expect(r.status).toBe("evaluated");
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "ci",
      "pr-backend-255",
    ]);
  });

  // The round of 25 Dec 2026: the check is "payment-matched", the name it
  // listens to "payment-reference"; the agent could only know the first.
  it("takes proof posted under a check's own key, unless another check listens to that name", async () => {
    const id = randomUUID();
    const criteria = [
      ...CRITERIA,
      {
        key: "payment-matched",
        statement: "A payment was found",
        check: { kind: "evidence", evidenceKey: "payment-reference" },
      },
    ];
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Bill', 'active', '[]'::jsonb, $3::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [id, USER, JSON.stringify(criteria)]
    );
    const post = (evidence: typeof EVIDENCE | Record<string, never>) =>
      evaluateSession({ sessionId: id, userId: USER, evidence });

    const none = await post({});
    if (none.status !== "evaluated") throw new Error(none.status);
    expect(none.results.find((r) => r.key === "payment-matched")).toMatchObject(
      {
        status: "skipped",
        reason: 'No evidence posted yet: post it under "payment-reference".',
      }
    );
    expect(h.recorded).toEqual([]);

    await post({
      "payment-matched": { passed: true },
      // The key of one check and the name "ci" listens to: only "ci" takes it.
      "pr-backend-255": { passed: true },
    } as never);
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "ci",
      "payment-matched",
    ]);
  });

  it("without it, every pending criterion is graded (unchanged behaviour)", async () => {
    await evaluateSession({
      sessionId,
      userId: USER,
      evidence: EVIDENCE,
      kinds: ["evidence"],
    });
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "ci",
      "docs",
      "pr-backend-255",
    ]);
  });
});

// db6a5e17: a judge run on a stage whose work does not exist yet spends one
// of its 2 attempts for nothing.
describe("evaluateSession is bounded to the stages the session has reached", () => {
  const cap = (key: string, stageKey?: string) => ({
    key,
    statement: key,
    check: { kind: "capability", capability: "check.verb" },
    ...(stageKey ? { stageKey } : {}),
  });
  let staged = "";
  beforeAll(async () => {
    staged = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, current_stage, stages, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Stage it', 'active', 'board', $3::jsonb, '[]'::jsonb, $4::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [
        staged,
        USER,
        JSON.stringify([
          { key: "open", name: "Open" },
          { key: "board", name: "Board" },
          { key: "act3", name: "Act 3" },
        ]),
        JSON.stringify([
          cap("on-subject", "open"),
          cap("board-drawn", "board"),
          cap("act3-theme", "act3"),
          cap("unstaged"),
        ]),
      ]
    );
  });

  it("by default grades the current and earlier stages, and SKIPS a later one with why", async () => {
    const r = await evaluateSession({ sessionId: staged, userId: USER });
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "board-drawn",
      "on-subject",
      "unstaged",
    ]);
    if (r.status !== "evaluated") throw new Error(r.status);
    const later = r.results.find((x) => x.key === "act3-theme");
    expect(later).toMatchObject({ status: "skipped" });
    expect(later?.reason).toContain("not reached");
  });

  it("a session at a stage its process no longer lists grades everything (an unknown place skips nothing)", async () => {
    const renamed = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, current_stage, stages, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Renamed', 'active', 'gone', $3::jsonb, '[]'::jsonb, $4::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [
        renamed,
        USER,
        JSON.stringify([
          { key: "open", name: "Open" },
          { key: "act3", name: "Act 3" },
        ]),
        JSON.stringify([cap("on-subject", "open"), cap("act3-theme", "act3")]),
      ]
    );
    const r = await evaluateSession({ sessionId: renamed, userId: USER });
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "act3-theme",
      "on-subject",
    ]);
    if (r.status !== "evaluated") throw new Error(r.status);
    expect(r.results.some((x) => x.status === "skipped")).toBe(false);
  });

  it("a closed session in no stage grades its staged criteria (it enters no more stages)", async () => {
    const closed = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, current_stage, stages, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Fixed main red', 'closed', null, $3::jsonb, '[]'::jsonb, $4::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [
        closed,
        USER,
        JSON.stringify([
          { key: "claim", name: "Claim" },
          { key: "fix", name: "Fix" },
        ]),
        JSON.stringify([cap("one-owner", "claim"), cap("pr-opened", "fix")]),
      ]
    );
    const r = await evaluateSession({ sessionId: closed, userId: USER });
    expect(h.recorded.map((x) => x.criterionKey).sort()).toEqual([
      "one-owner",
      "pr-opened",
    ]);
    if (r.status !== "evaluated") throw new Error(r.status);
    expect(r.results.some((x) => x.status === "skipped")).toBe(false);
  });

  it("an explicit stageKey still grades that stage (the check gate, unchanged)", async () => {
    await evaluateSession({
      sessionId: staged,
      userId: USER,
      stageKey: "act3",
    });
    expect(h.recorded.map((x) => x.criterionKey)).toEqual(["act3-theme"]);
  });
});

describe("outcomeParameter — what a capability check is told about the outcome", () => {
  it("hands the slot the criterion names by outputKey, ref included", async () => {
    const { outcomeParameter } = await import("./evaluate.js");
    const slots = [
      { kind: "document", label: "Spec", key: "spec" },
      {
        kind: "pull_request",
        label: "PR backend #255",
        key: "pr-backend-255",
        ref: { url: "https://github.com/Synap-core/backend/pull/255" },
      },
    ];
    expect(outcomeParameter(slots, { outputKey: "pr-backend-255" })).toEqual({
      outcome: {
        key: "pr-backend-255",
        kind: "pull_request",
        label: "PR backend #255",
        ref: { url: "https://github.com/Synap-core/backend/pull/255" },
      },
    });
    expect(outcomeParameter(slots, { outputKey: "nope" })).toEqual({});
    expect(outcomeParameter(null, { outputKey: "spec" })).toEqual({});
    // Sharing the key pairs nothing: no outputKey, no outcome (W4).
    expect(outcomeParameter(slots, {})).toEqual({});
  });
});
