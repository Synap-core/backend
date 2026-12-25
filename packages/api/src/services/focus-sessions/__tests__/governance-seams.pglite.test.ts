/**
 * Two governance seams of the session update door, through the REAL gate.
 *
 * M1 — a GRANTED filing is WRITTEN, whatever the rest of the patch decides
 * (FB1020 w2 review M1) — driven through the REAL `updateFocusSession`, the
 * REAL `checkPermissionOrPropose` and the REAL governance resolver + engine on
 * PGlite, with the REAL seeded `@reversible` (0282) and `@own-organise`
 * (0346b) rows and the REAL calling-key context. The gate is NOT mocked: the
 * earlier B3 suites mocked it, which is exactly how this defect passed.
 *
 * The scenario: an agent files its OWN FRESH session into its declared focus
 * project AND changes the session's criteria in the same call. The filing is
 * an organise write the class row applies (an applied receipt, R1); the
 * criteria change is a contract change floored to a proposal (rung 2.1). The
 * defect: the door returned at the criteria proposal, so R1 said "applied"
 * while the session stayed unfiled, with no Undo. (Since lane f0d016fb the
 * criteria change is filed alone and the filing applies with the rest.)
 *
 * M6 — an agent's `retireOutput` on a slot it handed to the PERSON (`owner:
 * "human"`) is that person's gate: it is proposed, never applied. The
 * discriminating input is the real engine: `focus_session.update` is on the
 * default auto list, so without the door's floor it executes. A question
 * the agent posed itself that is not a step only the person may take
 * applies, with a line in the room.
 *
 * M5 — an agent's `expectedOutputs` proposal stores the list AS SENT, so
 * approving it applies the add-or-update against the row as it is THEN
 * (through the REAL `focus_session/update` executor): a slot that moved on
 * meanwhile does not refuse the approval over a stale stamp, and a slot the
 * person deleted meanwhile does not come back. The review still sees the
 * list as it would land (`withAgentOutputsLanding`).
 *
 * M8 — "untouched by a person since" (`isOwnFreshWork`) sees a person's
 * real edits through the doors a person uses: the app's session edit (tRPC
 * `focusSessions.update`) and a record's un-filing (`fileEntitiesGoverned`).
 * Their events are written by the REAL `auditLog` → `EventRepository` into
 * PGlite (the repository's `sql.unsafe` is routed onto PGlite).
 *
 * FBD-3 — the BULK door (`updateEntities`, MCP `synap_update_entities`)
 * previews each item's status move with the SAME own-organise proof the
 * single status door gives the gate: an agent closing its own fresh tasks in
 * one call is not filed into the review pack.
 *
 * Stubbed, and why:
 *  - `getAgentFocusProjectId` reads the agent's declared focus from a value
 *    the test sets. PGlite runs ONE connection, and the real read runs on the
 *    module `db` INSIDE the proposal transaction (`createPendingProposalRow`),
 *    which deadlocks there (never on Postgres). Same value the real reader
 *    would return from `users.agent_metadata.focusProjectId`.
 *  - post-commit delivery only: realtime broadcast, side-effect fan-out, the
 *    AI-decision feed, the session room mint, block guidance.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eventOutboxDedupeIndexDdl } from "../../../__tests__/pglite-ddl.js";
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
    focus: null as string | null,
    // Runs inside the own-ask check, before the gate: a write landing there
    // is the race the row lock must catch.
    race: null as null | (() => Promise<void>),
    notices: {
      posted: [] as string[],
      post: async (_sessionId: unknown, content: string) => {
        state.notices.posted.push(content);
        return true;
      },
    },
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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
  // The event log appends over its own connection (no PGlite): a no-op here.
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  await h.init();
  // `auditLog` appends through a fresh `EventRepository(sql)`, which speaks
  // `sql.unsafe(text, params)` (postgres.js). Routed onto PGlite so the REAL
  // log writer lands its rows in `events`, where `isOwnFreshWork` reads them.
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository,
    sql,
  };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => h.focus,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));
vi.mock("../session-answer.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session-answer.js")>();
  return {
    ...actual,
    slotKeepsPersonsStep: async (
      p: Parameters<typeof actual.slotKeepsPersonsStep>[0]
    ) => {
      const keeps = await actual.slotKeepsPersonsStep(p);
      if (h.race) await h.race();
      return keeps;
    },
  };
});
// The room line a door posts: recorded twice over, not delivered (the session
// room is not minted here). `h.notices.posted` holds the content (an agent
// withdrawing its own ask); `notices` holds the session id too (an own
// criteria change, C6).
const notices = vi.hoisted(
  () => [] as Array<{ sessionId: string; content: string }>
);
vi.mock("../../agent-dispatch/binding-call.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postSessionNotice: vi.fn(async (sessionId: string, content: string) => {
    notices.push({ sessionId, content });
    return h.notices.post(sessionId, content);
  }),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { runWithCallingKey } from "@synap/database";
import { updateFocusSession } from "../update-session.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { withAgentOutputsLanding } from "../../../routers/proposals/session-before.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import { answerExpectedOutput } from "../answer-slot.js";
import { retireMootReactionEffect } from "../../reactions/retire-moot-effect.js";
import { BUILT_IN_REACTIONS } from "@synap/jobs/utils/reactions.js";
import { MOOT_PROPOSALS_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/proposals.js";
import { fileEntitiesGoverned } from "../../projects/file-entities.js";
import { ownWorkOrganiseForFiling } from "../../governance/own-organise.js";
import { updateEntities } from "../../entities/update-entities.js";
import { personTouchedSubjectIds } from "@synap/database";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const KEY = randomUUID();

const C1 = {
  key: "report",
  statement: "A report exists",
  check: { kind: "human" },
};

async function seedOwnFreshSession(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Shell work', 'Ship the work shell', 'active', 'agent', null,
             '[]'::jsonb, '[]'::jsonb, $3::jsonb, '{}', now(), now(), now())`,
    [id, USER, JSON.stringify({ clientKey: `key:${KEY}|conv:c1` })]
  );
  return id;
}

async function seedProject(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, null, 'Synap', 'active', now(), now())`,
    [id, USER]
  );
  return id;
}

const sessionRow = async (id: string) =>
  (
    await q<{ project_id: string | null; criteria: unknown }>(
      `select project_id, criteria from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!;

const proposalsFor = async (sessionId: string) =>
  (
    await q<{
      id: string;
      status: string;
      data: Record<string, unknown> & {
        materialized?: { rowPatches?: unknown[] };
        data?: Record<string, unknown>;
      };
    }>(
      `select id, status, data from proposals where target_id = $1 order by created_at`,
      [sessionId]
    )
  ).rows;

/** The payload a proposal row carries (the gate nests it under `data`). */
const payloadOf = (row: { data: Record<string, unknown> }) =>
  ((row.data.data as Record<string, unknown> | undefined) ??
    row.data) as Record<string, unknown>;

