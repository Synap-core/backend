/**
 * A session HELD ON AI (its run's Synap AI turn was refused because AI is not
 * available, api `run-turn-end.ts` `holdRunOnAi`: paused on a hold whose
 * `ref` is `ai`) keeps its run and itself alive: the reapers read it as
 * waiting, not idle (`sessionHeldOnAiWhere`, @synap/database). A payer's wait
 * has no end the pod sets (founder decision 3 of the AI credits wave), and a
 * budget wait can last until the next month.
 *
 * On PGlite, through the REAL handlers and their REAL WHERE clauses. Every
 * case pairs an AI-held session with otherwise-identical twins: one paused on
 * another hold, one whose AI hold is no longer current (a newer move), so a
 * guard that spared every paused session fails the other half.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  channels,
  focusSessions,
  proposals,
  automationRuns,
  automationStepRuns,
  playbookRuns,
  messages,
  chatTurns,
  events,
  eventOutbox,
  lifecycleTransitionOutbox,
  sessionStageRuns,
  sessionRunners,
  links,
  tools,
  users,
  waits,
} from "@synap/database/schema";
import { AI_HOLD_REF } from "@synap/database";
import { handleFocusSessionReaper } from "../focus-session-reaper.js";
import { handlePlaybookRunReaper } from "../playbook-run-reaper.js";
import {
  registerSessionCloser,
  registerStoppedSessionStaler,
} from "../../utils/session-close.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const closed: string[] = [];

/** A session idle for 30 hours, in `status`. */
async function session(status: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata, expected_outputs, started_at, updated_at, channel_id)
     values ($1, 'u1', 'g', $2, '{}'::jsonb, '[]'::jsonb, now() - interval '2 days', now() - interval '30 hours', $3)`,
    [id, status, randomUUID()]
  );
  return id;
}

/** One recorded move of the session, `hoursAgo` back, with its hold. */
async function move(
  sessionId: string,
  p: { to: string; category: string; hold?: unknown; hoursAgo: number }
): Promise<void> {
  const transitionId = randomUUID();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, emit_context, delivered, attempts, created_at)
     values ($1, $2::jsonb, '{}'::jsonb, '{}', 0, now() - ($3::int * interval '1 hour'))`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType: "focus_session",
        subjectId: sessionId,
        to: p.to,
        category: p.category,
        ...(p.hold ? { hold: p.hold } : {}),
      }),
      p.hoursAgo,
    ]
  );
}

const AI_HOLD = {
  on: "external",
  ref: AI_HOLD_REF,
  reason: "No AI credits left",
  until: { moves: "ai:available" },
  wake: true,
  resumeTo: "active",
  since: new Date().toISOString(),
};
const OTHER_HOLD = {
  ...AI_HOLD,
  ref: "vendor reply",
  until: { date: "2099-01-01T00:00:00.000Z" },
};
/** A check gate whose AI judge could not run for a payer state (stage-gate `checkGatePause`). */
const GATE_ON_AI = { ...AI_HOLD, ref: "check:review" };
/**
 * The same gate on a dated retry: its judge could not run for the AI
 * service's own state (the AI budget paused) or another fault (decision 8).
 * Still a wait on AI: staled, nothing would grade it again (finding b058af24).
 */
const GATE_DATED = { ...OTHER_HOLD, on: "thing", ref: "check:review" };
/**
 * A check the judge graded and FAILED: no `until`, it waits on the agent's
 * own work, not on AI: the window applies. The twin that rules out "every
 * `check:` hold is spared".
 */
const GATE_FAILED = {
  on: "thing",
  ref: "check:review",
  reason: 'The check of "work" did not pass: audit.',
  resumeTo: "active",
  since: new Date().toISOString(),
};

/**
 * The sessions: held on AI (a refused run's `ref: ai` hold, a check gate's
 * `ai:available` hold and its dated retry), paused on another hold (a vendor
 * date, a check that really failed), and an AI hold that is no longer current.
 */
async function trio(): Promise<{
  onAi: string;
  gateOnAi: string;
  onOther: string;
  gateDated: string;
  gateFailed: string;
  wasOnAi: string;
}> {
  const onAi = await session("paused");
  await move(onAi, {
    to: "paused",
    category: "paused",
    hold: AI_HOLD,
    hoursAgo: 30,
  });
  const onOther = await session("paused");
  await move(onOther, {
    to: "paused",
    category: "paused",
    hold: OTHER_HOLD,
    hoursAgo: 30,
  });
  // Held on AI once, resumed since, and paused again on another hold: the
  // AI hold is not the CURRENT one.
  const wasOnAi = await session("paused");
  await move(wasOnAi, {
    to: "paused",
    category: "paused",
    hold: AI_HOLD,
    hoursAgo: 40,
  });
  await move(wasOnAi, { to: "active", category: "active", hoursAgo: 35 });
  await move(wasOnAi, {
    to: "paused",
    category: "paused",
    hold: OTHER_HOLD,
    hoursAgo: 31,
  });
  const gateOnAi = await session("paused");
  await move(gateOnAi, {
    to: "paused",
    category: "paused",
    hold: GATE_ON_AI,
    hoursAgo: 30,
  });
  const gateDated = await session("paused");
  await move(gateDated, {
    to: "paused",
    category: "paused",
    hold: GATE_DATED,
    hoursAgo: 30,
  });
  const gateFailed = await session("paused");
  await move(gateFailed, {
    to: "paused",
    category: "paused",
    hold: GATE_FAILED,
    hoursAgo: 30,
  });
  return { onAi, gateOnAi, onOther, gateDated, gateFailed, wasOnAi };
}

