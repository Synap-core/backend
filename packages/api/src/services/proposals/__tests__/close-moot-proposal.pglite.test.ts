/**
 * THE RECONCILER CLOSES A MOOT PROPOSAL (reconciler slice 3), through the REAL
 * Waits evaluator, the REAL `moot:` condition, the REAL `close_proposal`
 * effect and the REAL status door, on one PGlite built from every schema table
 * (`pglite-ddl.ts`).
 *
 * Each case rules a wrong rule out (the guard it pins fails the case when it
 * is removed):
 *  - OFF: the Wait waits, nothing is closed (a pass that closes in off mode
 *    fails the first case); the coverage pass makes no Wait;
 *  - SHADOW: the Wait ends `shadow_would_close`, the proposal stays pending
 *    (rules out "shadow writes"); a second pass does not cover it again;
 *  - ON: the proposal expires, `data.ended` = reconciled + this Wait's id (the
 *    stamp the undo needs), `reconciledWaitId` reads it, and it reopens;
 *  - never a row a person revised, commented on or reopened (`keptByPerson`),
 *    a partly applied plan, a file-carrying row, a guest's submission, a
 *    request something waits on, a short-lived class, a decided row;
 *  - the condition itself: a live target that does not hold the values is not
 *    moot (rules out "any proposal closes").
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));

import { reconciledWaitId } from "@synap-core/types/proposals/ended";
import { db as podDb, createWait, transitionProposal } from "@synap/database";
import { eq } from "drizzle-orm";
import { proposals } from "@synap/database/schema";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  closeMootProposal,
  coverMootWaits,
  makeCloseProposalWaitEffect,
  SHADOW_WOULD_CLOSE,
} from "../close-moot-proposal.js";

const USER = "user-moot";
const AGENT = "agent-moot";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

let mode: "off" | "shadow" | "on" = "on";

type Opts = {
  status?: string;
  entity?: "gone" | "live" | "holds" | "softRecent" | "softOld";
  owner?: string | null;
  data?: Record<string, unknown>;
  revisionHistory?: unknown[];
  comments?: unknown[];
  agentUserId?: string;
  proposalType?: string;
  targetType?: string;
  sessionId?: string | null;
};

/** An agent's `entity/update` setting `{ size: 3 }` on an entity. */
async function filed(o: Opts = {}): Promise<{ id: string; entityId: string }> {
  const entityId = randomUUID();
  const kind = o.entity ?? "gone";
  if (kind !== "gone") {
    const ageDays = kind === "softRecent" ? 1 : kind === "softOld" ? 8 : null;
    await q(
      `insert into entities (id, user_id, type, title, properties, deleted_at)
       values ($1, $2, 'change', 't', $3, ${ageDays === null ? "null" : `now() - interval '${ageDays} days'`})`,
      [entityId, USER, JSON.stringify(kind === "holds" ? { size: 3 } : {})]
    );
  }
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status,
       agent_user_id, subject_user_id, created_by, revision_history, comments, session_id)
     values ($1, null, $2, $3, $4, $5::jsonb, $6, $7, $8, $8, $9::jsonb, $10::jsonb, $11)`,
    [
      id,
      o.targetType ?? "entity",
      entityId,
      o.proposalType ?? "update",
      JSON.stringify({
        actsWithAccountOf: null,
        targetType: o.targetType ?? "entity",
        targetId: entityId,
        changeType: "update",
        data: { id: entityId, properties: { size: 3 } },
        ...(o.data ?? {}),
      }),
      o.status ?? "pending",
      o.agentUserId ?? AGENT,
      o.owner === undefined ? USER : o.owner,
      JSON.stringify(o.revisionHistory ?? []),
      JSON.stringify(o.comments ?? []),
      o.sessionId ?? null,
    ]
  );
  return { id, entityId };
}

type WaitRow = { id: string; state: string; outcome_code: string | null };
const waitOf = (proposalId: string) =>
  q<WaitRow>(
    `select id, state, outcome_code from waits where subject_id = $1 and origin = 'reconciler' order by created_at desc`,
    [proposalId]
  ).then((r) => r.rows[0]);

/** The Wait the coverage pass would make, judged once. */
async function cover(proposalId: string): Promise<string> {
  const made = await createWait(podDb as never, {
    userId: USER,
    subjectType: "proposal",
    subjectId: proposalId,
    until: { moves: `moot:${proposalId}` },
    then: { kind: "close_proposal" },
    origin: "reconciler",
  });
  if (made.status !== "created") throw new Error(JSON.stringify(made));
  return made.wait.id;
}
const judge = (waitId: string) =>
  evaluateWait({ waitId, eventId: null, why: "sweep" });
const rowOf = (id: string) =>
  q<{ status: string; data: Record<string, any> }>(
    `select status, data from proposals where id = $1`,
    [id]
  ).then((r) => r.rows[0]!);

/** One judgement of a freshly covered proposal: [outcome, status, wait]. */
async function run(o: Opts) {
  const p = await filed(o);
  const waitId = await cover(p.id);
  const outcome = await judge(waitId);
  return {
    ...p,
    waitId,
    outcome,
    row: await rowOf(p.id),
    wait: await waitOf(p.id),
  };
}

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  registerWaitEffect(
    "close_proposal",
    makeCloseProposalWaitEffect({ modeOf: () => mode })
  );
}, 120_000);

describe("OFF: log only", () => {
  it("a moot proposal is not closed and its Wait keeps waiting", async () => {
    mode = "off";
    const r = await run({ entity: "gone" });
    expect(r.outcome).toBe("waiting");
    expect(r.row.status).toBe("pending");
    expect(r.wait!.state).toBe("waiting");
  });

  it("the coverage pass makes no Wait", async () => {
    mode = "off";
    const p = await filed({ entity: "gone" });
    const res = await coverMootWaits(new Date(), { modeOf: () => mode });
    expect(res).toMatchObject({ mode: "off", created: 0 });
    expect(await waitOf(p.id)).toBeUndefined();
  });
});

describe("SHADOW: record, never close", () => {
  it("ends its Wait shadow_would_close and leaves the proposal pending", async () => {
    mode = "shadow";
    const r = await run({ entity: "gone" });
    expect(r.outcome).toBe("fired");
    expect(r.wait).toMatchObject({
      state: "fired",
      outcome_code: SHADOW_WOULD_CLOSE,
    });
    expect(r.row.status).toBe("pending");
    expect(r.row.data.ended).toBeUndefined();
  });

  it("covers an open request once, and not again after its shadow end", async () => {
    mode = "shadow";
    const p = await filed({ entity: "gone" });
    const first = await coverMootWaits(new Date(), { modeOf: () => mode });
    expect(first.created).toBeGreaterThanOrEqual(1);
    const w = await waitOf(p.id);
    expect(w!.state).toBe("waiting");
    expect(await judge(w!.id)).toBe("fired");
    const second = await coverMootWaits(new Date(), { modeOf: () => mode });
    const again = await q<{ n: number }>(
      `select count(*)::int as n from waits where subject_id = $1`,
      [p.id]
    );
    expect(again.rows[0]!.n).toBe(1);
    expect(second.created).toBeGreaterThanOrEqual(0);
  });
});

describe("ON: closes, undoably", () => {
  it("a gone target closes the request, stamped with this Wait's id", async () => {
    mode = "on";
    const r = await run({ entity: "gone" });
    expect(r.outcome).toBe("fired");
    expect(r.row.status).toBe("expired");
    expect(r.row.data.ended).toMatchObject({
      reason: "reconciled",
      by: "system",
      waitId: r.waitId,
    });
    expect(reconciledWaitId(r.row as never)).toBe(r.waitId);
    // The merged undo: only because of that stamp can it come back.
    await transitionProposal(podDb as never, {
      to: "pending",
      from: ["expired"],
      where: eq(proposals.id, r.id),
    });
    expect((await rowOf(r.id)).status).toBe("pending");
  });

  it("an entity that already holds the values is NOT moot here (the approval writes it before it marks the proposal approved)", async () => {
    mode = "on";
    const r = await run({ entity: "holds" });
    expect(r.outcome).toBe("waiting");
    expect(r.row.status).toBe("pending");
  });

  it("a target soft-deleted a day ago is NOT gone (restorable)", async () => {
    mode = "on";
    const r = await run({ entity: "softRecent" });
    expect(r.outcome).toBe("waiting");
    expect(r.row.status).toBe("pending");
  });

  it("a target soft-deleted more than 7 days ago is gone", async () => {
    mode = "on";
    const r = await run({ entity: "softOld" });
    expect(r.row.status).toBe("expired");
  });

  it("a live target that does not hold the values is NOT moot", async () => {
    mode = "on";
    const r = await run({ entity: "live" });
    expect(r.outcome).toBe("waiting");
    expect(r.row.status).toBe("pending");
  });

  it("a request decided meanwhile ends only the Wait", async () => {
    mode = "on";
    const r = await run({ entity: "gone", status: "approved" });
    expect(r.row.status).toBe("approved");
    expect(r.wait!.state).toBe("superseded");
    expect(r.wait!.outcome_code).toBe("decided_first");
  });
});

describe("never closes", () => {
  const stays = (r: Awaited<ReturnType<typeof run>>) => {
    expect(["pending", "approval_failed"]).toContain(r.row.status);
    expect(r.row.data.ended).toBeUndefined();
  };

  it("what a person revised", async () => {
    mode = "on";
    stays(
      await run({
        revisionHistory: [{ by: USER, at: "2026-12-01T00:00:00Z" }],
      })
    );
  });

  it("what a person commented on", async () => {
    mode = "on";
    stays(await run({ comments: [{ by: USER, text: "wait" }] }));
  });

  it("what a person reopened after a reconciler close (keptByPerson)", async () => {
    mode = "on";
    const r = await run({
      data: { keptByPerson: { by: USER, at: "x", waitId: randomUUID() } },
    });
    stays(r);
  });

  it("a partly applied plan", async () => {
    mode = "on";
    const r = await run({
      status: "approval_failed",
      data: {
        planFailure: {
          compensation: { notCompensated: [{ kind: "entity", id: "e1" }] },
        },
      },
    });
    stays(r);
  });

  it("a file-carrying row (its staged file is kept)", async () => {
    mode = "on";
    stays(await run({ data: { sourceFile: { key: "k" } } }));
  });

  it("a guest's submission", async () => {
    mode = "on";
    await q(`insert into users (id, agent_type) values ($1, 'form:contact')`, [
      "guest-actor",
    ]);
    stays(await run({ agentUserId: "guest-actor" }));
  });

  it("a request something waits on (another Wait on it)", async () => {
    mode = "on";
    const p = await filed({ entity: "gone" });
    await createWait(podDb as never, {
      userId: USER,
      subjectType: "focus_session",
      subjectId: randomUUID(),
      until: { moves: `proposal:${p.id}` },
      then: { kind: "notify" },
      origin: "hold",
    });
    const out = await judge(await cover(p.id));
    expect(out).toBe("waiting");
    expect((await rowOf(p.id)).status).toBe("pending");
  });

  it("a short-lived class (its expiry ignores a person's keep)", async () => {
    mode = "on";
    const p = await filed({
      proposalType: "capability.run",
      targetType: "capability",
    });
    // The condition never names such a request today; the effect refuses it
    // on its own, so a later condition cannot widen it by accident.
    const effect = makeCloseProposalWaitEffect({ modeOf: () => mode });
    const out = await (effect as any).apply(podDb, {
      wait: { id: randomUUID() },
      target: { subjectType: "proposal", subjectId: p.id },
      cause: null,
      now: new Date(),
    });
    expect(out).toEqual({ status: "lost", outcomeCode: "not_closed_by_class" });
    expect((await rowOf(p.id)).status).toBe("pending");
  });
});

async function parkRun(sessionId: string) {
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, created_by)
     values ($1, $2, $3, 'is-agent', 'waiting_on_you', $4)`,
    [randomUUID(), randomUUID(), sessionId, USER]
  );
}