/** A person's rule: this agent's session updates wait on them (rung 2.8). */
const agentUpdatesPropose = () =>
  q(
    `insert into governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ('agent', $1, 'pod', 'action', 'focus_session.update', 'propose', $2)`,
    [AGENT, `user:${USER}`]
  );

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one these doors read.
      }
    }
  }
  await h.client!.exec(eventOutboxDedupeIndexDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_metadata) values ($1, 'Claude Code', 'a@x', 'agent', $2::jsonb)`,
    [AGENT, JSON.stringify({ agentType: "claude-code" })]
  );
  registerFocusSessionExecutors();
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from projects; delete from proposals; delete from governance_rules; delete from events; delete from entities; delete from relations; delete from profiles; delete from property_defs; delete from profile_properties;"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
  await h.client!.exec(migration("0346b_governance_own_organise_default.sql"));
  h.focus = null;
  h.notices.posted.length = 0;
  h.race = null;
});

describe("criteria: an evidence check with no evidenceKey", () => {
  it("is stored posted under the criterion's own key", async () => {
    const sessionId = await seedOwnFreshSession();
    await runWithCallingKey(KEY, () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        criteria: [
          {
            key: "tests",
            statement: "Tests pass",
            check: { kind: "evidence" },
          },
        ] as never,
      })
    );
    const stored = (await sessionRow(sessionId)).criteria as unknown[];
    const pending = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    const written = stored.length
      ? stored
      : (payloadOf(pending[0]!).criteria as unknown[]);
    expect(written).toEqual([
      {
        key: "tests",
        statement: "Tests pass",
        check: { kind: "evidence", evidenceKey: "tests" },
      },
    ]);
  });
});

describe("M1: a granted filing is written whatever the rest of the patch decides", () => {
  it("filing + a criteria change: the filing lands on its applied receipt with Undo; only the criteria wait", async () => {
    const projectId = await seedProject();
    h.focus = projectId;
    const sessionId = await seedOwnFreshSession();

    const res = await runWithCallingKey(KEY, () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        projectId,
        criteria: [C1] as never,
      })
    );

    // The rest (the filing) applies; the criteria change (a contract change,
    // rung 2.1) is filed on its own (`updateSplittingCriteria`)…
    expect(res.status).toBe("updated");
    expect(
      (res as { criteriaChange?: { status: string } }).criteriaChange?.status
    ).toBe("proposed");
    // …and the reply says the filing was granted, on its receipt.
    const filing = (res as { filing?: { status: string; receiptId?: string } })
      .filing;
    expect(filing?.status).toBe("granted");
    expect(filing?.receiptId).toBeTruthy();

    // The filing the receipt claims IS written; the criteria are not.
    const row = await sessionRow(sessionId);
    expect(row.project_id).toBe(projectId);
    expect(row.criteria).toEqual([]);

    const rows = await proposalsFor(sessionId);
    const receipt = rows.find((r) => r.id === filing!.receiptId)!;
    expect(receipt.status).toBe("auto_approved");
    // Its Undo restores the project only.
    expect(receipt.data.materialized?.rowPatches).toEqual([
      {
        kind: "focus_session",
        id: sessionId,
        before: { projectId: null },
        after: { projectId },
      },
    ]);

    // The criteria proposal carries the criteria and NOT the filing: approving
    // or rejecting it can neither re-file nor un-file the session.
    const pending = rows.filter((r) => r.status === "pending");
    expect(pending).toHaveLength(1);
    const payload = payloadOf(pending[0]!);
    expect(payload.criteria).toEqual([C1]);
    expect(payload.projectId).toBeUndefined();
  });

  it("CONTROL: a session bound to another key — the filing is NOT granted and nothing is written", async () => {
    const projectId = await seedProject();
    h.focus = projectId;
    const sessionId = await seedOwnFreshSession();

    const res = await runWithCallingKey(randomUUID(), () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        projectId,
        criteria: [C1] as never,
      })
    );

    // Split (`updateSplittingCriteria`): the rest is the filing ALONE, so it
    // answers as a lone filing does (its proposal IS the answer); the
    // criteria change is its own proposal beside it, named in `criteriaChange`.
    const proposed = res as {
      status: string;
      proposalId?: string;
      criteriaChange?: { status: string; proposalId?: string };
    };
    expect(proposed.status).toBe("proposed");
    expect(proposed.criteriaChange?.status).toBe("proposed");
    expect((await sessionRow(sessionId)).project_id).toBeNull();
    expect((await sessionRow(sessionId)).criteria).toEqual([]);
    const rows = await proposalsFor(sessionId);
    expect(rows.some((r) => r.status === "auto_approved")).toBe(false);
    const pending = rows.filter((r) => r.status === "pending");
    expect(pending).toHaveLength(2);
    // The filing's proposal carries the filing and NOT the criteria…
    const filingRow = pending.find((r) => r.id === proposed.proposalId)!;
    expect(payloadOf(filingRow).projectId).toBe(projectId);
    expect(payloadOf(filingRow).criteria).toBeUndefined();
    // …and the criteria's carries the criteria and NOT the filing.
    const criteriaRow = pending.find(
      (r) => r.id === proposed.criteriaChange!.proposalId
    )!;
    expect(payloadOf(criteriaRow).criteria).toEqual([C1]);
    expect(payloadOf(criteriaRow).projectId).toBeUndefined();
  });
});

describe("M6: an agent may only PROPOSE withdrawing a slot handed to the person", () => {
  const HUMAN_GATE = {
    key: "founder-approves",
    kind: "decision",
    label: "Founder approves both specs",
    status: "pending",
    owner: "human",
    blockedReason: "Only the founder can approve the specs",
  };
  const AGENT_SLOT = {
    key: "draft",
    kind: "document",
    label: "Draft",
    status: "pending",
  };

  async function seedWithSlots(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Specs', 'Ship both specs', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
      [id, USER, JSON.stringify([HUMAN_GATE, AGENT_SLOT])]
    );
    return id;
  }
  const slot = async (sessionId: string, key: string) =>
    (
      await q<{ expected_outputs: Array<Record<string, unknown>> }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.expected_outputs.find((o) => o.key === key)!;

  it("withdrawing the person's gate is proposed, and the gate stays owed", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "founder-approves",
    });
    expect(res.status).toBe("proposed");
    expect(
      (await slot(sessionId, "founder-approves")).retiredAt
    ).toBeUndefined();
    const pending = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    expect(pending).toHaveLength(1);
    expect(payloadOf(pending[0]!).retireOutput).toBe("founder-approves");
  });

  it("CONTROL: withdrawing its OWN slot applies directly", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "draft",
    });
    expect(res.status).toBe("updated");
    expect((await slot(sessionId, "draft")).retiredReason).toBe("withdrawn");
    expect(
      (await slot(sessionId, "founder-approves")).retiredAt
    ).toBeUndefined();
  });

  // WHO ASKED decides. Each row rules out one wrong rule: "any person-owned
  // slot proposes" (the own question), "askedBy alone" (the pod's cause, a
  // commitment, another agent, a grade, a relayed answer, the relay door's
  // facts), "the stamp as last written" (the two-patch rewording). Each
  // fixture differs from the own question by ONE field or fact.
  const QUESTION = {
    key: "pick-name",
    kind: "decision",
    label: "Pick the release name",
    status: "pending",
    owner: "human",
    owedSince: "2026-12-01T10:00:00.000Z",
    ask: { mode: "confirm", prompt: "Call it Aurora?" },
  };
  async function seedQuestion(
    extra: Record<string, unknown>,
    channelId: string | null = null
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
       values ($1, $2, 'Release', 'Name the release', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', $4, now(), now(), now())`,
      [
        id,
        USER,
        JSON.stringify([{ ...QUESTION, ...extra }, AGENT_SLOT]),
        channelId,
      ]
    );
    return id;
  }
  const pendingProposal = (p: {
    sessionId?: string | null;
    targetId: string;
    proposalType: string;
    governanceReason?: string;
  }) =>
    q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, session_id, governance_reason, data, created_at, updated_at)
       values ($1, 'entity', $2, $3, 'pending', $4, $5, '{}'::jsonb, now(), now())`,
      [
        randomUUID(),
        p.targetId,
        p.proposalType,
        p.sessionId ?? null,
        p.governanceReason ?? null,
      ]
    );
  const reasonsOf = async (sessionId: string) =>
    (
      await q<{ governance_reason: string | null }>(
        `select governance_reason from proposals where target_id = $1 and status = 'pending'`,
        [sessionId]
      )
    ).rows.map((r) => r.governance_reason);
  const retire = (sessionId: string) =>
    updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "pick-name",
    });

  it("its OWN question applies directly, and the room says so", async () => {
    const sessionId = await seedQuestion({ askedBy: AGENT });
    const res = await retire(sessionId);
    expect(res.status).toBe("updated");
    expect(
      (res as { retireOutput?: { result: string } }).retireOutput?.result
    ).toBe("retired");
    expect((await slot(sessionId, "pick-name")).retiredReason).toBe(
      "withdrawn"
    );
    expect(await reasonsOf(sessionId)).toEqual([]);
    expect(h.notices.posted).toEqual([
      'The agent withdrew its own question "Pick the release name": it no longer needs your answer, so it left your list. Nothing else changed.',
    ]);
  });

  // THE WITHDRAWAL REASON (finding dd9a711d): agent-written, untrusted, bounded.
  it("a reason on a PROPOSED withdrawal reaches the proposal data, and changes nothing else", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "founder-approves",
      retireReason: "  Superseded by the new brief\n\nSee room  ",
    });
    expect(res.status).toBe("proposed");
    // Still the floor, still proposed, the gate still owed.
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
    expect(
      (await slot(sessionId, "founder-approves")).retiredAt
    ).toBeUndefined();
    const pending = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    expect(pending).toHaveLength(1);
    expect(payloadOf(pending[0]!).retireOutput).toBe("founder-approves");
    expect(payloadOf(pending[0]!).retireReason).toBe(
      "Superseded by the new brief See room"
    );
  });

  it("an over-long reason is clipped to 500 characters, never refused", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "founder-approves",
      retireReason: "x".repeat(900),
    });
    expect(res.status).toBe("proposed");
    const pending = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    expect(payloadOf(pending[0]!).retireReason).toBe("x".repeat(500));
  });

  it("a reason without a withdrawal is carried nowhere", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      progress: 10,
      retireReason: "orphan",
    });
    expect(res.status).toBe("updated");
    expect(
      (await proposalsFor(sessionId)).some(
        (r) => payloadOf(r).retireReason !== undefined
      )
    ).toBe(false);
  });

  it("its OWN question with a reason still applies at once, and the room quotes it", async () => {
    const sessionId = await seedQuestion({ askedBy: AGENT });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "pick-name",
      retireReason: "The founder already named it in chat",
    });
    expect(res.status).toBe("updated");
    expect((await slot(sessionId, "pick-name")).retiredReason).toBe(
      "withdrawn"
    );
    expect(await reasonsOf(sessionId)).toEqual([]);
    expect(h.notices.posted).toEqual([
      'The agent withdrew its own question "Pick the release name": it no longer needs your answer, so it left your list. The agent says: \u201cThe founder already named it in chat\u201d Nothing else changed.',
    ]);
  });

  it("a reason never turns a proposal into an applied withdrawal", async () => {
    const sessionId = await seedQuestion({ askedBy: randomUUID() });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "pick-name",
      retireReason: "Please just apply this",
    });
    expect(res.status).toBe("proposed");
    expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
    expect(h.notices.posted).toEqual([]);
  });

  it("its OWN question withdrawn closes its room question and its pointer, and is recorded (live 17 Dec 2026)", async () => {
    const channelId = randomUUID();
    const roomQuestion = async (
      slotLabel: string,
      o: { by?: string; answer?: Record<string, unknown> } = {}
    ) => {
      const id = randomUUID();
      await q(
        `insert into messages (id, channel_id, content, author_type, metadata, routed_teammate_id, timestamp)
         values ($1, $2, 'Call it Aurora?', 'ai_agent', $3::jsonb, $4, now())`,
        [
          id,
          channelId,
          JSON.stringify({
            roomPost: {
              kind: "question",
              slotLabel,
              ...(o.answer ? { answer: o.answer } : {}),
            },
          }),
          o.by ?? AGENT,
        ]
      );
      return id;
    };
    // Filed on the slot in other case (the post door keeps what was passed).
    const onSlot = await roomQuestion("pick the release NAME");
    // CONTROL: a question on another slot stays open.
    const other = await roomQuestion("Something else");
    // CONTROL: the same slot, but the person already ANSWERED it: the answer
    // got there first and stands (never re-stamped withdrawn).
    const answered = await roomQuestion("Pick the release name", {
      answer: { text: "Aurora", answeredAt: "2026-12-17T10:00:00.000Z" },
    });
    // CONTROL: the same slot, asked by ANOTHER agent: not this agent's to
    // withdraw.
    const othersOnSlot = await roomQuestion("Pick the release name", {
      by: randomUUID(),
    });
    const sessionId = await seedQuestion({ askedBy: AGENT }, channelId);
    await q(
      `insert into notifications (id, user_id, type, category, priority, title, body, source_type, source_id, actions, status, created_at)
       values ($1, $2, 'session.needs_you', 'inbox', 'high', 'Needs you', '', 'session', $3, '[]'::jsonb, 'unread', now())`,
      [randomUUID(), USER, sessionId]
    );
    const disposition = async (id: string) =>
      (
        await q<{ closed: { reason?: string; by?: string } | null }>(
          `select metadata -> 'roomPost' -> 'closed' as closed from messages where id = $1`,
          [id]
        )
      ).rows[0]!.closed;
    const pointer = async () =>
      (
        await q<{ status: string }>(
          `select status from notifications where source_id = $1 and type = 'session.needs_you'`,
          [sessionId]
        )
      ).rows[0]!.status;

    const res = await retire(sessionId);
    expect(
      (res as { retireOutput?: { result: string } }).retireOutput?.result
    ).toBe("retired");
    // The room question on that slot is closed WITHDRAWN, by the agent.
    expect(await disposition(onSlot)).toMatchObject({
      reason: "withdrawn",
      by: AGENT,
    });
    // The other question still waits, so the session still waits on the
    // person: its pointer stays.
    expect(await disposition(other)).toBeNull();
    expect(await disposition(answered)).toBeNull();
    expect(await disposition(othersOnSlot)).toBeNull();
    expect(await pointer()).toBe("unread");
    // The withdrawal is OWED to the session's history, naming the question.
    // Read from the outbox: this suite's event log is a no-op (the
    // `eventRepository` mock), so the delivered `events` row never lands.
    const facts = (
      await q<{ data: Record<string, unknown> }>(
        `select payload -> 'data' as data from event_outbox where type = 'focus_session.question_withdrawn.completed' and subject_key = $1`,
        [`focus_session:${sessionId}`]
      )
    ).rows;
    expect(facts.map((f) => f.data)).toEqual([
      expect.objectContaining({
        expectedLabel: QUESTION.label,
        questionId: onSlot,
        // Every question it closed, and only those (the answered one and
        // the other agent's stay out).
        questionIds: [onSlot],
        withdrawnBy: AGENT,
        handedBack: false,
      }),
    ]);

    // Once nothing waits on the person, the pointer leaves the bell.
    const second = await seedQuestion({ askedBy: AGENT }, randomUUID());
    await q(
      `insert into notifications (id, user_id, type, category, priority, title, body, source_type, source_id, actions, status, created_at)
       values ($1, $2, 'session.needs_you', 'inbox', 'high', 'Needs you', '', 'session', $3, '[]'::jsonb, 'unread', now())`,
      [randomUUID(), USER, second]
    );
    await retire(second);
    expect(
      (
        await q<{ status: string }>(
          `select status from notifications where source_id = $1 and type = 'session.needs_you'`,
          [second]
        )
      ).rows[0]!.status
    ).toBe("actioned");
  });

  it("the pod-posed gate (no asker) proposes, named for what it is", async () => {
    const sessionId = await seedWithSlots();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput: "founder-approves",
    });
    expect(res.status).toBe("proposed");
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
    expect(h.notices.posted).toEqual([]);
  });

  for (const [name, extra] of [
    ["another agent's question", { askedBy: randomUUID() }],
    [
      "a question the pod raised (askCause), even stamped with this agent",
      { askedBy: AGENT, askCause: { kind: "decision" } },
    ],
    [
      "its own COMMITMENT",
      {
        askedBy: AGENT,
        ask: { ...QUESTION.ask, stakes: "commitment" },
      },
    ],
    [
      "a grade of its work (a criterion slot), even stamped with this agent",
      { askedBy: AGENT, kind: "criterion", criterionKey: "named" },
    ],
    [
      "its own question whose answer waits for the person's tap",
      {
        askedBy: AGENT,
        pendingRelay: {
          text: "yes",
          relayedBy: AGENT,
          relayedAt: "2026-12-01T11:00:00.000Z",
        },
      },
    ],
  ] as const) {
    it(`${name} still proposes, and stays owed`, async () => {
      const sessionId = await seedQuestion(extra);
      const res = await retire(sessionId);
      expect(res.status).toBe("proposed");
      expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
      expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
      expect(h.notices.posted).toEqual([]);
    });
  }

  // The relay door's rule, shared (`slotKeepsPersonsStep`): its own routine
  // question still proposes when the pod's facts make it the person's step.
  it("its own question that is an approval card (confirmationId) still proposes", async () => {
    const channelId = randomUUID();
    await q(
      `insert into messages (id, channel_id, content, author_type, metadata, timestamp)
       values ($1, $2, 'Call it Aurora?', 'ai_agent', $3::jsonb, now())`,
      [
        randomUUID(),
        channelId,
        JSON.stringify({
          roomPost: {
            kind: "question",
            slotLabel: QUESTION.label,
            confirmationId: "conf-1",
          },
        }),
      ]
    );
    const sessionId = await seedQuestion({ askedBy: AGENT }, channelId);
    const res = await retire(sessionId);
    expect(res.status).toBe("proposed");
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
  });

  it("its own question while the session waits at its plan gate still proposes", async () => {
    const sessionId = await seedQuestion({ askedBy: AGENT });
    await pendingProposal({
      sessionId,
      targetId: sessionId,
      proposalType: "dev.plan_approval",
    });
    const res = await retire(sessionId);
    expect(res.status).toBe("proposed");
    expect(await reasonsOf(sessionId)).toContain("WITHDRAWS_PERSONS_ASK");
  });

  it("its own question about a thing with a pending human-only move still proposes", async () => {
    const DEAL = randomUUID();
    await pendingProposal({
      targetId: DEAL,
      proposalType: "entity.update",
      governanceReason: "HUMAN_ONLY_STATUS",
    });
    const sessionId = await seedQuestion({
      askedBy: AGENT,
      ask: { ...QUESTION.ask, lookedAt: [{ kind: "entity", id: DEAL }] },
    });
    const res = await retire(sessionId);
    expect(res.status).toBe("proposed");
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
  });

  // TWO PATCHES: reword the question first (an agent may re-pose an owed
  // slot), then withdraw it. The rewording must not make it the agent's own.
  for (const [name, extra] of [
    ["a question the pod raised", { askCause: { kind: "gate" } }],
    ["another agent's question", { askedBy: randomUUID() }],
    [
      "its own commitment",
      { askedBy: AGENT, ask: { ...QUESTION.ask, stakes: "commitment" } },
    ],
  ] as const) {
    it(`${name}, reworded then withdrawn, still proposes`, async () => {
      const sessionId = await seedQuestion(extra);
      const reworded = await updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        expectedOutputs: [
          {
            key: QUESTION.key,
            kind: QUESTION.kind,
            label: QUESTION.label,
            owner: "human",
            ask: { mode: "confirm", prompt: "Call it Borealis?" },
          },
        ] as never,
      });
      expect(reworded.status).toBe("updated");
      expect(
        ((await slot(sessionId, "pick-name")).ask as { prompt: string }).prompt
      ).toBe("Call it Borealis?");
      const res = await retire(sessionId);
      expect(res.status).toBe("proposed");
      expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
      expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
    });
  }

  // RENAMED: the merge finds the stored slot by its KEY, so the stamp must
  // too, or a new label reads as a new question posed by this agent.
  for (const [name, extra, ask] of [
    [
      "a question the pod raised",
      { askCause: { kind: "gate" } },
      { mode: "confirm", prompt: "Call it Borealis?" },
    ],
    [
      "another agent's question",
      { askedBy: randomUUID() },
      { mode: "confirm", prompt: "Call it Borealis?" },
    ],
    [
      "its own commitment (stakes omitted)",
      { askedBy: AGENT, ask: { ...QUESTION.ask, stakes: "commitment" } },
      { mode: "confirm", prompt: "Call it Borealis?" },
    ],
  ] as const) {
    it(`${name}, renamed then withdrawn by key, still proposes`, async () => {
      const sessionId = await seedQuestion(extra);
      const renamed = await updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        expectedOutputs: [
          {
            key: QUESTION.key,
            kind: QUESTION.kind,
            label: "Pick the release codename",
            owner: "human",
            ask,
          },
        ] as never,
      });
      expect(renamed.status).toBe("updated");
      expect((await slot(sessionId, "pick-name")).label).toBe(
        "Pick the release codename"
      );
      const res = await retire(sessionId);
      expect(res.status).toBe("proposed");
      expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
      expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
    });
  }

  // ONE CALL: rename a slot and withdraw it by its new label. Decided on the
  // list as the call leaves it, not the stored one.
  it("a pod-raised question renamed and withdrawn in ONE call still proposes", async () => {
    const sessionId = await seedQuestion({ askCause: { kind: "gate" } });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          key: QUESTION.key,
          kind: QUESTION.kind,
          label: "Zzz",
          owner: "human",
          ask: { mode: "confirm", prompt: "Call it Borealis?" },
        },
      ] as never,
      retireOutput: "Zzz",
    });
    expect(res.status).toBe("proposed");
    expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
  });

  it("a pod-raised question renamed to its own question's label, withdrawn in ONE call, still proposes", async () => {
    const id = randomUUID();
    const MINE = {
      key: "mine",
      kind: "decision",
      label: "Mine",
      status: "pending",
      owner: "human",
      owedSince: "2026-12-01T10:00:00.000Z",
      ask: { mode: "confirm", prompt: "Ship Friday?" },
      askedBy: AGENT,
    };
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Release', 'Name the release', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
      [
        id,
        USER,
        JSON.stringify([{ ...QUESTION, askCause: { kind: "gate" } }, MINE]),
      ]
    );
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          key: QUESTION.key,
          kind: QUESTION.kind,
          label: "Mine",
          owner: "human",
          ask: { mode: "confirm", prompt: "Call it Borealis?" },
        },
      ] as never,
      retireOutput: "Mine",
    });
    expect(res.status).toBe("proposed");
    expect((await slot(id, "pick-name")).retiredAt).toBeUndefined();
    expect((await slot(id, "mine")).retiredAt).toBeUndefined();
  });

  // THE OTHER DOOR: the Hub REST PATCH runs the same ask stamp, so lowering
  // its own commitment there does not make it withdrawable over MCP.
  it("its own commitment lowered through the Hub PATCH, then withdrawn, still proposes", async () => {
    const sessionId = await seedQuestion({
      askedBy: AGENT,
      ask: { ...QUESTION.ask, stakes: "commitment" },
    });
    const { OpenAPIHono } = await import("@hono/zod-openapi");
    const { registerFocusSessionsRoutes } =
      await import("../../../routers/hub-protocol/rest/focus-sessions.js");
    const app = new OpenAPIHono();
    app.use("/*", async (c, next) => {
      c.set("userId" as never, USER as never);
      c.set("agentUserId" as never, AGENT as never);
      c.set(
        "scopes" as never,
        ["hub-protocol.read", "hub-protocol.write"] as never
      );
      await next();
    });
    registerFocusSessionsRoutes(app as never);
    const patched = await app.request(`/focus-sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedOutputs: [
          {
            key: QUESTION.key,
            kind: QUESTION.kind,
            label: QUESTION.label,
            owner: "human",
            ask: { mode: "confirm", prompt: "Call it Borealis?" },
          },
        ],
      }),
    });
    expect(patched.status).toBe(200);
    const after = (await slot(sessionId, "pick-name")).ask as {
      prompt: string;
      stakes?: string;
    };
    expect(after.prompt).toBe("Call it Borealis?");
    expect(after.stakes).toBe("commitment");
    const res = await retire(sessionId);
    expect(res.status).toBe("proposed");
    expect(await reasonsOf(sessionId)).toEqual(["WITHDRAWS_PERSONS_ASK"]);
  });

  // THE RACE: the person's answer is relayed after the own-ask check and
  // before the row lock. The lock re-checks the slot: nothing is withdrawn.
  it("an answer relayed between the check and the write withdraws nothing", async () => {
    const sessionId = await seedQuestion({ askedBy: AGENT });
    h.race = async () => {
      h.race = null;
      await q(
        `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,pendingRelay}', $2::jsonb) where id = $1`,
        [
          sessionId,
          JSON.stringify({
            text: "yes",
            relayedBy: AGENT,
            relayedAt: "2026-12-04T10:00:00.000Z",
          }),
        ]
      );
    };
    const res = await retire(sessionId);
    expect(
      (res as { retireOutput?: { result: string } }).retireOutput?.result
    ).toBe("refused");
    expect((await slot(sessionId, "pick-name")).retiredAt).toBeUndefined();
    expect(h.notices.posted).toEqual([]);
  });

  it("CONTROL: its own routine question, reworded then withdrawn, applies", async () => {
    const sessionId = await seedQuestion({ askedBy: AGENT });
    const reworded = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          key: QUESTION.key,
          kind: QUESTION.kind,
          label: QUESTION.label,
          owner: "human",
          ask: { mode: "confirm", prompt: "Call it Borealis?" },
        },
      ] as never,
    });
    expect(reworded.status).toBe("updated");
    const res = await retire(sessionId);
    expect(res.status).toBe("updated");
    expect((await slot(sessionId, "pick-name")).retiredReason).toBe(
      "withdrawn"
    );
  });

  // Green with and without the own-ask change: the refusal comes from the
  // older stamp floor at filing (`fileableExpectedOutputs`). It guards that
  // floor; the two-patch tests above guard this one.
  it("an askedBy the agent sends for itself is never trusted: refused, nothing withdrawn", async () => {
    const sessionId = await seedQuestion({});
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [{ ...QUESTION, askedBy: AGENT }] as never,
      retireOutput: "pick-name",
    });
    expect(res).toMatchObject({
      status: "denied",
      reason: expect.stringMatching(/"Pick the release name"\.askedBy/),
    });
    const stored = await slot(sessionId, "pick-name");
    expect(stored.retiredAt).toBeUndefined();
    expect(stored.askedBy).toBeUndefined();
    expect(await proposalsFor(sessionId)).toEqual([]);
    expect(h.notices.posted).toEqual([]);
  });
});

