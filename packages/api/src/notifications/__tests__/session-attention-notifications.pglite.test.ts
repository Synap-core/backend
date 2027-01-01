/**
 * The close-with-criteria-unmet notification, driven through the REAL doors,
 * and the silence of a check failed twice (decision 472bad3b).
 *
 * Reachability, not shape. Nothing here hand-builds a notification input: the
 * close notification is produced by calling
 * `completeFocusSession` and then running the REAL reactions job on the
 * close move it recorded (the built-in rule
 * `builtin:ended-with-criteria-unmet-told`, its `notify` effect and the
 * notice builder, R5d). The rows are read back out of PGlite.
 * That is the seam the defect lived in: the event fired and NOTHING was
 * written, and every hand-built assertion downstream of the producer would have
 * passed anyway.
 *
 * Real: `recordSessionEvaluation`, `completeFocusSession`,
 * `NotificationService.create` (the one write door, with its real preference
 * lookup, dedupe gate and channel resolution), the reactions job
 * (`handleReactions`), the `notifications` + `notification_preferences`
 * tables.
 * Stubbed, and why: the socket bridge and Expo (no transport in a unit test —
 * both are captured so the CHANNEL decisions can be asserted), `logRequested` /
 * `expireSessionEphemerals` / the list-door projections (same reasons as
 * `session-evaluations.pglite.test.ts`, whose harness this mirrors).
 */

import { pgliteWaitsDdl } from "../../__tests__/pglite-ddl.js";
import { registerInertProposalRules } from "../../__tests__/inert-proposal-rules.js";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  emitted: [] as Array<Record<string, unknown>>,
  pushes: [] as Array<Record<string, unknown>>,
  sockets: [] as Array<Record<string, unknown>>,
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
      schema: {
        focusSessions: actual.focusSessions as never,
        sessionEvaluations: actual.sessionEvaluations as never,
        notifications: actual.notifications as never,
        notificationPreferences: actual.notificationPreferences as never,
      },
    }),
    eventRepository: { append: async () => undefined },
  };
});

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The session facts are OWED and delivered by the outbox (durable-events
  // E2, FULL): captured at the real door, in the shape their fan-out has.
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => {
      h.emitted.push(f);
    }),
  };
});

vi.mock("../subject-access.js", () => ({
  // Who may open what it is about: `notices-follow-their-reader`.
  noticeReach: async () => ({ opens: true, names: true }),
}));
vi.mock("../expo-push.js", () => ({
  sendExpoPush: async (input: Record<string, unknown>) => {
    h.pushes.push(input);
    return { sent: 1, revoked: 0, failed: 0 };
  },
}));

vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: (e: Record<string, unknown>) => {
    h.sockets.push(e);
  },
}));

vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../services/proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  eventOutbox,
  lifecycleTransitionOutbox,
  playbooks,
  playbookRuns,
  proposals,
  notifications,
  notificationPreferences,
  users,
  sessionRunners,
  db,
  setSessionStatus,
} from "@synap/database";
import { recordSessionEvaluation } from "../../services/focus-sessions/evaluations/record.js";
import { sessionEvaluationHandlers } from "../../routers/mcp/handlers/session-evaluation.js";
import { completeFocusSession } from "../../services/focus-sessions/complete-session.js";
import {
  CRITERIA_UNMET_NOTIFICATION_TYPE,
  criteriaUnmetGroupKey,
  registerCriteriaUnmetNotice,
} from "../session-criteria-unmet-notice.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { notifyReactionEffect } from "../../services/reactions/notify-effect.js";
import * as ruleTables from "@synap/database/schema";

const USER = "user-1";
const AGENT = "agent-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${c.name === "created_at" ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Two REQUIRED evidence criteria, so two can fail independently. */
const CRITERIA = [
  {
    key: "typecheck",
    statement: "Typecheck passes",
    check: { kind: "evidence", evidenceKey: "tsc" },
  },
  {
    key: "smoke",
    statement: "Smoke check passes",
    check: { kind: "evidence", evidenceKey: "smoke" },
  },
];