const statusOf = async (table: string, id: string) =>
  (
    await q<{ status: string }>(`select status from ${table} where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

beforeAll(async () => {
  for (const t of [
    channels,
    focusSessions,
    proposals,
    automationRuns,
    automationStepRuns,
    playbookRuns,
    messages,
    chatTurns,
    events,
    lifecycleTransitionOutbox,
    // The outbox a Wait change owes its fact into (`WAIT_FACT_DOOR`).
    eventOutbox,
    // A pause's `until` is its Wait (Waits plan W2), bound by the pause door.
    waits,
    // A dated `until` that names a whole day (`2099-01-01T00:00:00.000Z`) is
    // the OWNER's day (THE ONE DATE RULE): its Wait reads the owner's zone.
    users,
    sessionStageRuns,
    sessionRunners,
    links,
    tools,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  registerStoppedSessionStaler(async ({ sessionId }) => ({
    sessionId,
    retiredSlots: 0,
    closedQuestions: 0,
  }));
  registerSessionCloser(async ({ sessionId }) => {
    closed.push(sessionId);
    return {
      session: { id: sessionId, status: "closed" },
      counts: { pending: 0, unfinishedOutputs: 0, expiredEphemerals: 0 },
      warnings: [],
    };
  });
}, 120_000);

beforeEach(async () => {
  closed.length = 0;
  await h.client!.exec(
    "delete from focus_sessions; delete from playbook_runs; delete from session_stage_runs; delete from lifecycle_transition_outbox;"
  );
});

describe("focus-session reaper: a session held on AI is not idle", () => {
  it("never stales a quiet session held on AI (a refused run's, a check gate's on AI or on a dated retry); stales its twins on another hold, a failed check or a hold no longer current", async () => {
    const { onAi, gateOnAi, onOther, gateDated, gateFailed, wasOnAi } =
      await trio();
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", onAi)).toBe("paused");
    expect(await statusOf("focus_sessions", gateOnAi)).toBe("paused");
    expect(await statusOf("focus_sessions", gateDated)).toBe("paused");
    expect(await statusOf("focus_sessions", gateFailed)).toBe("stale");
    expect(await statusOf("focus_sessions", onOther)).toBe("stale");
    expect(await statusOf("focus_sessions", wasOnAi)).toBe("stale");
  });
});

describe("playbook-run reaper: a run whose session is held on AI is not reaped", () => {
  async function runOn(sessionId: string): Promise<string> {
    const run = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
       values ($1, $2, $3, 'is-agent', 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
      [run, randomUUID(), sessionId]
    );
    return run;
  }

  it("leaves a Synap AI run held on AI running past every window; the twins fail", async () => {
    const { onAi, gateOnAi, onOther, gateDated, gateFailed, wasOnAi } =
      await trio();
    const held = await runOn(onAi);
    const gated = await runOn(gateOnAi);
    const dated = await runOn(gateDated);
    const failedCheck = await runOn(gateFailed);
    const other = await runOn(onOther);
    const was = await runOn(wasOnAi);
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", held)).toBe("running");
    expect(closed).not.toContain(onAi);
    expect(await statusOf("playbook_runs", gated)).toBe("running");
    expect(await statusOf("playbook_runs", dated)).toBe("running");
    expect(await statusOf("playbook_runs", failedCheck)).toBe("failed");
    expect(await statusOf("playbook_runs", other)).toBe("failed");
    expect(await statusOf("playbook_runs", was)).toBe("failed");
  });

  /** The live case of finding b058af24: an external agent's run (a lane). */
  async function externalRunOn(sessionId: string): Promise<string> {
    const run = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
       values ($1, $2, $3, 'external-agent', 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
      [run, randomUUID(), sessionId]
    );
    return run;
  }

  /** The session's recorded move into `to` (the DDL here has no defaults). */
  const moveInto = async (sessionId: string, to: string) =>
    (
      await q<{ transition: { to: string; hold?: { ref?: string } } }>(
        `select transition from lifecycle_transition_outbox
          where transition->>'subjectId' = $1 and transition->>'to' = $2`,
        [sessionId, to]
      )
    ).rows;

  it("never stales an external agent's run, nor its session, while a check whose AI judge could not run holds it; a failed check goes stale, its hold carried", async () => {
    const { gateDated, gateFailed } = await trio();
    const dated = await externalRunOn(gateDated);
    const failedCheck = await externalRunOn(gateFailed);
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", dated)).toBe("running");
    expect(await statusOf("focus_sessions", gateDated)).toBe("paused");
    expect(await statusOf("playbook_runs", failedCheck)).toBe("stale");
    expect(await statusOf("focus_sessions", gateFailed)).toBe("stale");
    // paused → stale carries the hold it had: the check's, never "went quiet".
    const staled = await moveInto(gateFailed, "stale");
    expect(staled).toHaveLength(1);
    expect(staled[0]!.transition.hold).toMatchObject({ ref: "check:review" });
    expect(await moveInto(gateDated, "stale")).toHaveLength(0);
  });
});