describe("M5: an agent's outputs proposal is applied against the row as it is at approval", () => {
  const A = { key: "a", kind: "document", label: "Alpha", status: "pending" };
  const C = { key: "c", kind: "document", label: "Gamma", status: "pending" };
  const B = { key: "b", kind: "document", label: "Beta" };
  const CHANGED = [
    {
      key: "report",
      statement: "A signed report exists",
      check: { kind: "human" },
    },
  ];

  async function seedWithSlots(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Specs', 'Ship both specs', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
      [id, USER, JSON.stringify([A, C])]
    );
    return id;
  }
  const outputsOf = async (sessionId: string) =>
    (
      await q<{ expected_outputs: Array<Record<string, unknown>> }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.expected_outputs;
  const setOutputs = (sessionId: string, outputs: unknown[]) =>
    q(`update focus_sessions set expected_outputs = $2::jsonb where id = $1`, [
      sessionId,
      JSON.stringify(outputs),
    ]);

  /**
   * The agent adds B while a person's rule makes its session updates wait
   * (rung 2.8). A criteria change no longer carries the rest into its
   * proposal: it is filed alone (`updateSplittingCriteria`).
   */
  async function fileAgentProposal(sessionId: string) {
    await agentUpdatesPropose();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [B] as never,
    });
    expect(res.status).toBe("proposed");
    const pending = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    expect(pending).toHaveLength(1);
    return pending[0]!;
  }

  async function approveRow(
    row: { id: string; data: unknown },
    sessionId: string
  ) {
    const executor = proposalExecRegistry.resolveExact("focus_session/update")!;
    return executor.execute({
      proposal: {
        id: row.id,
        targetId: sessionId,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        agentUserId: AGENT,
        data: row.data,
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId: row.id },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        emitSideEffects: () => undefined,
        notify: async () => undefined,
      },
    } as never);
  }

  it("the proposal stores the agent's list as sent; the review sees it as it would land", async () => {
    const sessionId = await seedWithSlots();
    const row = await fileAgentProposal(sessionId);
    const payload = payloadOf(row);
    expect(
      (payload.expectedOutputs as Array<{ key?: string }>).map((o) => o.key)
    ).toEqual(["b"]);
    const shown = withAgentOutputsLanding(
      payload,
      { criteria: [], expectedOutputs: await outputsOf(sessionId) },
      true
    )!;
    expect(
      (shown.expectedOutputs as Array<{ key?: string }>).map((o) => o.key)
    ).toEqual(["a", "c", "b"]);
    // A person's list replaces: shown as sent.
    expect(
      withAgentOutputsLanding(
        payload,
        { criteria: [], expectedOutputs: await outputsOf(sessionId) },
        false
      )
    ).toBe(payload);
  });

  it("a slot that moved on before approval does not refuse it, and keeps its state", async () => {
    const sessionId = await seedWithSlots();
    const row = await fileAgentProposal(sessionId);
    await setOutputs(sessionId, [{ ...A, status: "done" }, C]);

    await approveRow(row, sessionId);

    const after = await outputsOf(sessionId);
    expect(after.map((o) => o.key)).toEqual(["a", "c", "b"]);
    expect(after.find((o) => o.key === "a")!.status).toBe("done");
  });

  it("a slot the person deleted before approval does not come back", async () => {
    const sessionId = await seedWithSlots();
    const row = await fileAgentProposal(sessionId);
    await setOutputs(sessionId, [A]);

    await approveRow(row, sessionId);

    expect((await outputsOf(sessionId)).map((o) => o.key)).toEqual(["a", "b"]);
  });

  // M5b (finding 68a89ded, proposal a6a39fcd): the list AS SENT may itself
  // echo a slot's stamps — an `outcomes` update copies the whole stored list.
  // Equal at filing, they were frozen into the proposal and refused the
  // approval once the slot moved on. The door files the list without them.
  const OWED = {
    key: "approve",
    kind: "decision",
    label: "Approve onEnd",
    status: "pending",
    owner: "human",
    blockedReason: "permission",
    why: "Approve it on the proposal page",
    owedSince: "2026-11-06T15:01:52.792Z",
    askedBy: AGENT,
  };
  async function seedOwed(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Specs', 'Ship both specs', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
      [id, USER, JSON.stringify([A, OWED])]
    );
    return id;
  }

  it("M5b: an echo of a slot's stamps is filed without them, and applies after the slot moved on", async () => {
    const sessionId = await seedOwed();
    await agentUpdatesPropose();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: JSON.parse(JSON.stringify([OWED, B])),
    });
    expect(res.status).toBe("proposed");
    const [row] = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "pending"
    );
    const filed = (payloadOf(row!).expectedOutputs as Array<
      Record<string, unknown>
    >)!.find((o) => o.key === "approve")!;
    expect(filed).not.toHaveProperty("owedSince");
    expect(filed).not.toHaveProperty("askedBy");
    expect(filed).toMatchObject({ owner: "human", why: OWED.why });

    // The person settles the slot before approving: its ask stamps go.
    const { owedSince: _o, askedBy: _a, ...settled } = OWED;
    await setOutputs(sessionId, [
      A,
      {
        ...settled,
        status: "done",
        attestedBy: USER,
        attestedAt: "2026-11-06T17:52:57.434Z",
      },
    ]);

    await approveRow(row!, sessionId);

    const after = await outputsOf(sessionId);
    expect(after.map((o) => o.key)).toEqual(["a", "approve", "b"]);
    expect(after.find((o) => o.key === "approve")).toMatchObject({
      status: "done",
      attestedBy: USER,
    });
  });

  // Sent WITH a criteria change: the split's rest goes first and is refused,
  // so the criteria change is not filed either (`updateSplittingCriteria`).
  it("M5b: a list that CHANGES a stamp is refused to the agent at filing, and no proposal is filed", async () => {
    const sessionId = await seedOwed();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        { ...OWED, owedSince: "2026-11-07T09:00:00.000Z", askedBy: USER },
      ] as never,
      criteria: CHANGED as never,
    });
    expect(res).toMatchObject({
      status: "denied",
      reason: expect.stringMatching(
        /"Approve onEnd"\.owedSince, "Approve onEnd"\.askedBy — these are server-stamped receipts/
      ),
    });
    expect((res as { reason: string }).reason).toMatch(
      /The criteria change sent with it was not filed either\.$/
    );
    expect(await proposalsFor(sessionId)).toEqual([]);
  });
});

