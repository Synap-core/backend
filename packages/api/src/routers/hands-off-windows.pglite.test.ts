/**
 * Hands-off windows (0595) end to end below the transport: the REAL person
 * doors (`handsOffWindows`), the REAL filing service
 * (`createDevApprovalProposal`), the REAL answer, status door and gate reads,
 * on PGlite, with the window table made by the real migration.
 *
 * GitHub's answer is the mock `h.proof` (its reading is proven in
 * `connectors/github-commit-proof.test.ts`). Also mocked: the event-backed
 * proposal writer (it inserts the pending row, no events, no notification),
 * the audit and read-only middleware. Cannot see:
 * Kratos, the proof of presence in `enforce` mode, production Postgres.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** False = the filing repeats a proposal already waiting. */
  fresh: true,
  /** What GitHub says of the commit, and what it was asked. */
  proof: null as unknown,
  asked: [] as unknown[],
  /** Runs while GitHub is being read. */
  meanwhile: null as null | (() => Promise<unknown>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    getRequestGrant: () => null,
  };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../connectors/github-commit-proof.js", () => ({
  proveCommitOnGithub: async (ask: unknown) => {
    h.asked.push(ask);
    await h.meanwhile?.();
    return h.proof;
  },
}));
vi.mock("../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: async (input: Record<string, unknown>) => {
    const { rows } = await h.client!.query<{ id: string; status: string }>(
      `insert into proposals (target_type, target_id, proposal_type, data, status, subject_user_id, agent_user_id, created_by, session_id)
       values ($1, $2, $3, ('{"actsWithAccountOf":null}'::jsonb || $4::jsonb), 'pending', $5, $6, $7, $8) returning id, status`,
      [
        input.targetType,
        input.targetId,
        input.proposalType,
        JSON.stringify(input.data),
        input.userId,
        input.agentUserId,
        input.createdBy,
        input.sessionId,
      ]
    );
    return {
      proposal: rows[0],
      requestedEvent: h.fresh ? { id: "evt" } : null,
      correlationId: "c",
    };
  },
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { db, runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { handsOffWindowsRouter } from "./hands-off-windows.js";
import { createDevApprovalProposal } from "../services/proposals/dev-approval.js";
import {
  readDeployGate,
  readSessionGates,
  readWindowDeploys,
} from "../services/focus-sessions/session-gates.js";
import type { Context } from "../types/context.js";

const ALICE = "alice-ho";
const BOB = "bob-ho";
const AGENT = "agent-ho";
const SESSION = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const BOBS_SESSION = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const STAGED = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
const PLAYBOOK = "0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d";
const SHA = "a524c103d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6";
const HOUR = 3_600_000;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = (ctx: Record<string, unknown> = {}) =>
  handsOffWindowsRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    session: { id: "kratos" },
    ...ctx,
  } as unknown as Context);

const inHours = (n: number) => new Date(Date.now() + n * HOUR).toISOString();
const scope = {
  actions: ["merge" as const],
  repos: ["Synap-core/backend"],
};
const open = (hours = 24) =>
  caller().open({ ...scope, expiresAt: inHours(hours) });

const payload = (over: Record<string, unknown> = {}) => ({
  sessionId: SESSION,
  repo: "Synap-core/backend",
  branch: "main",
  commitSha: SHA,
  gateReport: {
    passed: true,
    summary: "412 tests passed",
    command: "pnpm test",
    reportedAt: new Date(Date.now() - 60_000).toISOString(),
    commitSha: SHA,
    excludes: {
      irreversibleData: false,
      stableRelease: false,
      secretsOrAccess: false,
      spending: false,
    },
  },
  targetHost: "backend main",
  deployCommand: `git push origin ${SHA}:main`,
  step: "push",
  ...over,
});
const file = (over: Record<string, unknown> = {}, userId = ALICE) =>
  // As a request of the agent's key runs: its acting agent is recorded.
  runWithActingAgent(AGENT, () =>
    createDevApprovalProposal({
      type: "dev.deploy_approval",
      payload: payload(over),
      userId,
      agentUserId: AGENT,
    })
  );

interface Row {
  status: string;
  reviewed_by: string | null;
  data: Record<string, unknown>;
}
const rowOf = async (id: string) =>
  (
    await q<Row>(
      `select status, reviewed_by, data from proposals where id=$1`,
      [id]
    )
  ).rows[0]!;
