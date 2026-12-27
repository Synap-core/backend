/**
 * An UNVERIFIED pull request fact files a proposal; it does not act
 * (connected sources, wave 1 slice 2; decision bc17d17f). The runner is the
 * real `runDevLoopObservation` over the real sweeper, the real resolver and the
 * real session write door, against PGlite. A fact whose job carries
 * `trust: "asserted"` (a source with only a shared secret) completes and
 * withdraws nothing and files ONE "accept it?" proposal per fact (keyed on its
 * fact key, filed under an advisory lock); a keyed fact (or a job with no
 * stamp, the history) sweeps as before.
 *
 * Stubbed, and why: the governance gate verdict (granted, the input under
 * test of the sibling suite), the grading door, the room door, the event
 * fan-out, and the proposal INSERT's side doors (`createPendingProposal` writes
 * the row only: the door has its own tests; the dedupe under test reads the
 * row it wrote).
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
  perm: [] as Array<Record<string, unknown>>,
  notices: [] as Array<{ sessionId: string; content: string; key: string }>,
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
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
      h.perm.push(opts);
      return { granted: true };
    },
    // The row only: what a proposal stores, so the dedupe reads a real row.
    createPendingProposal: async (
      input: Record<string, unknown>,
      tx?: { execute: (q: unknown) => Promise<unknown> }
    ) => {
      const id = randomUUID();
      // Inside the filing transaction the insert goes through it (a single
      // connection would wait on the open transaction otherwise).
      const run = tx
        ? async (sql: string, params: unknown[]) =>
            tx.execute(
              (
                (await import("@synap/database")).drizzleSql as unknown as (
                  ...a: unknown[]
                ) => unknown
              )(
                Object.assign(sql.split(/\$\d+/), { raw: sql.split(/\$\d+/) }),
                ...params
              )
            )
        : (sql: string, params: unknown[]) => h.client!.query(sql, params);
      await run(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, session_id, created_at)
         values ($1, null, $2, $3, $4, $5::jsonb, 'pending', $6, $7, $8, now())`,
        [
          id,
          input.targetType,
          input.targetId,
          input.proposalType,
          JSON.stringify(input.data),
          input.createdBy,
          input.userId,
          input.sessionId ?? null,
        ]
      );
      return { id };
    },
    notifyProposalCreated: async () => undefined,
  };
});
vi.mock(
  "../../focus-sessions/evaluations/evaluate.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      evaluateSession: async () => ({
        status: "evaluated",
        results: [],
        resumed: false,
      }),
    };
  }
);
vi.mock("../../agent-dispatch/binding-call.js", () => ({
  postSessionNotice: async (
    sessionId: string,
    content: string,
    key: string,
    opts?: { onlyReplace?: boolean }
  ) => {
    // A rewrite-only call says nothing in a room with no earlier line.
    if (opts?.onlyReplace) return false;
    h.notices.push({ sessionId, content, key });
    return true;
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitSideEffects: async () => undefined };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logRequested: async () => undefined,
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  automations,
  events,
  focusSessions,
  lifecycleTransitionOutbox,
  proposals,
  waits,
} from "@synap/database";
import {
  OUTCOME_MET_REACTION_ID,
  registerReactionStateSource,
} from "@synap/jobs/utils/reactions.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { FIXES_FINDING_AUTOMATION as CARD } from "../../../../../jobs/src/workers/__fixtures__/fixes-finding-automation.js";
import { runDevLoopObservation } from "../run-observation.js";
import {
  proposeAcceptFact,
  retireAcceptFactProposals,
} from "../../observations/accept-unverified-fact.js";

const USER = "user-1";
const AGENT = "agent-ci";
const URL255 = "https://github.com/Synap-core/backend/pull/255";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seed(
  slots: unknown[],
  opts: { user?: string; criteria?: unknown[]; status?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, criteria, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Ship', $5, $3::jsonb, $4::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [
      id,
      opts.user ?? USER,
      JSON.stringify(slots),
      JSON.stringify(opts.criteria ?? []),
      opts.status ?? "active",
    ]
  );
  return id;
}

const stored = (id: string) =>
  q<{ expected_outputs: Array<Record<string, unknown>> }>(
    `select expected_outputs from focus_sessions where id = $1`,
    [id]
  ).then((r) => r.rows[0]!.expected_outputs);

const prSlot = (n: number) => ({
  kind: "pull_request",
  label: `PR backend #${n}`,
  key: `pr-backend-${n}`,
  ref: { url: `https://github.com/Synap-core/backend/pull/${n}` },
});

const merged = (over: Record<string, unknown> = {}) => ({
  repo: "Synap-core/backend",
  number: 255,
  url: URL255,
  base: "main",
  intoDefault: true,
  ...over,
});

const job = (
  eventType: string,
  trust: string | undefined,
  over: Record<string, unknown> = {}
) => ({
  eventType,
  data: merged(),
  userId: USER,
  producerAgentUserId: null,
  eventId: "ev-1",
  grant: null,
  ...(trust ? { trust } : {}),
  factKey: "dev.pr_merged:synap-core/backend#255@2026-12-21T10:00:00.000Z",
  ...over,
});

const FACT_KEY =
  "dev.pr_merged:synap-core/backend#255@2026-12-21T10:00:00.000Z";
const acceptProposals = () =>
  q<{
    id: string;
    status: string;
    target_type: string;
    proposal_type: string;
    data: Record<string, unknown>;
  }>(
    `select id, status, target_type, proposal_type, data from proposals where target_type = 'observation' order by created_at, id`
  ).then((r) => r.rows);

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(focusSessions as unknown as PgTable));
  await h.client!.exec(
    pgliteTableDdl(lifecycleTransitionOutbox as unknown as PgTable)
  );
  await h.client!.exec(pgliteTableDdl(events as unknown as PgTable));
  await h.client!.exec(pgliteTableDdl(proposals as unknown as PgTable));
  await h.client!.exec(pgliteTableDdl(waits as unknown as PgTable));
  await h.client!.exec(pgliteTableDdl(automations as unknown as PgTable));
}, 120_000);
afterAll(async () => {
  await h.client?.close();
});

beforeEach(async () => {
  // Each test starts with no session and no proposal: a leftover session that
  // names the same PR would be swept (or proposed) too.
  await q(`delete from proposals`);
  await q(`delete from focus_sessions`);
  await q(`delete from automations`);
  h.perm.length = 0;
  registerReactionStateSource(
    async () => new Map([[OUTCOME_MET_REACTION_ID, false]])
  );
});

describe("an asserted pr_merged files ONE accept proposal and completes nothing", () => {
  it("leaves the slot open, never reaches the governed door, and files one proposal naming the unverified source", async () => {
    const id = await seed([prSlot(255)]);
    const r = await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    expect(r).toMatchObject({
      status: "swept",
      outcomes: [{ sessionId: id, result: "proposed" }],
    });
    expect((await stored(id))[0]!.status ?? "pending").toBe("pending");
    expect(h.perm).toHaveLength(0);
    const rows = await acceptProposals();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("pending");
    expect(rows[0]!).toMatchObject({
      target_type: "observation",
      proposal_type: "observation.accept",
    });
    expect(rows[0]!.data).toMatchObject({
      source: "system",
      changeType: "accept",
      unverifiedFact: FACT_KEY,
      summary:
        "An unverified source says Synap-core/backend#255 merged: accept it?",
      observation: { type: "dev.pr_merged", data: { number: 255 } },
    });
    // The stamps the pod wrote are never re-recorded.
    expect(
      (rows[0]!.data.observation as { data: Record<string, unknown> }).data
    ).not.toHaveProperty("trust");
    expect(h.notices.at(-1)!.content).toMatch(/^An unverified source says/);
  });

  it("a closed-unmerged asserted fact files its own accept proposal and retires nothing", async () => {
    const id = await seed([prSlot(255)]);
    await runDevLoopObservation(
      job("dev.pr_closed", "asserted", { factKey: "dev.pr_closed:k1" })
    );
    expect((await stored(id))[0]!.status ?? "pending").toBe("pending");
    const rows = await acceptProposals();
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.data.summary)).toMatch(
      /closed without merging: accept it\?$/
    );
  });

  it("re-delivery, a retried job and a corroborating copy file no second proposal", async () => {
    await seed([prSlot(255), prSlot(256)]);
    await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    await runDevLoopObservation(
      job("dev.pr_merged", "asserted", { eventId: "ev-2" })
    );
    expect(await acceptProposals()).toHaveLength(1);
  });

  it("two deliveries racing file ONE proposal (the lock on the fact key)", async () => {
    await seed([prSlot(255)]);
    await Promise.all([
      runDevLoopObservation(job("dev.pr_merged", "asserted")),
      runDevLoopObservation(
        job("dev.pr_merged", "asserted", { eventId: "ev-2" })
      ),
    ]);
    expect(await acceptProposals()).toHaveLength(1);
  });

  it("five forged times for ONE PR file ONE proposal", async () => {
    await seed([prSlot(255)]);
    for (let i = 0; i < 5; i++) {
      await runDevLoopObservation(
        job("dev.pr_merged", "asserted", {
          factKey: `dev.pr_merged:synap-core/backend#255@2026-12-21T10:0${i}:00.000Z`,
          eventId: `e-forged-${i}`,
        })
      );
    }
    expect(await acceptProposals()).toHaveLength(1);
  });

  it("keyless and sha-keyed facts for ONE hold file ONE proposal (dedupe on the hold ref)", async () => {
    const ask = (
      eventId: string,
      type: string,
      factKey: string | null,
      holdTarget: string
    ) =>
      proposeAcceptFact({
        userId: USER,
        eventId,
        factKey,
        holdTarget,
        fact: {
          type,
          subjectRef: "r",
          subjectType: "observation",
          data: {},
          occurredAt: null,
          workspaceId: null,
        },
        title: "t",
        reasoning: "r",
      });
    // A snapshot has no key: each post is its own `event:<id>`.
    const first = await ask("s1", "dev.repo_snapshot", null, "main:o/r");
    const second = await ask("s2", "dev.repo_snapshot", null, "main:o/r");
    expect(second).toMatchObject({
      proposalId: first.proposalId,
      created: false,
    });
    // A CI run's key carries a sha: new key per run, same job hold.
    const ci1 = await ask(
      "c1",
      "dev.ci_finished",
      "dev.ci_finished:o/r@aaa",
      "job:x"
    );
    const ci2 = await ask(
      "c2",
      "dev.ci_finished",
      "dev.ci_finished:o/r@bbb",
      "job:x"
    );
    expect(ci2).toMatchObject({ proposalId: ci1.proposalId, created: false });
    expect(await acceptProposals()).toHaveLength(2);
  });

  it("a fact about ANOTHER PR files its own proposal", async () => {
    await seed([prSlot(255), prSlot(256)]);
    await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    await runDevLoopObservation(
      job("dev.pr_merged", "asserted", {
        factKey:
          "dev.pr_merged:synap-core/backend#256@2026-12-21T10:00:00.000Z",
        eventId: "e3",
        data: merged({
          number: 256,
          url: "https://github.com/Synap-core/backend/pull/256",
        }),
      })
    );
    expect(await acceptProposals()).toHaveLength(2);
  });

  it("a merge into a feature branch files nothing, as the sweep delivers nothing", async () => {
    await seed([prSlot(255)]);
    const r = await runDevLoopObservation(
      job("dev.pr_merged", "asserted", {
        data: merged({ intoDefault: false, base: "feat/x" }),
      })
    );
    expect(r).toMatchObject({
      outcomes: [{ result: "not_default_base" }],
    });
    expect(await acceptProposals()).toHaveLength(0);
  });

  it("a fact no slot and no hold waits on files nothing", async () => {
    await seed([]);
    await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    expect(await acceptProposals()).toHaveLength(0);
  });

  it("the person's automation that would move the records a merged body names files ONE proposal, and moves nothing (finding 56960c4a)", async () => {
    await seed([]);
    await q(
      `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, state)
       values ($1, $2, null, $3, 'active', 'event', $4::jsonb, $5::jsonb, $6::jsonb)`,
      [
        randomUUID(),
        CARD.name,
        USER,
        JSON.stringify(CARD.triggerConfig),
        JSON.stringify(CARD.flowDefinition),
        JSON.stringify(CARD.state),
      ]
    );
    await runDevLoopObservation(
      job("dev.pr_merged", "asserted", {
        data: merged({ body: "Fixes-finding: 630ff4f7" }),
      })
    );
    const filed = await acceptProposals();
    expect(filed).toHaveLength(1);
    expect(JSON.stringify(filed[0]!.data)).toContain(CARD.name);

    // A body that names nothing asks nothing.
    await q(`delete from proposals`);
    await runDevLoopObservation(
      job("dev.pr_merged", "asserted", {
        data: merged({ body: "No finding named." }),
        factKey:
          "dev.pr_merged:synap-core/backend#255@2026-12-21T11:00:00.000Z",
        eventId: "ev-2",
      })
    );
    expect(await acceptProposals()).toHaveLength(0);
  });

  it("a level the pod does not know is unverified too (fails closed)", async () => {
    const id = await seed([prSlot(255)]);
    await runDevLoopObservation(job("dev.pr_merged", "somebody-else"));
    expect((await stored(id))[0]!.status ?? "pending").toBe("pending");
    expect(await acceptProposals()).toHaveLength(1);
  });
});

describe("a keyed or system fact acts as before", () => {
  it.each([["keyed"], ["system"], [undefined]])(
    "trust %s completes the outcome through the governed door and files no proposal",
    async (trust) => {
      const id = await seed([prSlot(255)]);
      const r = await runDevLoopObservation(
        job("dev.pr_merged", trust, { producerAgentUserId: AGENT })
      );
      expect(r).toMatchObject({
        outcomes: [{ sessionId: id, result: "completed" }],
      });
      expect((await stored(id))[0]!.status).toBe("done");
      expect(await acceptProposals()).toHaveLength(0);
    }
  );
});

describe("a keyed copy settles the fact first", () => {
  it("withdraws the pending accept proposal: no stale question", async () => {
    await seed([prSlot(255)]);
    await runDevLoopObservation(job("dev.pr_merged", "asserted"));
    expect((await acceptProposals())[0]!.status).toBe("pending");
    // Another fact's key leaves it alone.
    expect(
      await retireAcceptFactProposals({ userId: USER, factKey: "unrelated" })
    ).toEqual([]);
    // Another person's keyed copy leaves it alone.
    expect(
      await retireAcceptFactProposals({ userId: "user-2", factKey: FACT_KEY })
    ).toEqual([]);
    const ended = await retireAcceptFactProposals({
      userId: USER,
      factKey: FACT_KEY,
    });
    expect(ended).toHaveLength(1);
    const [row] = await acceptProposals();
    expect(row!.status).toBe("withdrawn");
    expect(row!.data.ended).toMatchObject({ reason: "record_landed" });
    // The proposal being approved right now is never withdrawn by its own write.
    await runDevLoopObservation(
      job("dev.pr_merged", "asserted", { factKey: "k2", eventId: "e9" })
    );
    const [, second] = await acceptProposals();
    expect(
      await retireAcceptFactProposals({
        userId: USER,
        factKey: "k2",
        exceptProposalId: second!.id,
      })
    ).toEqual([]);
  });
});