/**
 * A criteria change is filed ALONE (lane f0d016fb; proposals b1e2fedb,
 * f4bfd4a3, c70eea70, a329e465). An agent working a PLAYBOOK-born session it
 * did NOT start (no `startedByAgentId` stamp: a person started it and handed
 * it over, or it predates the stamp; `origin: "playbook"`, so never the
 * agent's own for criteria: `isOwnSessionCriteriaChange`; the agent's OWN
 * playbook run is the C6 describe below)
 * sends one patch: the criteria re-sent whole or with some dropped, plus the
 * progress it made (a PR record, progress). The whole patch used to become one
 * pending CRITERIA_CHANGE proposal, holding the progress hostage (session
 * 2c2942ab closed with its records inside it). Through the REAL door and gate.
 * The refused-rest case rides M5b above (a forged stamp sent with criteria).
 */
describe("a criteria change is filed alone; the rest of the patch applies", () => {
  // As `collectPlaybookCriteria` copies a playbook's list onto the session:
  // through the tolerant reader, never the write schema, so an evidence check
  // carries no `evidenceKey`.
  const TYPECHECK = {
    key: "typecheck",
    statement: "Typecheck passes",
    check: { kind: "evidence" },
    stageKey: "build",
  };
  const DEPLOYED = {
    key: "deployed",
    statement: "The change is deployed",
    check: { kind: "human" },
    stageKey: "deploy",
  };
  const DOGFOODED = {
    key: "dogfooded",
    statement: "The change was walked in the app",
    check: { kind: "human" },
    stageKey: "dogfood",
  };
  const STORED = [TYPECHECK, DEPLOYED, DOGFOODED];
  const PR = {
    key: "pr-backend-1369",
    kind: "pull_request",
    label: "backend#1369",
    ref: { url: "https://github.com/Synap-core/backend/pull/1369" },
  };

  async function seedPlaybookSession(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, progress, started_at, created_at, updated_at)
       values ($1, $2, 'Ship a change', 'Ship the fix', 'active', 'playbook', null,
               '[]'::jsonb, $3::jsonb, '{}'::jsonb, $4::text[], 10, now(), now(), now())`,
      [id, USER, JSON.stringify(STORED), `{${AGENT}}`]
    );
    return id;
  }
  const rowOf = async (id: string) =>
    (
      await q<{
        criteria: unknown;
        progress: number | null;
        expected_outputs: Array<Record<string, unknown>>;
      }>(
        `select criteria, progress, expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!;
  const pendingFor = async (id: string) =>
    (await proposalsFor(id)).filter((r) => r.status === "pending");
  type Split = {
    status: string;
    criteriaChange?: { status: string; proposalId?: string; message: string };
  };

  it("a mixed patch: the progress applies now, and ONLY the criteria change is filed", async () => {
    const sessionId = await seedPlaybookSession();
    const changed = [
      { ...TYPECHECK, statement: "Typecheck passes in the api package" },
      DEPLOYED,
      DOGFOODED,
    ];
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: changed as never,
      progress: 60,
      expectedOutputs: [PR] as never,
    })) as Split;

    expect(res.status).toBe("updated");
    const row = await rowOf(sessionId);
    expect(row.progress).toBe(60);
    expect(row.expected_outputs.map((o) => o.key)).toContain(PR.key);
    // The criteria are the person's to change: not written.
    expect(row.criteria).toEqual(STORED);

    const pending = await pendingFor(sessionId);
    expect(pending).toHaveLength(1);
    const payload = payloadOf(pending[0]!);
    expect(
      (payload.criteria as Array<{ key: string; statement: string }>).find(
        (c) => c.key === "typecheck"
      )?.statement
    ).toBe("Typecheck passes in the api package");
    // The proposal carries the criteria and nothing that already applied.
    expect(payload.progress).toBeUndefined();
    expect(payload.expectedOutputs).toBeUndefined();
    // The reply says what applied and what was filed.
    expect(res.criteriaChange).toMatchObject({
      status: "proposed",
      proposalId: pending[0]!.id,
    });
    expect(res.criteriaChange!.message).toMatch(
      /^The rest of this update applied\. The criteria change was filed on its own for review/
    );
  });

  it("DROPPED criteria (3 -> 1) still file CRITERIA_CHANGE; the PR record lands", async () => {
    const sessionId = await seedPlaybookSession();
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      // The agent drops `deployed` and `dogfooded`: a weaker contract.
      criteria: [TYPECHECK] as never,
      expectedOutputs: [PR] as never,
    })) as Split;

    expect(res.status).toBe("updated");
    const row = await rowOf(sessionId);
    expect(row.expected_outputs.map((o) => o.key)).toContain(PR.key);
    expect(row.criteria).toEqual(STORED);
    const pending = await pendingFor(sessionId);
    expect(pending).toHaveLength(1);
    expect(
      (payloadOf(pending[0]!).criteria as Array<{ key: string }>).map(
        (c) => c.key
      )
    ).toEqual(["typecheck"]);
    expect(res.criteriaChange?.status).toBe("proposed");
  });

  it("CONTROL: a criteria-only change still proposes, and nothing is written", async () => {
    const sessionId = await seedPlaybookSession();
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: [TYPECHECK] as never,
    })) as Split;
    expect(res.status).toBe("proposed");
    expect(res.criteriaChange).toBeUndefined();
    expect((await rowOf(sessionId)).criteria).toEqual(STORED);
    const pending = await pendingFor(sessionId);
    expect(pending).toHaveLength(1);
    expect(payloadOf(pending[0]!).criteria).toBeDefined();
  });

  it("an ECHO of the stored criteria is no change: the progress applies and nothing is filed", async () => {
    const sessionId = await seedPlaybookSession();
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      // Re-sent as read, in another order.
      criteria: JSON.parse(JSON.stringify([DOGFOODED, TYPECHECK, DEPLOYED])),
      progress: 40,
    })) as Split;
    expect(res.status).toBe("updated");
    expect(res.criteriaChange).toBeUndefined();
    const row = await rowOf(sessionId);
    expect(row.progress).toBe(40);
    expect(row.criteria).toEqual(STORED);
    expect(await pendingFor(sessionId)).toEqual([]);
  });

  it("CONTROL: a patch with no criteria is unchanged: applied, nothing filed", async () => {
    const sessionId = await seedPlaybookSession();
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      progress: 70,
      expectedOutputs: [PR] as never,
    })) as Split;
    expect(res.status).toBe("updated");
    expect(res.criteriaChange).toBeUndefined();
    expect((await rowOf(sessionId)).progress).toBe(70);
    expect(await pendingFor(sessionId)).toEqual([]);
  });

  // A FOLLOW merges the playbook's criteria onto the row after the field
  // write: criteria filed apart from it would replace that merge when
  // approved. So a patch carrying any follow field is held WHOLE, as before.
  it.each([
    ["followPlaybookId", { followPlaybookId: randomUUID() }],
    ["followStageKey", { followStageKey: "build" }],
    ["params", { params: { repo: "backend" } }],
  ])(
    "a patch carrying %s is NOT split: one proposal holds the criteria with the rest",
    async (field, follow) => {
      const sessionId = await seedPlaybookSession();
      const res = (await updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        criteria: [TYPECHECK] as never,
        progress: 60,
        ...follow,
      })) as Split;
      expect(res.status).toBe("proposed");
      expect(res.criteriaChange).toBeUndefined();
      // Nothing applied: the progress waits with the criteria.
      expect((await rowOf(sessionId)).progress).toBe(10);
      expect((await rowOf(sessionId)).criteria).toEqual(STORED);
      const pending = await pendingFor(sessionId);
      expect(pending).toHaveLength(1);
      const payload = payloadOf(pending[0]!);
      expect(payload.criteria).toBeDefined();
      expect(payload.progress).toBe(60);
      const sent = (follow as Record<string, unknown>)[field];
      expect(payload[field]).toEqual(sent);
    }
  );

  it("the rest's own rung proposes it: two proposals, each carrying only its half", async () => {
    const sessionId = await seedPlaybookSession();
    await agentUpdatesPropose();
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: [TYPECHECK] as never,
      progress: 60,
    })) as Split;
    expect(res.status).toBe("proposed");
    expect(res.criteriaChange?.status).toBe("proposed");
    expect((await rowOf(sessionId)).progress).toBe(10);
    const payloads = (await pendingFor(sessionId)).map(payloadOf);
    expect(payloads).toHaveLength(2);
    const rest = payloads.find((p) => p.criteria === undefined)!;
    const criteria = payloads.find((p) => p.criteria !== undefined)!;
    expect(rest.progress).toBe(60);
    expect(criteria.progress).toBeUndefined();
  });
});