const windows = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from hands_off_windows`))
    .rows[0]!.n;

async function expectWaits(
  filed: Awaited<ReturnType<typeof file>>,
  why?: RegExp
) {
  expect(filed.status).toBe("pending");
  const row = await rowOf(filed.id);
  expect(row.status).toBe("pending");
  expect(row.data).not.toHaveProperty("handsOff");
  if (why) {
    expect(filed.handsOff).toMatchObject({
      answered: false,
      reason: expect.stringMatching(why),
    });
  } else expect(filed.handsOff).toBeUndefined();
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The window table as the migration makes it: its limits are the subject.
  await h.client!.exec(`drop table hands_off_windows`);
  await h.client!.exec(
    readFileSync(
      fileURLToPath(
        new URL(
          "../../../database/migrations/0595_hands_off_windows.sql",
          import.meta.url
        )
      ),
      "utf8"
    )
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x','Alice','human'), ($2,'b@x','Bob','human'), ($3,'c@x','Agent','agent')`,
    [ALICE, BOB, AGENT]
  );
  await q(
    `insert into playbooks (id, name, stages) values ($1, 'Dev', $2::jsonb)`,
    [
      PLAYBOOK,
      JSON.stringify([
        { key: "build", name: "Build" },
        {
          key: "ship",
          name: "Ship",
          gate: { kind: "awaits", proposalType: "dev.deploy_approval" },
        },
        { key: "done", name: "Done" },
      ]),
    ]
  );
}, 120_000);

beforeEach(async () => {
  h.fresh = true;
  h.proof = {
    ok: true,
    checks: ["Full suite"],
    files: [{ filename: "src/a.ts" }],
  };
  h.asked = [];
  h.meanwhile = null;
  await q(`delete from hands_off_windows`);
  await q(`delete from proposals`);
  await q(`delete from focus_sessions`);
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata, current_stage, playbook_id, stage_history) values
       ($1, $4, 'g', 'active', '{}', null, null, '[]'),
       ($2, $5, 'g', 'active', '{}', null, null, '[]'),
       ($3, $4, 'g', 'active', '{}', 'ship', $6, '[]')`,
    [SESSION, BOBS_SESSION, STAGED, ALICE, BOB, PLAYBOOK]
  );
});

describe("only the person opens, extends or ends a window", () => {
  const notThem: Array<[string, Record<string, unknown>]> = [
    ["an agent", { agentUserId: AGENT }],
    ["an agent's key", { agentUserId: AGENT, session: null, keyType: "agent" }],
    ["a service key", { session: null, keyType: "service" }],
    ["the person's own API key", { session: null, keyType: "user_pat" }],
    ["a Hub call", { isHubProtocol: true }],
  ];

  it.each(notThem)("%s is refused at every door", async (_who, ctx) => {
    const w = await open(1);
    for (const act of [
      () => caller(ctx).open({ ...scope, expiresAt: inHours(48) }),
      () => caller(ctx).extend({ id: w.id, expiresAt: inHours(48) }),
      () => caller(ctx).end(),
      () => caller(ctx).current(),
    ]) {
      await expect(act()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const { rows } = await q<{ expires_at: Date; ended_at: Date | null }>(
      `select expires_at, ended_at from hands_off_windows`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ended_at).toBeNull();
    expect(new Date(rows[0]!.expires_at)).toEqual(w.expiresAt);
  });

  it("someone else's window is not theirs to extend, and ending theirs leaves it", async () => {
    const w = await open(1);
    await expect(
      caller({ userId: BOB }).extend({ id: w.id, expiresAt: inHours(2) })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await caller({ userId: BOB }).end();
    expect((await caller().current())?.id).toBe(w.id);
  });
});

describe("it always ends", () => {
  it("at most 7 days, at opening and when extended", async () => {
    await expect(open(24 * 7 + 1)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(open(-1)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await windows()).toBe(0);
    const w = await open(1);
    await expect(
      caller().extend({ id: w.id, expiresAt: inHours(24 * 7 + 1) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller().extend({ id: w.id, expiresAt: inHours(24 * 6) });
  });

  it("the database refuses a longer one whatever the code does", async () => {
    await expect(
      q(
        `insert into hands_off_windows (user_id, actions, repos, expires_at) values ($1, '{merge}', '{a/b}', now() + interval '8 days')`,
        [ALICE]
      )
    ).rejects.toThrow(/length_check/);
  });

  it("an expired window cannot be extended; opening another ends the first", async () => {
    const w = await open(1);
    await q(
      `update hands_off_windows set opened_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'`
    );
    await expect(
      caller().extend({ id: w.id, expiresAt: inHours(2) })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await caller().current()).toBeNull();
    const next = await open(1);
    expect((await caller().current())?.id).toBe(next.id);
    expect(await windows()).toBe(2);
  });
});

