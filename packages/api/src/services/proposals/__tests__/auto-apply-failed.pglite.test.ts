/**
 * A FAILED REQUEST APPLIES BY ITSELF WHEN ONLY TIME OR A CONNECTION WAS
 * MISSING (founder, 3 Dec 2026, decisions A5 and A6 of the errors design), on
 * a real Postgres (PGlite).
 *
 * Through the REAL approve door (`applyProposalApproval`: its gates, its
 * dispatch, its failure writer), the REAL hand-back (`hand-back-failure.ts`),
 * the REAL job handler of the `proposal-approve` queue (`runApprovalJob`, fed
 * the payload the hand-back sent) and the REAL connection trigger
 * (`applyRequestsWaitingOnConnection`):
 *  - A5: a temporary failure is stamped `system`, a retry is queued at 1 min,
 *    the retry applies it as the person with their own approve input, and a
 *    second delivery of the same retry applies nothing; after 3 retries that
 *    failed too it is the person's, with Try again, and they are told; a send
 *    whose outcome is unknown is never retried; a person's approval drops an
 *    approval record that was already in the request;
 *  - A6: a request that failed on a missing connection applies once the
 *    person who approved it connects that service, with no second approval;
 *    a capture member waiting on that connection too; never when the approval
 *    expired or was revoked, nor for another person's connection.
 *
 * Stubbed: the executor registry holds ONE executor (`entity/create`) whose
 * behaviour the test sets (a provider timeout, a missing connection, or
 * success); pg-boss `send` is captured; event fan-out and realtime.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  /** What the executor does on its next call: "timeout" | "no_connection" | "ok". */
  next: [] as string[],
  calls: 0,
  sends: [] as Array<{
    queue: string;
    data: Record<string, any>;
    options: Record<string, any>;
  }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (
      queue: string,
      data: Record<string, any>,
      options: Record<string, any>
    ) => {
      holder.sends.push({ queue, data, options });
      return randomUUID();
    },
  }),
}));
vi.mock("../../../routers/proposals/approve-executors.js", () => ({
  registerApproveExecutors: () => {},
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => {},
}));
vi.mock("../../../realtime/socket-events.js", () => ({
  SERVER_CONVERSATION_EVENTS: {},
}));
vi.mock("../../../utils/intelligence-routing.js", () => ({
  getDefaultActiveService: async () => null,
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, eq } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { TRPCError } from "@trpc/server";
import * as schema from "@synap/database/schema";
import { resolveProposalAttention } from "@synap-core/types/proposals/attention";
import { failureHandlingView } from "@synap-core/types/proposals/readings";

const { applyProposalApproval } =
  await import("../../../routers/proposals/apply-approval.js");
const { proposalExecRegistry, registerProposalExecutor } =
  await import("../../../routers/proposals/execution-registry.js");
const { attachFailureMeta } =
  await import("../../../routers/proposals/failure-classification.js");
const { runApprovalJob } = await import("../approval-runs.js");
const {
  AUTO_APPLY_EVENT_TYPE,
  applyRequestsWaitingOnConnection,
  runAutoApplyJob,
} = await import("../auto-apply-failed.js");
const { handBackFailedApproval } = await import("../hand-back-failure.js");
const { resetServerFaultBudget } =
  await import("../../server-faults/record.js");

type ApplyArgs = Parameters<typeof applyProposalApproval>[0];

// Synthetic ids: this repository is public.
const OWNER = "0c6f3d5a-0000-4000-8000-0000000000aa";
const OTHER = "0c6f3d5a-0000-4000-8000-0000000000cc";
const FAILED_TYPE = "proposal.approval_failed";

let client: PGlite;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

const pdb = () => holder.db as typeof import("@synap/database").db;
const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params);

beforeAll(async () => {
  client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One table per name: the schema exports some tables under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await client.exec(ddlFor(t));
  holder.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@example.test', 'human'), ($2, 'other@example.test', 'human')`,
    [OWNER, OTHER]
  );

  // ONE executor, doing what the test says: a provider that timed out, a
  // connection that is missing, or the write itself.
  proposalExecRegistry._reset();
  registerProposalExecutor({
    key: "entity/create",
    execute: async ({ proposal, userId }) => {
      holder.calls += 1;
      const next = holder.next.shift() ?? "ok";
      if (next === "timeout") {
        throw new TRPCError({
          code: "TIMEOUT",
          message: "Gmail did not answer in time.",
        });
      }
      if (next === "no_connection") {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "There is no Gmail connection yet.",
          }),
          { errorClass: "no_connection", providerRef: "gmail" }
        );
      }
      await pdb()
        .update(schema.proposals)
        .set({ status: "approved", reviewedBy: userId, reviewedAt: new Date() })
        .where(eq(schema.proposals.id, proposal.id));
      return { success: true };
    },
  });
}, 120_000);