/**
 * C6: the agent's own criteria change is keyed on the server-stamped
 * `metadata.startedByAgentId`, not on `origin: "agent"` (a playbook run the
 * agent starts is stamped `origin: "playbook"`). Through the REAL door, gate
 * and engine; which criteria the playbook gave comes from the run's REAL
 * definition snapshot and the playbook row, never from the session's list.
 *
 * Discriminating inputs: a pure addition on the agent's OWN playbook run
 * (applies: the old origin test proposed it); an edit of a criterion the
 * agent added itself (applies) beside an edit or drop of one its playbook
 * gave (proposes), also after the playbook was released or changed, or when
 * no snapshot proves which criteria were its own; a capability-checked
 * addition and a patch an Undo cannot restore (propose); the same own edit
 * once a person wrote on the session (proposes); another agent's run
 * (proposes). The Hub door is driven for real to its Undo row patch.
 */
describe("C6: the agent's own criteria change, keyed on who started the session", () => {
  const TYPECHECK = {
    key: "typecheck",
    statement: "Typecheck passes",
    check: { kind: "evidence" },
  };
  const DEPLOYED = {
    key: "deployed",
    statement: "The change is deployed",
    check: { kind: "human" },
  };
  // As `collectPlaybookCriteria` copies the playbook's stages onto the session.
  const FROM_PLAYBOOK = [
    { ...TYPECHECK, stageKey: "build" },
    { ...DEPLOYED, stageKey: "deploy" },
  ];
  // A criterion the agent added itself, earlier: not the playbook's.
  const OWN = {
    key: "notes",
    statement: "Release notes are written",
    check: { kind: "human" },
  };
  const ADDED = {
    key: "neg-control",
    statement: "The new test is red with the fix reverted",
    check: { kind: "human" },
  };
  const OTHER_AGENT = randomUUID();

  async function seedPlaybook(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, created_by, name, goal_template, criteria, stages, created_at, updated_at)
       values ($1, $2, 'Ship a change', 'Ship it', '[]'::jsonb, $3::jsonb, now(), now())`,
      [
        id,
        USER,
        JSON.stringify([
          { key: "build", name: "Build", criteria: [TYPECHECK] },
          { key: "deploy", name: "Deploy", criteria: [DEPLOYED] },
        ]),
      ]
    );
    return id;
  }

  /**
   * A playbook run `startedBy` started (its stamp), with AGENT on it, and its
   * `playbook_runs` row with the definition snapshot (unless `snapshot: false`).
   */
  async function seedRun(
    startedBy: string | null,
    opts: { snapshot?: boolean } = {}
  ): Promise<string> {
    const playbookId = await seedPlaybook();
    const id = randomUUID();
    if (opts.snapshot !== false) {
      await q(
        `insert into playbook_runs (id, playbook_id, session_id, created_by, status, definition_snapshot, started_at)
         values ($1, $2, $3, $4, 'running', $5::jsonb, now())`,
        [
          randomUUID(),
          playbookId,
          id,
          USER,
          JSON.stringify({
            criteria: [],
            stages: [
              { key: "build", name: "Build", criteria: [TYPECHECK] },
              { key: "deploy", name: "Deploy", criteria: [DEPLOYED] },
            ],
          }),
        ]
      );
    }
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, playbook_id, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Ship a change', 'Ship the fix', 'active', 'playbook', $3, null,
               '[]'::jsonb, $4::jsonb, $5::jsonb, $6::text[], now(), now(), now())`,
      [
        id,
        USER,
        playbookId,
        JSON.stringify([...FROM_PLAYBOOK, OWN]),
        JSON.stringify(startedBy ? { startedByAgentId: startedBy } : {}),
        `{${AGENT}}`,
      ]
    );
    return id;
  }
  const criteriaOf = async (id: string) =>
    (await sessionRow(id)).criteria as Array<{
      key: string;
      statement: string;
    }>;
  const pendingFor = async (id: string) =>
    (await proposalsFor(id)).filter((r) => r.status === "pending");
  const change = (sessionId: string, criteria: unknown[]) =>
    updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: criteria as never,
    });
  const personCaller = () =>
    focusSessionsRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as never);

  beforeEach(() => {
    notices.length = 0;
  });

  it("a pure ADDITION on its own playbook run applies, on a receipt with a room line and an Undo", async () => {
    const sessionId = await seedRun(AGENT);
    const before = await criteriaOf(sessionId);
    const res = await change(sessionId, [...FROM_PLAYBOOK, OWN, ADDED]);

    expect(res.status).toBe("updated");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toEqual([
      "typecheck",
      "deployed",
      "notes",
      "neg-control",
    ]);
    expect(await pendingFor(sessionId)).toEqual([]);
    // The receipt carries the Undo: the row patch puts the old list back.
    const receipt = (await proposalsFor(sessionId)).find(
      (r) => r.status === "auto_approved"
    )!;
    expect(receipt).toBeDefined();
    const [patch] = receipt.data.materialized?.rowPatches as Array<{
      kind: string;
      id: string;
      before: { criteria: unknown };
      after: { criteria: Array<{ key: string }> };
    }>;
    expect(patch).toMatchObject({ kind: "focus_session", id: sessionId });
    expect(patch!.before.criteria).toEqual(before);
    expect(patch!.after.criteria.map((c) => c.key)).toContain("neg-control");
    // The room says what changed, and how to undo it.
    expect(notices).toHaveLength(1);
    expect(notices[0]!.sessionId).toBe(sessionId);
    expect(notices[0]!.content).toMatch(
      /^The agent changed this session's criteria \(its own session/
    );
    expect(notices[0]!.content).toContain("neg-control: ");
    expect(notices[0]!.content).toContain(`/open/${receipt.id}`);
  });

  it("EDITING a criterion it added itself applies (the playbook did not give it)", async () => {
    const sessionId = await seedRun(AGENT);
    const res = await change(sessionId, [
      ...FROM_PLAYBOOK,
      { ...OWN, statement: "Release notes are written and linked" },
    ]);
    expect(res.status).toBe("updated");
    expect(
      (await criteriaOf(sessionId)).find((c) => c.key === "notes")?.statement
    ).toBe("Release notes are written and linked");
    expect(await pendingFor(sessionId)).toEqual([]);
  });

  it("EDITING a criterion its playbook gave still proposes, and nothing is written", async () => {
    const sessionId = await seedRun(AGENT);
    const res = await change(sessionId, [
      { ...FROM_PLAYBOOK[0]!, statement: "Typecheck passes somewhere" },
      FROM_PLAYBOOK[1]!,
      OWN,
    ]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId))[0]!.statement).toBe(
      "Typecheck passes"
    );
    expect(await pendingFor(sessionId)).toHaveLength(1);
    expect(notices).toEqual([]);
  });

  it("DROPPING a criterion its playbook gave still proposes, even with an addition", async () => {
    const sessionId = await seedRun(AGENT);
    const res = await change(sessionId, [FROM_PLAYBOOK[0]!, OWN, ADDED]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toEqual([
      "typecheck",
      "deployed",
      "notes",
    ]);
    expect(await pendingFor(sessionId)).toHaveLength(1);
  });

  it("once a PERSON wrote on the session, editing even its own criterion proposes; an addition still applies", async () => {
    const sessionId = await seedRun(AGENT);
    await personCaller().update({ id: sessionId, title: "My run now" });

    const edit = await change(sessionId, [
      ...FROM_PLAYBOOK,
      { ...OWN, statement: "Release notes are written and linked" },
    ]);
    expect(edit.status).toBe("proposed");
    expect(
      (await criteriaOf(sessionId)).find((c) => c.key === "notes")?.statement
    ).toBe(OWN.statement);

    const add = await change(sessionId, [...FROM_PLAYBOOK, OWN, ADDED]);
    expect(add.status).toBe("updated");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "neg-control"
    );
  });

  it("ANOTHER agent's run (it is only on the roster): even an addition proposes", async () => {
    const sessionId = await seedRun(OTHER_AGENT);
    const res = await change(sessionId, [...FROM_PLAYBOOK, OWN, ADDED]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).not.toContain(
      "neg-control"
    );
    expect(await pendingFor(sessionId)).toHaveLength(1);
  });

  it("a run with NO stamp and origin playbook (a person's, handed over) keeps proposing an addition", async () => {
    const sessionId = await seedRun(null);
    const res = await change(sessionId, [...FROM_PLAYBOOK, OWN, ADDED]);
    expect(res.status).toBe("proposed");
    expect(await pendingFor(sessionId)).toHaveLength(1);
  });

  it("a person APPROVING its proposal does not make the session 'touched by a person'", async () => {
    const sessionId = await seedRun(AGENT);
    await change(sessionId, [
      { ...FROM_PLAYBOOK[0]!, statement: "Typecheck passes in api" },
      FROM_PLAYBOOK[1]!,
      OWN,
    ]);
    const [row] = await pendingFor(sessionId);
    const executor = proposalExecRegistry.resolveExact("focus_session/update")!;
    await executor.execute({
      proposal: {
        id: row!.id,
        targetId: sessionId,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        agentUserId: AGENT,
        data: row!.data,
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId: row!.id },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        emitSideEffects: () => undefined,
        notify: async () => undefined,
      },
    } as never);
    expect((await criteriaOf(sessionId))[0]!.statement).toBe(
      "Typecheck passes in api"
    );
    expect(
      (
        await personTouchedSubjectIds(h.db as never, "focus_session", [
          sessionId,
        ])
      ).size
    ).toBe(0);
    // So its own criterion is still its own to edit.
    const res = await change(sessionId, [
      ...(await criteriaOf(sessionId)).filter((c) => c.key !== "notes"),
      { ...OWN, statement: "Release notes are linked" },
    ]);
    expect(res.status).toBe("updated");
  });

  it("RELEASING the playbook does not free its criteria: a drop after it still proposes", async () => {
    const sessionId = await seedRun(AGENT);
    // The person lets the playbook go (the real release door).
    const released = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: null,
    });
    expect(released.status).toBe("updated");
    expect(
      (
        await q<{ playbook_id: string | null }>(
          `select playbook_id from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.playbook_id
    ).toBeNull();

    const res = await change(sessionId, [FROM_PLAYBOOK[0]!, OWN]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "deployed"
    );
  });

  it("an AGENT releasing its playbook is proposed, never applied", async () => {
    const sessionId = await seedRun(AGENT);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: null,
    });
    expect(res.status).toBe("proposed");
    expect(
      (
        await q<{ playbook_id: string | null }>(
          `select playbook_id from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.playbook_id
    ).not.toBeNull();
  });

  it("a criterion the playbook LATER dropped is still protected (the run's snapshot holds it)", async () => {
    const sessionId = await seedRun(AGENT);
    await q(
      `update playbooks set stages = $2::jsonb
        where id = (select playbook_id from focus_sessions where id = $1)`,
      [
        sessionId,
        JSON.stringify([
          { key: "build", name: "Build", criteria: [TYPECHECK] },
        ]),
      ]
    );
    const res = await change(sessionId, [
      FROM_PLAYBOOK[0]!,
      { ...FROM_PLAYBOOK[1]!, statement: "Deployed somewhere" },
      OWN,
    ]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId))[1]!.statement).toBe(
      DEPLOYED.statement
    );
  });

  it("NO snapshot proves which criteria were the playbook's: even an edit of its own criterion proposes", async () => {
    const sessionId = await seedRun(AGENT, { snapshot: false });
    const res = await change(sessionId, [
      ...FROM_PLAYBOOK,
      { ...OWN, statement: "Release notes are written and linked" },
    ]);
    expect(res.status).toBe("proposed");
    expect(
      (await criteriaOf(sessionId)).find((c) => c.key === "notes")?.statement
    ).toBe(OWN.statement);
  });

  it("a CAPABILITY-checked addition proposes (grading it runs a verb)", async () => {
    const sessionId = await seedRun(AGENT);
    const res = await change(sessionId, [
      ...FROM_PLAYBOOK,
      OWN,
      {
        key: "page-up",
        statement: "The page answers",
        check: { kind: "capability", capability: "web.read" },
      },
    ]);
    expect(res.status).toBe("proposed");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).not.toContain(
      "page-up"
    );
  });

  it("an addition riding a patch an Undo cannot restore is split off and applies ALONE, with its own Undo", async () => {
    const sessionId = await seedRun(AGENT);
    const before = await criteriaOf(sessionId);
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: [...FROM_PLAYBOOK, OWN, ADDED] as never,
      // Deliverables are outside the Undo allowlist (`session-undo.ts`).
      expectedOutputs: [
        { key: "summary", kind: "document", label: "Summary" },
      ] as never,
    })) as { status: string; criteriaChange?: { status: string } };
    expect(res.status).toBe("updated");
    // Not applied inside the un-undoable write: filed alone, where it is its
    // own undoable change.
    expect(res.criteriaChange?.status).toBe("applied");
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "neg-control"
    );
    const receipts = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "auto_approved"
    );
    const criteriaReceipt = receipts.find((r) =>
      (
        r.data.materialized?.rowPatches as
          Array<{ before?: { criteria?: unknown } }> | undefined
      )?.some((p) => p.before?.criteria !== undefined)
    );
    expect(criteriaReceipt).toBeDefined();
    expect(
      (
        criteriaReceipt!.data.materialized!.rowPatches as Array<{
          before: { criteria: unknown };
        }>
      )[0]!.before.criteria
    ).toEqual(before);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.content).toContain(`/open/${criteriaReceipt!.id}`);
  });

  it("an OLDER run with no saved definition leaves its criteria unknown: even an own edit proposes", async () => {
    const sessionId = await seedRun(AGENT);
    // A run from before saved definitions (0198), beside the newer one.
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, created_by, status, definition_snapshot, started_at)
       values ($1, (select playbook_id from focus_sessions where id = $2), $2, $3, 'cancelled', null, now() - interval '30 days')`,
      [randomUUID(), sessionId, USER]
    );
    const res = await change(sessionId, [
      ...FROM_PLAYBOOK,
      { ...OWN, statement: "Release notes are written and linked" },
    ]);
    expect(res.status).toBe("proposed");
    expect(
      (await criteriaOf(sessionId)).find((c) => c.key === "notes")?.statement
    ).toBe(OWN.statement);
  });

  it("criteria sent with only an expectedStatus guard (it writes nothing) apply, with their Undo", async () => {
    const sessionId = await seedRun(AGENT);
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedStatus: "active",
      criteria: [...FROM_PLAYBOOK, OWN, ADDED] as never,
    })) as { status: string; criteriaChange?: unknown };
    expect(res.status).toBe("updated");
    expect(res.criteriaChange).toBeUndefined();
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "neg-control"
    );
    const receipt = (await proposalsFor(sessionId)).find(
      (r) => r.status === "auto_approved"
    );
    expect(receipt?.data.materialized?.rowPatches).toHaveLength(1);
  });

  it("an ECHO of the stored deliverables (the `outcomes` merge) is no rest: no split, one receipt with the Undo", async () => {
    const sessionId = await seedRun(AGENT);
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            key: "summary",
            kind: "document",
            label: "Summary",
            status: "pending",
          },
        ]),
      ]
    );
    const stored = (
      await q<{ expected_outputs: unknown[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.expected_outputs;
    const res = (await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      criteria: [...FROM_PLAYBOOK, OWN, ADDED] as never,
      expectedOutputs: stored as never,
    })) as { status: string; criteriaChange?: unknown };
    expect(res.status).toBe("updated");
    expect(res.criteriaChange).toBeUndefined();
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "neg-control"
    );
    const receipts = (await proposalsFor(sessionId)).filter(
      (r) => r.status === "auto_approved"
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.data.materialized?.rowPatches).toHaveLength(1);
  });

  it("the Hub PATCH door applies its own addition and stamps an Undo that puts the OLD criteria back", async () => {
    const { OpenAPIHono } = await import("@hono/zod-openapi");
    const { registerFocusSessionsRoutes } =
      await import("../../../routers/hub-protocol/rest/focus-sessions.js");
    const app = new OpenAPIHono();
    app.use("/*", async (c, next) => {
      c.set("userId" as never, USER as never);
      c.set("agentUserId" as never, AGENT as never);
      c.set(
        "scopes" as never,
        ["hub-protocol.read", "hub-protocol.write"] as never
      );
      await next();
    });
    registerFocusSessionsRoutes(app as never);

    const sessionId = await seedRun(AGENT);
    const before = await criteriaOf(sessionId);
    const res = await app.request(`/focus-sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ criteria: [...FROM_PLAYBOOK, OWN, ADDED] }),
    });
    expect(res.status).toBe(200);
    expect((await criteriaOf(sessionId)).map((c) => c.key)).toContain(
      "neg-control"
    );
    const receipt = (await proposalsFor(sessionId)).find(
      (r) => r.status === "auto_approved"
    )!;
    expect(receipt).toBeDefined();
    expect(receipt.data.materialized?.rowPatches).toEqual([
      {
        kind: "focus_session",
        id: sessionId,
        before: { criteria: before },
        after: { criteria: expect.any(Array) },
      },
    ]);
    expect(notices.map((n) => n.content).join("\n")).toContain(
      `/open/${receipt.id}`
    );
  });
});