describe("what it answers", () => {
  it("CONTROL: with no window, the same approval waits and nothing is said", async () => {
    await expectWaits(await file());
  });

  it("a proven, in-scope approval is answered, and never as the person", async () => {
    const w = await open();
    const filed = await file();
    expect(filed).toMatchObject({
      status: "auto_approved",
      handsOff: { answered: true, windowId: w.id },
    });
    const row = await rowOf(filed.id);
    expect(row.status).toBe("auto_approved");
    expect(row.reviewed_by).toBeNull();
    expect(row.data.handsOff).toMatchObject({
      windowId: w.id,
      checksPassed: ["Full suite"],
    });
    // GitHub was asked about this commit, as this person.
    expect(h.asked).toEqual([
      {
        userId: ALICE,
        repo: "Synap-core/backend",
        commitSha: SHA,
        action: "merge",
        command: `git push origin ${SHA}:main`,
        since: null,
      },
    ]);
    // The payload the window judged is kept beside the marker.
    expect(row.data.commitSha).toBe(SHA);

    // The move is the system's, not the filing agent's and not the person's.
    const moved = await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
      [filed.id]
    );
    expect(moved.rows).toHaveLength(1);
    expect(moved.rows[0]!.transition).toMatchObject({
      to: "auto_approved",
      actorKind: "system",
      agentUserId: null,
    });

    // No person's approval receipt is stamped on the session.
    const { rows } = await q<{ metadata: unknown }>(
      `select metadata from focus_sessions where id=$1`,
      [SESSION]
    );
    expect(rows[0]!.metadata).toEqual({});
  });

  it("readers of a PERSON's approval leave it out; `windowDeploys` lists it", async () => {
    await open();
    const filed = await file();
    const s = { id: SESSION, userId: ALICE, playbookId: null };
    const gates = await readSessionGates(db, s, ALICE);
    expect(gates.deploy).toBeNull();
    expect(gates.ownerDeploys).toEqual([]);
    expect(await readDeployGate(db, s, ALICE, {})).toEqual([]);
    expect(await readWindowDeploys(db, s, ALICE, {})).toMatchObject([
      { proposalId: filed.id, commitSha: SHA, step: "push" },
    ]);
    // Owner only, and never on the say-so of the payload.
    expect(await readWindowDeploys(db, s, BOB, {})).toEqual([]);
    await q(`delete from hands_off_windows`);
    expect(await readWindowDeploys(db, s, ALICE, {})).toEqual([]);
  });

  it("ending or expiring the window takes back an answer not shipped yet", async () => {
    const s = { id: SESSION, userId: ALICE };
    await open();
    await file();
    expect(await readWindowDeploys(db, s, ALICE, {})).toHaveLength(1);
    await caller().end();
    expect(await readWindowDeploys(db, s, ALICE, {})).toEqual([]);
    await open();
    await file();
    expect(await readWindowDeploys(db, s, ALICE, {})).toHaveLength(1);
    await q(
      `update hands_off_windows set opened_at = now() - interval '2 hours', expires_at = now() - interval '1 second' where ended_at is null`
    );
    expect(await readWindowDeploys(db, s, ALICE, {})).toEqual([]);
  });

  it("a deploy is judged from the commit last approved for the same target", async () => {
    await caller().open({
      actions: ["deploy"],
      repos: scope.repos,
      expiresAt: inHours(1),
    });
    const LAST = "c".repeat(39) + "2";
    const deploy = {
      step: "deploy",
      deployCommand: "deploy",
      targetHost: "eve",
    };
    const since = () => (h.asked.at(-1) as { since: string | null }).since;
    const approvedBy = async (over: Record<string, unknown>, by: string) => {
      const { id } = await file(over);
      await q(
        `update proposals set status='approved', reviewed_by=$1, reviewed_at=now(), data = data - 'handsOff' where id=$2`,
        [by, id]
      );
    };
    h.proof = { ok: false, reason: "not now" };
    // Another target, or a yes that is not a person's: no starting point.
    await approvedBy({ ...deploy, commitSha: LAST, targetHost: "lab" }, ALICE);
    await approvedBy({ ...deploy, commitSha: LAST }, AGENT);
    await file(deploy);
    expect(since()).toBeNull();
    await approvedBy({ ...deploy, commitSha: LAST }, ALICE);
    await file(deploy);
    expect(since()).toBe(LAST);
  });

  it("CONTROL: a person's own approval is in theirs, not in the window's", async () => {
    const filed = await file();
    await q(
      `update proposals set status='approved', reviewed_by=$1, reviewed_at=now() where id=$2`,
      [ALICE, filed.id]
    );
    const s = { id: SESSION, userId: ALICE };
    expect(await readDeployGate(db, s, ALICE, {})).toHaveLength(1);
    expect(await readWindowDeploys(db, s, ALICE, {})).toEqual([]);
  });

  it("at its deploy step the session goes on, recorded as the window's", async () => {
    await open();
    await file({ sessionId: STAGED });
    const { rows } = await q<{
      current_stage: string;
      stage_history: Array<Record<string, unknown>>;
    }>(`select current_stage, stage_history from focus_sessions where id=$1`, [
      STAGED,
    ]);
    expect(rows[0]!.current_stage).toBe("done");
    expect(rows[0]!.stage_history).toMatchObject([
      {
        fromStage: "ship",
        stageKey: "done",
        actor: AGENT,
        via: "hands_off_window",
      },
    ]);
  });
});