beforeEach(() => {
  resetServerFaultBudget();
  holder.next = [];
  holder.calls = 0;
  holder.sends = [];
});

async function file(data: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, proposed_by_user_id, created_by, comments, revision_history)
     values ($1, null, 'entity', null, 'create', $2::jsonb, 'pending', $3, $3, '[]'::jsonb, '[]'::jsonb)`,
    [
      id,
      JSON.stringify({
        actsWithAccountOf: null,
        title: "Ada Lovelace",
        ...data,
      }),
      OWNER,
    ]
  );
  return id;
}

const reread = async (id: string) =>
  (await pdb().query.proposals.findFirst({
    where: (p, { eq: e }) => e(p.id, id),
  }))!;

/** A person clicks Approve, with a note. */
async function approve(id: string, comment = "Send it"): Promise<unknown> {
  return applyProposalApproval({
    proposal: await reread(id),
    userId: OWNER,
    input: { proposalId: id, comment },
    ctx: {} as ApplyArgs["ctx"],
  });
}

const rowOf = async (id: string) =>
  (
    await q<{
      status: string;
      data: Record<string, any>;
      comments: Array<Record<string, any>>;
    }>(`select status, data, comments from proposals where id = $1`, [id])
  ).rows[0]!;

const runsOf = async (id: string) =>
  (
    await q<{ data: Record<string, any>; source: string }>(
      `select data, source from events where subject_id = $1 and type = $2 order by timestamp`,
      [id, AUTO_APPLY_EVENT_TYPE]
    )
  ).rows;

const notices = async (id: string) =>
  (
    await q(
      `select user_id from notifications where type = $1 and source_id = $2`,
      [FAILED_TYPE, id]
    )
  ).rows;

/** The last job the pod queued, as the queue would deliver it. */
const lastSend = () => holder.sends[holder.sends.length - 1]!;

describe("A5: a temporary failure is retried by the pod", () => {
  it("is stamped as the pod's, retried at 1 min as the person, lands, and is never applied twice", async () => {
    const id = await file();
    holder.next = ["timeout"];
    await expect(approve(id)).rejects.toThrow();

    let row = await rowOf(id);
    expect(row.status).toBe("approval_failed");
    expect(row.data.failure.errorClass).toBe("transient");
    expect(row.data.failure.handling).toMatchObject({
      owner: "system",
      why: "retrying",
      attempt: 1,
      maxAttempts: 3,
    });
    // The person's approval, kept for the run without them.
    expect(row.data.autoApply).toMatchObject({
      approvedBy: OWNER,
      revision: 0,
      retries: 0,
      input: { comment: "Send it" },
    });
    // Out of the person's count while the pod holds it.
    expect(
      resolveProposalAttention({ status: row.status, data: row.data })
    ).toBe("notice");
    expect(
      failureHandlingView(
        { status: row.status, data: row.data },
        { locale: "en" }
      )
    ).toMatchObject({ state: "retrying", action: null });

    // ONE retry queued on the approve queue, a minute out.
    expect(holder.sends).toHaveLength(1);
    expect(lastSend()).toMatchObject({
      queue: "proposal-approve",
      data: {
        autoApply: {
          proposalId: id,
          errorId: row.data.failure.errorId,
          trigger: "retry",
        },
      },
      options: { startAfter: 60, retryLimit: 0 },
    });

    // The queue delivers it, twice at once: one apply.
    const payload = lastSend().data as Parameters<typeof runApprovalJob>[0];
    const outcomes = await Promise.all([
      runApprovalJob(payload),
      runApprovalJob(payload),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual([
      "skipped",
      "succeeded",
    ]);
    expect(holder.calls).toBe(2);
    row = await rowOf(id);
    expect(row.status).toBe("approved");
    // Applied with the person's own input: their note landed with it.
    expect(row.comments.map((c) => c.text)).toEqual(["Send it"]);

    // A late redelivery finds it applied: nothing runs.
    expect(await runApprovalJob(payload)).toEqual({ status: "skipped" });
    expect(holder.calls).toBe(2);

    // The trail: one run, by the pod.
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      source: "system",
      data: { trigger: "retry", outcome: "applied", retry: 1, of: 3 },
    });
  });

  it("after 3 failed retries it is the person's, with Try again, and they are told", async () => {
    const id = await file();
    holder.next = ["timeout", "timeout", "timeout", "timeout"];
    await expect(approve(id)).rejects.toThrow();

    const delays: number[] = [];
    for (let retry = 1; retry <= 3; retry++) {
      expect(holder.sends).toHaveLength(retry);
      delays.push(lastSend().options.startAfter);
      expect((await rowOf(id)).data.failure.handling).toMatchObject({
        owner: "system",
        attempt: retry,
      });
      expect(await runAutoApplyJob(lastSend().data.autoApply)).toEqual({
        status: "failed",
      });
    }
    // Backoff: 1 minute, 10 minutes, 1 hour.
    expect(delays).toEqual([60, 600, 3600]);
    // Nothing more is queued: the person has it.
    expect(holder.sends).toHaveLength(3);
    expect(holder.calls).toBe(4);

    const row = await rowOf(id);
    expect(row.status).toBe("approval_failed");
    expect(row.data.failure.handling).toMatchObject({
      owner: "person",
      why: "retries_done",
    });
    expect(row.data.autoApply.retries).toBe(3);
    expect(
      resolveProposalAttention({ status: row.status, data: row.data })
    ).toBe("decide");
    expect(
      failureHandlingView(
        { status: row.status, data: row.data },
        { locale: "en" }
      )
    ).toMatchObject({
      state: "needs_you",
      action: "try_again",
      note: "Tried 3 times on its own",
    });
    // Nobody watched the last one fail: the person is told, once.
    expect(await notices(id)).toHaveLength(1);
    // Every retry left its run.
    expect((await runsOf(id)).map((r) => r.data.retry)).toEqual([1, 2, 3]);
  });

  it("a send whose outcome is unknown (its claim kept) is never retried", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, created_by, reviewed_by, reviewed_at, external_dispatched_at, revision_history)
       values ($1, 'entity', 'create', $2::jsonb, 'approval_failed', $3, $3, now(), now(), '[]'::jsonb)`,
      [
        id,
        JSON.stringify({
          actsWithAccountOf: null,
          failure: { errorClass: "transient", errorId: randomUUID() },
        }),
        OWNER,
      ]
    );
    expect(await handBackFailedApproval(id)).toMatchObject({
      status: "stamped",
      handling: { owner: "person", why: "not_fixable" },
    });
    expect(holder.sends).toHaveLength(0);
  });

  it("a person's approval starts fresh: an approval record already in the request is dropped", async () => {
    const id = await file({
      autoApply: {
        revision: 0,
        approvedBy: OWNER,
        approvedAt: new Date().toISOString(),
        input: { comment: "Not what the person said" },
        runs: 0,
        retries: 3,
      },
    });
    holder.next = ["timeout"];
    await expect(approve(id, "What the person said")).rejects.toThrow();
    const row = await rowOf(id);
    expect(row.data.autoApply).toMatchObject({
      retries: 0,
      input: { comment: "What the person said" },
    });
    expect(row.data.failure.handling).toMatchObject({ owner: "system" });
  });
});