describe("M8: a person's edit through their own doors counts as 'touched by a person'", () => {
  const personCaller = () =>
    focusSessionsRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as never);

  it("the person renames the agent's session in the app: the agent's own filing now proposes", async () => {
    const projectId = await seedProject();
    h.focus = projectId;
    const sessionId = await seedOwnFreshSession();

    await personCaller().update({ id: sessionId, title: "My session now" });

    const res = await runWithCallingKey(KEY, () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        projectId,
      })
    );
    expect(res.status).toBe("proposed");
    expect((await sessionRow(sessionId)).project_id).toBeNull();
  });

  it("CONTROL: untouched, the same filing applies on its receipt", async () => {
    const projectId = await seedProject();
    h.focus = projectId;
    const sessionId = await seedOwnFreshSession();

    const res = await runWithCallingKey(KEY, () =>
      updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        projectId,
      })
    );
    expect(res.status).toBe("updated");
    expect((await sessionRow(sessionId)).project_id).toBe(projectId);
  });

  /** A record THIS agent made through THIS key, filed into `projectId`. */
  async function seedOwnFiledRecord(projectId: string): Promise<string> {
    const entityId = randomUUID();
    const receipt = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, created_at, updated_at)
       values ($1, $2, null, 'note', 'Agent note', now(), now())`,
      [entityId, USER]
    );
    await q(
      `insert into proposals (id, status, target_type, target_id, proposal_type, data, subject_user_id, agent_user_id, api_key_id)
       values ($1, 'auto_approved', 'entity', $2, 'create', '{}'::jsonb, $3, $4, $5)`,
      [receipt, entityId, USER, AGENT, KEY]
    );
    await q(
      `insert into events (id, type, subject_id, subject_type, user_id, agent_user_id, is_agent, proposal_id, source, data, timestamp)
       values ($1, 'entity.create.completed', $2, 'entity', $3, $4, true, $5, 'intelligence', '{}'::jsonb, now())`,
      [randomUUID(), entityId, USER, AGENT, receipt]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at)
       values ($1, $2, null, $3, $4, 'belongs_to_project', now())`,
      [randomUUID(), USER, entityId, projectId]
    );
    return entityId;
  }
  const proof = (projectId: string, entityId: string) =>
    runWithCallingKey(KEY, () =>
      ownWorkOrganiseForFiling({
        agentUserId: AGENT,
        projectId,
        entityIds: [entityId],
      })
    );

  it("the person un-files the agent's record: it is no longer the agent's to re-file on its own", async () => {
    const projectId = await seedProject();
    h.focus = projectId;
    const entityId = await seedOwnFiledRecord(projectId);
    // CONTROL inside the case: before the person acts, the proof holds.
    expect(await proof(projectId, entityId)).toBe(true);

    const res = await fileEntitiesGoverned({
      userId: USER,
      projectId,
      entityIds: [entityId],
      remove: true,
    });
    expect(res.status).toBe("unfiled");

    expect(await proof(projectId, entityId)).toBe(false);
  });
});