async function seed(
  opts: { criteria?: unknown[]; title?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, verification_report, created_at, updated_at, started_at)
     values ($1, $2, 'Ship the thing', $3, 'active', '[]'::jsonb, $4, '{}'::jsonb, $5::jsonb, null, now(), now(), now())`,
    [
      id,
      USER,
      opts.title ?? "Ship the thing",
      [],
      JSON.stringify(opts.criteria ?? CRITERIA),
    ]
  );
  return id;
}

type NotifRow = {
  id: string;
  type: string;
  user_id: string;
  title: string;
  body: string;
  source_type: string;
  source_id: string;
  group_key: string | null;
  category: string;
  priority: string;
};

const notifs = (type?: string) =>
  q<NotifRow>(
    type
      ? `select * from notifications where type = $1 order by created_at`
      : `select * from notifications order by created_at`,
    type ? [type] : []
  ).then((r) => r.rows);

/** Burn the automatic attempts on one criterion. Returns the last record. */
async function exhaust(sessionId: string, criterionKey: string) {
  let last;
  for (let i = 0; i < 2; i++) {
    last = await recordSessionEvaluation({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criterionKey,
      verdict: "fail",
      evaluatorKind: "evidence",
    });
  }
  return last!;
}

/** Close the session through the real door; the close move it recorded. */
async function close(
  sessionId: string,
  terminalStatus?: "closed" | "cancelled" | "failed"
): Promise<string> {
  await completeFocusSession({
    sessionId,
    userId: USER,
    ...(terminalStatus ? { terminalStatus } : {}),
  });
  const [move] = (
    await q<{ id: string }>(
      `select transition_id as id from lifecycle_transition_outbox
        where transition->>'subjectType' = 'focus_session'
          and transition->>'subjectId' = $1
          and transition->>'category' in ('done', 'lost')`,
      [sessionId]
    )
  ).rows;
  expect(move, "the close door must have recorded its close move").toBeTruthy();
  return move!.id;
}

/** Close the session, then run the reactions job on its close move. */
async function closeAndReact(
  sessionId: string,
  terminalStatus?: "closed" | "cancelled" | "failed"
): Promise<string> {
  const transitionId = await close(sessionId, terminalStatus);
  await handleReactions({ transitionId });
  return transitionId;
}

describe("session attention notifications", () => {
  beforeAll(async () => {
    for (const t of [
      focusSessions,
      eventOutbox,
      lifecycleTransitionOutbox,
      // A session's end fences its worker runs (0510, `fenceSessionRuns`).
      sessionRunners,
      playbooks,
      playbookRuns,
      proposals,
      // What the rule on whose a request is reads.
      ruleTables.workspaces,
      ruleTables.workspaceMembers,
      ruleTables.podMembers,
      notifications,
      notificationPreferences,
      users,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // A question's slot write binds its Wait (A6): `waits` and `events`
    // (also the reactions log).
    await h.client!.exec(pgliteWaitsDdl());
    // The rule's effect and its words, as apps/api registers them at boot.
    registerReactionEffect(notifyReactionEffect);
    // The proposal rules' effects are stubbed (`inert-proposal-rules.ts`).
    registerInertProposalRules();
    registerCriteriaUnmetNotice();
    // The derived DDL carries no column defaults; the real table defaults
    // `status` to 'unread' (0000 baseline) — the dedupe reads OPEN rows only.
    await h.client!.exec(
      `alter table notifications alter column status set default 'unread'`
    );
    // Quiet hours are read on the RECIPIENT's clock, so the recipient must
    // exist. Pinned to UTC so the window in the quiet-hours test is unambiguous
    // wherever this suite runs.
    await h.client!.query(
      `insert into users (id, email, timezone) values ($1, $2, 'UTC')`,
      [USER, "user-1@example.test"]
    );
    await h.client!.exec(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../database/migrations/0267_session_criteria_and_evaluations.sql"
        ),
        "utf8"
      )
    );
    await h.client!.exec(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../database/migrations/0571_session_evaluations_criterion.sql"
        ),
        "utf8"
      )
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(async () => {
    h.emitted.length = 0;
    h.pushes.length = 0;
    h.sockets.length = 0;
    await q(`delete from notifications`);
    await q(`delete from notification_preferences`);
  });

  // ── A check failed twice (decision 472bad3b) ──────────────────────────────

  it("a check failed twice tells the person nothing, evaluated or not: no row, no push", async () => {
    const id = await seed({ title: "Ship the parser" });
    const last = await exhaust(id, "typecheck");
    // Really spent, or the silence below proves nothing.
    expect(last).toMatchObject({ status: "recorded", exhausted: true });
    // Through the agent's own door: it is what used to file the card.
    const res = await sessionEvaluationHandlers.synap_evaluate_session!({
      toolName: "synap_evaluate_session",
      args: { sessionId: id },
      userId: USER,
      agentUserId: AGENT,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as never);
    const reply = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(reply).toMatchObject({ status: "evaluated" });
    expect(await notifs()).toEqual([]);
    expect(h.pushes).toHaveLength(0);
    const { rows } = await q<{ expected_outputs: unknown[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    );
    expect(rows[0]!.expected_outputs).toEqual([]);
  });

  // ── …and nobody is left to move it (finding cffc7667) ────────────────────

  /** The reaper's own move, through the one session status write. */
  async function goStale(sessionId: string) {
    const { transitions } = await setSessionStatus(db, {
      sessionId,
      from: ["active", "paused"],
      to: "stale",
      actor: { kind: "system" },
      reason: "No activity for 24 hours.",
      defaultHold: { on: "nobody", reason: "No activity for 24 hours." },
    });
    expect(transitions).toHaveLength(1);
    await handleReactions({ transitionId: transitions[0]!.transitionId });
  }

  it("a session that goes stale on a check failed twice tells its owner once, naming the check", async () => {
    const id = await seed({ title: "Ship the parser" });
    await exhaust(id, "typecheck");
    await goStale(id);
    const rows = await notifs();
    expect(rows.map((r) => r.type)).toEqual([CRITERIA_UNMET_NOTIFICATION_TYPE]);
    expect(rows[0]!.title).toBe("Stopped and flagged: Ship the parser");
    // Only the spent one: the other the agent can still check.
    expect(rows[0]!.body).toContain(
      "1 required criterion not met: “Typecheck passes”"
    );
    expect(rows[0]!.body).not.toMatch(/[{}]/);
    expect(rows[0]!.source_id).toBe(id);
    // In the app, live; never on the phone: one sweep may find many.
    expect(h.sockets).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("closing a session that still holds an old card is told in the app only; the same close without one pushes", async () => {
    // The run reaper closes a quiet Synap AI run: its first ticks after the
    // change find every run that was parked on an old card.
    const card = {
      key: "check-typecheck",
      kind: "criterion",
      label: "Check: Typecheck passes",
      criterionKey: "typecheck",
      owner: "human",
      status: "pending",
    };
    for (const [slots, pushes] of [
      [[card], 0],
      [[], 1],
      // A grade addressed to the person is no backlog.
      [[{ ...card, askedBy: AGENT }], 1],
    ] as const) {
      h.pushes.length = 0;
      await q(`delete from notifications`);
      const id = await seed();
      await exhaust(id, "typecheck");
      await q(
        `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
        [id, JSON.stringify(slots)]
      );
      await closeAndReact(id);
      const rows = await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE);
      expect(rows.map((r) => r.title)).toEqual([
        "Closed and flagged: Ship the thing",
      ]);
      expect(h.pushes).toHaveLength(pushes);
    }
  });

  it("CONTROL: a stale session whose agent can still check, or whose owner graded it, says nothing", async () => {
    const open = await seed();
    await recordSessionEvaluation({
      sessionId: open,
      userId: USER,
      agentUserId: AGENT,
      criterionKey: "typecheck",
      verdict: "fail",
      evaluatorKind: "evidence",
    });
    await goStale(open);
    const graded = await seed();
    await exhaust(graded, "typecheck");
    await recordSessionEvaluation({
      sessionId: graded,
      userId: USER,
      criterionKey: "typecheck",
      verdict: "fail",
      evaluatorKind: "human",
    });
    await goStale(graded);
    expect(await notifs()).toEqual([]);
    expect(h.pushes).toHaveLength(0);
  });

  // ── Close with required criteria unmet ────────────────────────────────────

  it("close: a session closing with a required criterion unmet notifies once, and pushes", async () => {
    // ONE required criterion, on purpose: an ungraded required criterion is
    // `unmeasured` and counts as unmet too, so a two-criterion session that
    // failed one of them is already at TWO unmet. That is correct — "not
    // measured" is not "met" — and it is why the singular is exercised here
    // with a single-criterion session rather than by grading one of two.
    const id = await seed({
      title: "Ship the parser",
      criteria: [CRITERIA[0]],
    });
    await exhaust(id, "typecheck");
    await q(`delete from notifications`);
    h.pushes.length = 0;

    await closeAndReact(id);

    const rows = await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.title).toBe("Closed and flagged: Ship the parser");
    // `unmetSummary` inflects; `statusLabel` comes from the vocabulary door.
    expect(row.body).toContain(
      "1 required criterion not met: “Typecheck passes”"
    );
    expect(row.body).not.toContain("{{");
    expect(row.source_type).toBe("session");
    expect(row.source_id).toBe(id);
    expect(row.group_key).toBe(criteriaUnmetGroupKey(id));
    expect(row.priority).toBe("normal");
    expect(h.pushes).toHaveLength(1);
  });

  it("close: TWO unmet required criteria say 'criteria', not 'criterion'", async () => {
    const id = await seed();
    await exhaust(id, "typecheck");
    await exhaust(id, "smoke");
    await q(`delete from notifications`);

    await closeAndReact(id);

    const rows = await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toContain(
      "2 required criteria not met: “Typecheck passes” and 1 more"
    );
    expect(rows[0]!.body).not.toContain("criterion not met");
  });

  it("close: a session whose required criteria all PASSED notifies nothing", async () => {
    // The anti-vacuity half: proves the reactor's derivation is load-bearing
    // and it is not simply notifying on every close.
    const id = await seed();
    for (const key of ["typecheck", "smoke"]) {
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: key,
        verdict: "pass",
        evaluatorKind: "evidence",
      });
    }
    await closeAndReact(id);
    expect(await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE)).toHaveLength(0);
  });

  it("close: a CANCELLED session is exempt — cancelling ends the obligation", async () => {
    const id = await seed();
    await exhaust(id, "typecheck");
    await q(`delete from notifications`);
    h.pushes.length = 0;

    await closeAndReact(id, "cancelled");

    expect(await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE)).toHaveLength(0);
    expect(h.pushes).toHaveLength(0);
  });

  it("close: a REDELIVERED close move writes no second row and raises no second push", async () => {
    const id = await seed();
    await exhaust(id, "typecheck");
    await q(`delete from notifications`);
    h.pushes.length = 0;

    const transitionId = await closeAndReact(id);
    expect(await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE)).toHaveLength(1);
    expect(h.pushes).toHaveLength(1);

    // pg-boss can deliver the same job twice. The one door suppresses it.
    await handleReactions({ transitionId });
    expect(await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE)).toHaveLength(1);
    expect(h.pushes).toHaveLength(1);
  });

  it("close: the notice RE-DERIVES — a grade landing between the close and the rule is honoured", async () => {
    // The rule runs after the close commits (its job). Nothing read off the
    // move decides: the session's own rows do, as they stand when it runs.
    const id = await seed();
    await exhaust(id, "typecheck");
    await q(`delete from notifications`);
    const transitionId = await close(id);
    for (const key of ["typecheck", "smoke"]) {
      // The person's own grade (an agent cannot grade as a human).
      const graded = await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        criterionKey: key,
        verdict: "pass",
        evaluatorKind: "human",
      });
      expect(graded.status).toBe("recorded");
    }
    await handleReactions({ transitionId });
    expect(await notifs(CRITERIA_UNMET_NOTIFICATION_TYPE)).toHaveLength(0);
  });
});