describe("A6: a request waiting on a connection applies once it is connected", () => {
  it("applies with no second approval, as the person who approved it", async () => {
    const id = await file();
    holder.next = ["no_connection"];
    await expect(approve(id)).rejects.toThrow();
    let row = await rowOf(id);
    expect(row.data.failure.handling).toMatchObject({
      owner: "person",
      why: "awaiting_connection",
      provider: "gmail",
    });
    expect(
      failureHandlingView(
        { status: row.status, data: row.data },
        { locale: "en" }
      )
    ).toMatchObject({
      action: "connect",
      note: "It goes ahead by itself once it is connected",
    });
    expect(holder.sends).toHaveLength(0);

    // Someone else connecting Gmail changes nothing.
    expect(
      await applyRequestsWaitingOnConnection({
        userId: OTHER,
        provider: "gmail",
      })
    ).toEqual({ queued: [] });

    // The person connects it.
    expect(
      await applyRequestsWaitingOnConnection({
        userId: OWNER,
        provider: "gmail",
      })
    ).toEqual({ queued: [id] });
    expect(lastSend().data).toEqual({
      autoApply: {
        proposalId: id,
        errorId: row.data.failure.errorId,
        trigger: "connection",
      },
    });
    expect(await runApprovalJob(lastSend().data as never)).toEqual({
      status: "succeeded",
    });
    row = await rowOf(id);
    expect(row.status).toBe("approved");
    expect(holder.calls).toBe(2);
    expect((await runsOf(id))[0]).toMatchObject({
      data: { trigger: "connection", outcome: "applied" },
    });
  });

  it("a capture member waiting on the connection applies the request too", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, created_by, reviewed_by, reviewed_at, revision_history)
       values ($1, 'entity', 'create', $2::jsonb, 'approval_failed', $3, $3, now(), '[]'::jsonb)`,
      [
        id,
        JSON.stringify({
          actsWithAccountOf: null,
          title: "Weekly digest",
          materialized: {
            opCount: 3,
            entityIds: [],
            failedOps: [
              {
                key: "send",
                opIndex: 2,
                errorClass: "no_connection",
                providerRef: "gmail",
                reason: "There is no Gmail connection yet.",
              },
            ],
          },
          failure: { errorClass: "kind_missing", errorId: "f-member" },
          autoApply: {
            revision: 0,
            approvedBy: OWNER,
            approvedAt: new Date().toISOString(),
            input: {},
            runs: 0,
            retries: 0,
          },
        }),
        OWNER,
      ]
    );
    expect(
      await applyRequestsWaitingOnConnection({
        userId: OWNER,
        provider: "gmail",
      })
    ).toEqual({ queued: [id] });
    expect(await runAutoApplyJob(lastSend().data.autoApply)).toEqual({
      status: "succeeded",
    });
    expect((await rowOf(id)).status).toBe("approved");
  });

  it("never when the approval expired or was revoked", async () => {
    const waiting = (over: { status?: string; approvedAt?: Date }) => {
      const id = randomUUID();
      return q(
        `insert into proposals (id, target_type, proposal_type, data, status, created_by, reviewed_by, reviewed_at, revision_history)
         values ($1, 'entity', 'create', $2::jsonb, $3, $4, $4, now(), '[]'::jsonb)`,
        [
          id,
          JSON.stringify({
            actsWithAccountOf: null,
            failure: {
              errorClass: "no_connection",
              providerRef: "gmail",
              errorId: randomUUID(),
            },
            autoApply: {
              revision: 0,
              approvedBy: OWNER,
              approvedAt: (over.approvedAt ?? new Date()).toISOString(),
              input: {},
              runs: 0,
              retries: 0,
            },
          }),
          over.status ?? "approval_failed",
          OWNER,
        ]
      ).then(() => id);
    };
    const expired = await waiting({
      approvedAt: new Date(Date.now() - 30 * 24 * 3_600_000),
    });
    const withdrawn = await waiting({ status: "withdrawn" });
    const rejected = await waiting({ status: "rejected" });
    const { queued } = await applyRequestsWaitingOnConnection({
      userId: OWNER,
      provider: "gmail",
    });
    expect(queued).not.toContain(expired);
    expect(queued).not.toContain(withdrawn);
    expect(queued).not.toContain(rejected);

    // And a run already queued for an expired approval applies nothing.
    const row = await rowOf(expired);
    expect(
      await runAutoApplyJob({
        proposalId: expired,
        errorId: row.data.failure.errorId,
        trigger: "connection",
      })
    ).toEqual({ status: "skipped" });
    expect(holder.calls).toBe(0);
    expect((await rowOf(expired)).status).toBe("approval_failed");
  });
});