describe("FBD-3: the bulk door lets an agent close its OWN fresh tasks, like the single door", () => {
  const PROFILE = randomUUID();
  const STATUS_DEF = randomUUID();

  async function seedTaskKind() {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, is_active, created_at, updated_at)
       values ($1, 'task', 'Task', 'kind', true, now(), now())`,
      [PROFILE]
    );
    await q(
      `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
       values ($1, 'status', 'enum', $2::jsonb, now(), now())`,
      [
        STATUS_DEF,
        JSON.stringify({
          enumOptions: [
            { key: "todo", label: "To do", category: "open" },
            { key: "done", label: "Done", category: "done" },
          ],
        }),
      ]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
       values ($1, $2, true)`,
      [PROFILE, STATUS_DEF]
    );
  }

  /** A task; `own` = made by THIS agent through THIS key (receipt + event). */
  async function seedTask(own: boolean): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
       values ($1, $2, null, 'task', $3, 'A task', 'todo', '{"status":"todo"}'::jsonb, now(), now())`,
      [id, USER, PROFILE]
    );
    if (own) {
      const receipt = randomUUID();
      await q(
        `insert into proposals (id, status, target_type, target_id, proposal_type, data, subject_user_id, agent_user_id, api_key_id)
         values ($1, 'auto_approved', 'entity', $2, 'create', '{}'::jsonb, $3, $4, $5)`,
        [receipt, id, USER, AGENT, KEY]
      );
      await q(
        `insert into events (id, type, subject_id, subject_type, user_id, agent_user_id, is_agent, proposal_id, source, data, timestamp)
         values ($1, 'entity.create.completed', $2, 'entity', $3, $4, true, $5, 'intelligence', '{}'::jsonb, now())`,
        [randomUUID(), id, USER, AGENT, receipt]
      );
    }
    return id;
  }

  it("two own tasks closed in one call: both execute, none goes to the pack; a task it did not make still does", async () => {
    await seedTaskKind();
    const mine1 = await seedTask(true);
    const mine2 = await seedTask(true);
    const theirs = await seedTask(false);

    const res = await runWithCallingKey(KEY, () =>
      updateEntities({
        ctx: {
          db: h.db,
          authenticated: true,
          userId: USER,
          agentUserId: AGENT,
          workspaceId: null,
        } as never,
        agentUserId: AGENT,
        source: "agent",
        validate: true,
        items: [mine1, mine2, theirs].map((id) => ({
          id,
          patch: { properties: { status: "done" } },
        })),
      })
    );

    const verdict = new Map(res.items.map((i) => [i.id, i.verdict]));
    expect(verdict.get(mine1)).toBe("execute");
    expect(verdict.get(mine2)).toBe("execute");
    // CONTROL: a terminal move on a task the agent did not make proposes.
    expect(verdict.get(theirs)).toBe("propose");
  });
});

/**
 * M9 — a pending withdrawal ends when the step it would withdraw no longer
 * waits on the person (live 22 Dec 2026: 48d8c435 and 6676028c still asked to
 * withdraw questions the person had answered nine days before). Driven from the
 * REAL gate's proposal and the REAL slot transition in the outbox, through the
 * real reactor and rule; only the outbox's fan-out is stood in for.
 */
describe("M9: a withdrawal request ends with the step it names", () => {
  const ASK = {
    kind: "playbook_param",
    label: "Answer: Which repo is red?",
    owner: "human",
    owedSince: "2026-12-01T10:00:00.000Z",
    ask: { mode: "confirm", prompt: "Which repo?" },
  };
  const OTHER = { ...ASK, label: "Answer: Since when?" };

  async function seed(outputs: unknown[]): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into focus_sessions
         (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, 'Red', 'Make main green', 'active', 'agent', null,
               $3::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
      [id, USER, JSON.stringify(outputs)]
    );
    return id;
  }
  /** The agent asks to withdraw it; the gate files the person's decision. */
  async function askToWithdraw(sessionId: string, retireOutput: string) {
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      retireOutput,
    });
    expect(res.status).toBe("proposed");
    const row = (await proposalsFor(sessionId)).find(
      (r) => payloadOf(r).retireOutput === retireOutput
    )!;
    expect(row.status).toBe("pending");
    return row;
  }
  /**
   * Deliver every owed slot move to the retire rule (W1 S2: it was a
   * reactor), as the reactions job hands it a move; how many there were.
   */
  async function deliverSlotMoves(sessionId: string): Promise<number> {
    const { rows } = await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox
        where transition ->> 'subjectType' = 'slot'
          and transition ->> 'subjectId' like $1`,
      [`${sessionId}/%`]
    );
    const MOOT_RULE = BUILT_IN_REACTIONS.find(
      (r) => r.id === MOOT_PROPOSALS_REACTION_ID
    )!;
    for (const { transition } of rows) {
      const t = transition as never;
      for (const w of await retireMootReactionEffect.plan(t, MOOT_RULE)) {
        await retireMootReactionEffect.apply(w, {
          transition: t,
          reaction: MOOT_RULE,
          cause: {} as never,
        });
      }
    }
    return rows.length;
  }
  const rowOf = async (sessionId: string, id: string) =>
    (await proposalsFor(sessionId)).find((r) => r.id === id)!;
  const answer = (sessionId: string, expectedLabel: string) =>
    answerExpectedOutput({
      sessionId,
      userId: USER,
      expectedLabel,
      text: "backend",
      messageId: null,
    });

  it("the person answers it: the request ends, the one on a step still owed stays", async () => {
    const sessionId = await seed([ASK, OTHER]);
    // By its derived key: the stored slot carries none (a legacy slot).
    const live = await askToWithdraw(sessionId, "answer-since-when");
    // A newer request on the same session and target REPLACES an older one
    // whose changed fields it carries (`coversEarlierVersion`: field names,
    // not values), and both change only `retireOutput`. Pin `live` with a
    // field the next request lacks so it is not superseded, then take it off.
    await q(
      `update proposals set data = jsonb_set(data, '{data,pin}', 'true') where id = $1`,
      [live.id]
    );
    const moot = await askToWithdraw(sessionId, ASK.label);
    await q(`update proposals set data = data #- '{data,pin}' where id = $1`, [
      live.id,
    ]);
    await answer(sessionId, ASK.label);
    expect(await deliverSlotMoves(sessionId)).toBeGreaterThan(0);

    const ended = await rowOf(sessionId, moot.id);
    expect(ended.status).toBe("expired");
    expect(ended.data.ended).toMatchObject({
      reason: "lifecycle_move",
      by: "system",
    });
    expect((await rowOf(sessionId, live.id)).status).toBe("pending");
  });

  it("a request that changes something else too stays the person's", async () => {
    const sessionId = await seed([ASK]);
    const row = await askToWithdraw(sessionId, ASK.label);
    await q(
      `update proposals set data = jsonb_set(data, '{data,title}', '"New name"') where id = $1`,
      [row.id]
    );
    await answer(sessionId, ASK.label);
    expect(await deliverSlotMoves(sessionId)).toBeGreaterThan(0);
    expect((await rowOf(sessionId, row.id)).status).toBe("pending");
  });

  it("approving it never expires it: the move names its own proposal", async () => {
    const sessionId = await seed([ASK]);
    const row = await askToWithdraw(sessionId, ASK.label);
    await proposalExecRegistry.resolveExact("focus_session/update")!.execute({
      proposal: {
        id: row.id,
        targetId: sessionId,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        agentUserId: AGENT,
        data: row.data,
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId: row.id },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        emitSideEffects: () => undefined,
        notify: async () => undefined,
      },
    } as never);
    // The race: the move is delivered while the row still reads undecided.
    await q(`update proposals set status = 'pending' where id = $1`, [row.id]);
    expect(await deliverSlotMoves(sessionId)).toBeGreaterThan(0);
    expect((await rowOf(sessionId, row.id)).status).toBe("pending");
  });
});