describe("what still waits for the person", () => {
  it("an ended and an expired window answer nothing", async () => {
    await open();
    await caller().end();
    await expectWaits(await file());
    await open();
    await q(
      `update hands_off_windows set opened_at = now() - interval '2 hours', expires_at = now() - interval '1 second' where ended_at is null`
    );
    await expectWaits(await file());
  });

  it("another repository, no proof, an excluded case not declared absent", async () => {
    await open();
    await expectWaits(await file({ repo: "Synap-core/other" }), /repository/);
    await expectWaits(await file({ step: "deploy" }), /cover "deploy"/);
    await expectWaits(
      await file({ gateReport: { passed: true } }),
      /does not name the commit/
    );
    const { excludes: _absent, ...undeclared } = payload().gateReport;
    await expectWaits(
      await file({ gateReport: undeclared }),
      /irreversibleData/
    );
  });

  it("GitHub does not say the checks passed, whatever the filing says", async () => {
    await open();
    h.proof = { ok: false, reason: '"Full suite" did not pass on GitHub.' };
    await expectWaits(await file(), /did not pass on GitHub/);
    h.meanwhile = async () => {
      throw new Error("boom");
    };
    await expectWaits(await file(), /could not check/);
  });

  it("what GitHub says would ship holds an excluded case, whatever it declared", async () => {
    await open();
    h.proof = {
      ok: true,
      checks: ["Full suite"],
      files: [{ filename: "packages/database/migrations/0600_drop.sql" }],
    };
    await expectWaits(await file(), /0600_drop\.sql.*cannot be undone/);
  });

  it("the window ended while GitHub was being read", async () => {
    await open();
    h.meanwhile = () => caller().end();
    await expectWaits(await file(), /over/);
  });

  it("another gate opened while GitHub was being read", async () => {
    await open();
    h.meanwhile = () =>
      q(
        `insert into proposals (target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
         values ('focus_session', $1, 'dev.plan_approval', '{"actsWithAccountOf":null}', 'pending', $2, $2, $3)`,
        [SESSION, ALICE, SESSION]
      );
    await expectWaits(await file(), /Another approval/);
  });

  it("GitHub is not asked for one that waits anyway", async () => {
    await expectWaits(await file());
    await open();
    await expectWaits(await file({ step: "deploy" }), /cover "deploy"/);
    expect(h.asked).toEqual([]);
  });

  it("a plan approval is never answered", async () => {
    await open();
    const plan = await createDevApprovalProposal({
      type: "dev.plan_approval",
      payload: {
        sessionId: SESSION,
        repo: "Synap-core/backend",
        branch: "main",
        planMarkdown: "1. Fix it.",
        gateCommand: "pnpm test",
      },
      userId: ALICE,
      agentUserId: AGENT,
    });
    await expectWaits(plan);
    // …and while it is open, the deploy of that session waits too.
    await expectWaits(await file(), /Another approval/);
  });

  it("a session before its deploy step is not walked past it", async () => {
    await open();
    await q(`update focus_sessions set current_stage='build' where id=$1`, [
      STAGED,
    ]);
    await expectWaits(await file({ sessionId: STAGED }), /deploy step/);
  });

  it("another person's session, and another person's approval", async () => {
    await open();
    // Another person's session takes no filing at all: a write is filed in a
    // session of the caller's own (`createDevApprovalProposal`).
    await expect(file({ sessionId: BOBS_SESSION })).rejects.toThrow(
      /not found/
    );
    await expectWaits(await file({ sessionId: BOBS_SESSION }, BOB));
  });

  it("one that was already waiting before (the filing is a repeat)", async () => {
    await open();
    h.fresh = false;
    await expectWaits(await file());
  });
});