describe("approval_failed is covered by 'something waits on it'", () => {
  it("an approval_failed request whose session run is parked stays", async () => {
    mode = "on";
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, status, goal) values ($1, $2, 'active', 'g')`,
      [sessionId, USER]
    );
    await parkRun(sessionId);
    const r = await run({ status: "approval_failed", sessionId });
    expect(r.row.status).toBe("approval_failed");
    expect(r.row.data.ended).toBeUndefined();
  });
});

describe("the closing statement itself holds 'something waits on it'", () => {
  it("another waiting Wait on the request stops the close (no effect pre-check)", async () => {
    mode = "on";
    const p = await filed({ entity: "gone" });
    await createWait(podDb as never, {
      userId: USER,
      subjectType: "focus_session",
      subjectId: randomUUID(),
      until: { moves: `proposal:${p.id}` },
      then: { kind: "notify" },
      origin: "hold",
    });
    const own = randomUUID();
    expect(
      await closeMootProposal(podDb as never, { proposalId: p.id, waitId: own })
    ).toBe(false);
    expect((await rowOf(p.id)).status).toBe("pending");
  });

  it("a parked run of its session stops the close", async () => {
    mode = "on";
    const sessionId = randomUUID();
    await parkRun(sessionId);
    const p = await filed({ entity: "gone", sessionId });
    expect(
      await closeMootProposal(podDb as never, {
        proposalId: p.id,
        waitId: randomUUID(),
      })
    ).toBe(false);
    expect((await rowOf(p.id)).status).toBe("pending");
  });

  it("with nothing waiting it closes (the guard is not a blanket refusal)", async () => {
    const p = await filed({ entity: "gone" });
    expect(
      await closeMootProposal(podDb as never, {
        proposalId: p.id,
        waitId: randomUUID(),
      })
    ).toBe(true);
  });
});

describe("SHADOW evaluates every guard `on` does", () => {
  const notWouldClose = (r: Awaited<ReturnType<typeof run>>) => {
    expect(r.wait!.outcome_code).not.toBe(SHADOW_WOULD_CLOSE);
    expect(["pending", "approval_failed"]).toContain(r.row.status);
  };
  it("a person-touched request is not reported", async () => {
    mode = "shadow";
    notWouldClose(await run({ comments: [{ by: USER, text: "wait" }] }));
  });
  it("a file-carrying request is not reported", async () => {
    mode = "shadow";
    notWouldClose(await run({ data: { sourceFile: { key: "k" } } }));
  });
  it("a guest's submission is not reported", async () => {
    mode = "shadow";
    await q(`insert into users (id, agent_type) values ($1, 'form:shadow')`, [
      "guest-shadow",
    ]);
    notWouldClose(await run({ agentUserId: "guest-shadow" }));
  });
  it("a partly applied plan is not reported", async () => {
    mode = "shadow";
    notWouldClose(
      await run({
        status: "approval_failed",
        data: {
          planFailure: {
            compensation: { notCompensated: [{ kind: "entity", id: "e1" }] },
          },
        },
      })
    );
  });
  it("a request with a parked run is not reported", async () => {
    mode = "shadow";
    const sessionId = randomUUID();
    await parkRun(sessionId);
    notWouldClose(await run({ sessionId }));
  });
});

describe("coverage only covers what the condition can judge", () => {
  it("skips ownerless and un-judgeable rows in SQL, so they cannot fill the page", async () => {
    mode = "shadow";
    // Everything earlier is out of the way: only this test's rows are open.
    await q(`update proposals set status = 'rejected'`);
    const ownerless = [
      await filed({ entity: "gone", owner: null }),
      await filed({ entity: "gone", owner: null }),
    ];
    const create = await filed({ entity: "gone", proposalType: "create" });
    const judgeable = await filed({ entity: "gone" });
    const res = await coverMootWaits(new Date(), {
      modeOf: () => mode,
      limit: 1,
    });
    expect(res.created).toBe(1);
    expect(await waitOf(judgeable.id)).toBeDefined();
    expect(await waitOf(create.id)).toBeUndefined();
    for (const o of ownerless) expect(await waitOf(o.id)).toBeUndefined();
  });
});
