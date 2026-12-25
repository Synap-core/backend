/**
 * CLEANUP PACK v3 on a real Postgres (PGlite) — pod health W2, lane A:
 *
 *  - the action REGISTRY at approval: a registered handler's item is measured
 *    again and applied, its `materialized` stored by ref; a drifted item is
 *    refused; a v3 action with no handler is refused, never a silent no-op;
 *  - per-item UNDO (`revertCleanupPackItem`): reverts from the stored state,
 *    refuses what was not applied, has no undo, or was already undone;
 *  - the agent's FILING DOOR (`proposeCleanupPack`): owner/admin only (an
 *    agent acting for one), every item re-measured server-side (the scan's own
 *    rules for the v2 actions, a test-only handler for a v3 one), suppressed
 *    refs reported, caps counted, one pack per call, supersede of its own;
 *  - `accepted` ("keep it as it is") silences an item with no expiry.
 *
 * Stubbed, and why (the same as `pod-hygiene.pglite.test.ts`):
 * `insertPendingProposal` (it binds @synap/database's own client; stubbed to
 * the same INSERT on PGlite), `isPodAdmin` (a flag per user),
 * `completeFocusSession` and `automationsRouter` (their own suites), and the
 * fan-out (events, notifications, blob discard).
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
  closeCalls: [] as Array<{ sessionId: string; userId: string }>,
  archiveCalls: [] as Array<{ id: string; userId: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pdb = drizzle(client, {
    schema: {
      proposals: actual.proposals as never,
      profiles: actual.profiles as never,
      automations: actual.automations as never,
      focusSessions: actual.focusSessions as never,
    },
  });
  return {
    ...actual,
    db: pdb,
    insertPendingProposal: async (input: {
      workspaceId: string | null;
      targetType: string;
      targetId: string;
      proposalType: string;
      data: Record<string, unknown>;
      createdBy: string | null;
      proposedByUserId?: string | null;
      subjectUserId?: string | null;
      agentUserId?: string | null;
      sessionId?: string | null;
    }) => {
      const id = randomUUID();
      const { rows } = await client.query(
        `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data,
           created_by, proposed_by_user_id, subject_user_id, agent_user_id, session_id, created_at, updated_at)
         values ($1, 'pending', $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, now(), now()) returning *`,
        [
          id,
          input.workspaceId,
          input.targetType,
          input.targetId,
          input.proposalType,
          JSON.stringify(input.data),
          input.createdBy,
          input.proposedByUserId ?? null,
          input.subjectUserId ?? null,
          input.agentUserId ?? null,
          input.sessionId ?? null,
        ]
      );
      return { proposal: { ...(rows[0] as object), id }, deduped: false };
    },
  };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({ markProposalNotificationsActioned: vi.fn() })
);
vi.mock(
  "../../../utils/store-entity-source-blob.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    discardProposalSourceBlob: vi.fn(async () => undefined),
  })
);
vi.mock("../../focus-sessions/complete-session.js", () => ({
  completeFocusSession: vi.fn(
    async (p: { sessionId: string; userId: string }) => {
      h.closeCalls.push({ sessionId: p.sessionId, userId: p.userId });
      await h.client!.query(
        `update focus_sessions set status = 'closed', updated_at = now() where id = $1`,
        [p.sessionId]
      );
      return { session: { id: p.sessionId, status: "closed" } };
    }
  ),
}));
vi.mock("../../../routers/automations.js", () => ({
  automationsRouter: {
    createCaller: (ctx: { userId: string }) => ({
      archive: async ({ id }: { id: string }) => {
        h.archiveCalls.push({ id, userId: ctx.userId });
        return { status: "archived" };
      },
    }),
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  proposals,
  profiles,
  entities,
  entityFacets,
  views,
  automations,
  automationRuns,
  profileRelations,
  focusSessions,
  users,
  workspaces,
  workspaceMembers,
  relationDefs,
  spaceAccess,
  lifecycleTransitionOutbox,
  eventOutbox,
} from "@synap/database";
import {
  cleanupItemQualifier,
  stableItemRef,
  MAX_ITEMS_PER_ACTION,
  type CleanupActionParams,
} from "@synap-core/types/pod-hygiene";
import { proposeCleanupPack } from "../propose-pack.js";
import { BUILTIN_VERBS } from "../../capabilities/builtin-verbs.js";
import { revertCleanupPackItem } from "../revert-item.js";
import { acceptedItemRefs, fileCleanupPacks } from "../cleanup-pack.js";
import {
  getCleanupAction,
  registerCleanupAction,
  unregisterCleanupAction,
  type CleanupActionHandler,
} from "../actions/index.js";
import { registerPodHygieneExecutors } from "../../../routers/proposals/executors/pod-hygiene.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";

const A = "user-a"; // pod admin
const M = "user-m"; // a plain member
const AGENT = "agent-a"; // made by A
const NOW = new Date("2026-09-14T00:00:00Z");
const OLD = "2026-07-01T00:00:00Z";
const RUN = "99999999-9999-4999-8999-999999999999";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = t.endsWith("[]") && !base.endsWith("[]") ? `${base}[]` : base;
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function staleSession(owner: string, updatedAt = OLD): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata, created_at, updated_at)
     values ($1, $2, 'old work', 'stale', '{}'::jsonb, $3, $3)`,
    [id, owner, updatedAt]
  );
  return id;
}

async function neverRunAutomation(owner: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, created_by, workspace_id, status, trigger_type, run_count, trigger_config, created_at, updated_at)
     values ($1, 'Generate report', $2, null, 'active', 'event', 0, '{}'::jsonb, $3, now())`,
    [id, owner, OLD]
  );
  return id;
}

type Row = Record<string, any>;
async function row(id: string): Promise<Row> {
  return (await q<Row>(`select * from proposals where id = $1`, [id])).rows[0]!;
}

async function approve(proposalId: string, approver: string) {
  const r = await row(proposalId);
  const proposal = {
    id: r.id,
    targetType: r.target_type,
    targetId: r.target_id,
    proposalType: r.proposal_type,
    workspaceId: r.workspace_id ?? null,
    sessionId: null,
    projectId: null,
    agentUserId: r.agent_user_id ?? null,
    createdBy: r.created_by,
    subjectUserId: r.subject_user_id ?? null,
    sourceMessageId: null,
    data: r.data,
  };
  const executor = proposalExecRegistry.resolveExact(
    `${proposal.targetType}/${proposal.proposalType}`
  );
  if (!executor) throw new Error("executor not registered");
  return executor.execute({
    proposal,
    payload: null,
    userId: approver,
    input: { proposalId },
    ctx: {} as never,
    deps: {
      db: null,
      emitProposalReviewed: vi.fn(),
      reportProposalOutcome: vi.fn(),
      stampProjectMembership: vi.fn(),
      resolveMessagingAccountForPlatform: vi.fn(),
    } as never,
  });
}

async function revert(proposalId: string, ref: string, userId = A) {
  const r = await row(proposalId);
  return revertCleanupPackItem({
    proposal: {
      id: r.id,
      status: r.status,
      targetType: r.target_type,
      proposalType: r.proposal_type,
      subjectUserId: r.subject_user_id ?? null,
      data: r.data,
    },
    ref,
    userId,
  });
}

// ── A test-only handler for a v3 action ──────────────────────────────────────

/** The "records" the handler measures: id → name + updatedAt. */
const records = new Map<string, { name: string; updatedAt: string }>();
const calls = {
  apply: [] as Array<{ ref: string; ctx: unknown }>,
  revert: [] as Array<{ ref: string; materialized: unknown }>,
  revertThrows: false,
};

const mergeHandler: CleanupActionHandler<"merge_entities"> = {
  action: "merge_entities",
  async inspect({ subjectId, params }) {
    const loser = records.get(subjectId);
    const winner = records.get(params.winnerId);
    if (!loser || !winner) return { ok: false, reason: "No such record" };
    return {
      ok: true,
      subjectName: loser.name,
      evidence: {
        createdAt: OLD,
        lastActivityAt: null,
        facts: [{ key: "sameEmail", value: 1 }],
      },
      snapshot: { updatedAt: loser.updatedAt },
      params: { winnerId: params.winnerId, winnerName: winner.name },
    };
  },
  async apply(item, ctx) {
    calls.apply.push({ ref: item.ref, ctx });
    return {
      materialized: {
        loserId: item.subject.id,
        winnerId: item.params.winnerId,
      },
    };
  },
  async revert(item, materialized) {
    if (calls.revertThrows) throw new Error("The winner is gone");
    calls.revert.push({ ref: item.ref, materialized });
    // Long enough that a concurrent undo overlaps this one.
    await new Promise((r) => setTimeout(r, 30));
  },
};

/** A handler whose read FAILS: an unknown, never a "no". */
const brokenReadHandler: CleanupActionHandler<"merge_playbooks"> = {
  action: "merge_playbooks",
  async inspect() {
    throw new Error("connection reset");
  },
  async apply() {
    throw new Error("never reached");
  },
};

/** A test-only `humanApprovalOnly` handler (lane C's widen sets the flag). */
const personOnlyHandler: CleanupActionHandler<"retire_agent"> = {
  action: "retire_agent",
  humanApprovalOnly: true,
  async inspect({ subjectId }) {
    return {
      ok: true,
      subjectName: `Agent ${subjectId}`,
      evidence: { createdAt: OLD, lastActivityAt: null },
      snapshot: { updatedAt: OLD },
      params: {},
    };
  },
  async apply(item, ctx) {
    calls.apply.push({ ref: item.ref, ctx });
  },
};

const analysis = { verdict: "evidence" as const, claim: "Same email" };
const merge = (loser: string, winner = "w") => ({
  action: "merge_entities" as const,
  subjectId: loser,
  params: { winnerId: winner },
  analysis,
});
const M_REF = (loser: string) => stableItemRef("merge_entities", loser);
/** The test-only handlers of this file, by the action each stands in for. */
const TEST_HANDLERS = [
  mergeHandler,
  brokenReadHandler,
  personOnlyHandler,
] as unknown as CleanupActionHandler[];
/** The real handlers they step aside (restored after the file). */
const realHandlers: CleanupActionHandler[] = [];

beforeAll(async () => {
  for (const t of [
    lifecycleTransitionOutbox,
    eventOutbox,
    proposals,
    profiles,
    entities,
    entityFacets,
    views,
    automations,
    automationRuns,
    profileRelations,
    focusSessions,
    users,
    workspaces,
    workspaceMembers,
    relationDefs,
    spaceAccess,
  ]) {
    await h.client!.exec(ddlFor(t as PgTable));
  }
  registerPodHygieneExecutors();
  // The registry's own behaviour is pinned with test-only handlers: each real
  // handler of the same action (tested in its own suite) steps aside for
  // this file, and is put back after it.
  for (const handler of TEST_HANDLERS) {
    const real = getCleanupAction(handler.action);
    if (real) realHandlers.push(real);
    unregisterCleanupAction(handler.action);
    registerCleanupAction(handler);
  }
});

afterAll(() => {
  for (const handler of TEST_HANDLERS) {
    unregisterCleanupAction(handler.action);
  }
  for (const real of realHandlers) registerCleanupAction(real);
});

beforeEach(async () => {
  for (const t of [
    "proposals",
    "profiles",
    "entities",
    "automations",
    "automation_runs",
    "focus_sessions",
    "users",
    "workspaces",
  ]) {
    await q(`delete from ${t}`);
  }
  h.admins = new Set([A]);
  h.closeCalls.length = 0;
  h.archiveCalls.length = 0;
  calls.apply.length = 0;
  calls.revert.length = 0;
  calls.revertThrows = false;
  records.clear();
  records.set("w", { name: "Acme Corp", updatedAt: OLD });
  records.set("e1", { name: "Acme Inc", updatedAt: OLD });
  await q(
    `insert into users (id, user_type, created_by_user_id) values ($1, 'human', null), ($2, 'human', null), ($3, 'agent', $1)`,
    [A, M, AGENT]
  );
});

describe("the filing door (pod_hygiene.propose_pack)", () => {
  it("refuses a plain member, and an agent nobody made: nothing is filed", async () => {
    await expect(
      proposeCleanupPack({
        callerUserId: M,
        agentUserId: null,
        sessionId: null,
        items: [merge("e1")],
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await q(`insert into users (id, user_type) values ('orphan', 'agent')`);
    await expect(
      proposeCleanupPack({
        callerUserId: "orphan",
        agentUserId: "orphan",
        sessionId: null,
        items: [merge("e1")],
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await q(`select id from proposals`)).rows).toHaveLength(0);
  });

  it("an agent acting for an admin files ONE pending pack for that person, every item measured by the pod", async () => {
    const stale = await staleSession(A);
    await q(`update focus_sessions set title = 'Weekly sync' where id = $1`, [
      stale,
    ]);
    const active = await staleSession(A, "2026-09-10T00:00:00Z");
    const foreign = await staleSession(M);
    const auto = await neverRunAutomation(A);

    const out = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      // The run's own session (the server's context): the caller names none.
      sessionId: null,
      contextSessionId: RUN,
      items: [
        { action: "close_session", subjectId: stale, analysis },
        { action: "close_session", subjectId: active, analysis },
        { action: "close_session", subjectId: foreign, analysis },
        { action: "archive_automation", subjectId: auto, analysis },
        merge("e1"),
        merge("missing"),
      ],
      now: NOW,
    });

    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    expect(out.filed).toBe(3);
    expect(out.refused.map((r) => r.ref).sort()).toEqual(
      [
        stableItemRef("close_session", active),
        stableItemRef("close_session", foreign),
        M_REF("missing"),
      ].sort()
    );
    expect(out.refused.find((r) => r.ref === M_REF("missing"))!.reason).toBe(
      "No such record"
    );

    const pack = await row(out.proposalId);
    expect(pack).toMatchObject({
      status: "pending",
      target_type: "pod_hygiene",
      proposal_type: "cleanup_pack",
      subject_user_id: A,
      agent_user_id: AGENT,
      proposed_by_user_id: null,
      session_id: RUN,
    });
    expect(pack.data).toMatchObject({
      schema: 3,
      origin: "analysis",
      filedBy: { agentUserId: AGENT, sessionId: RUN },
    });
    const items = pack.data.items as Array<Record<string, any>>;
    const session = items.find((i) => i.action === "close_session")!;
    // Name and evidence are the pod's, never the caller's.
    expect(session.subject.name).toBe("Weekly sync");
    expect(session.origin).toBe("analysis");
    expect(session.analysis).toEqual(analysis);
    expect(session.params).toBeUndefined();
    const m = items.find((i) => i.action === "merge_entities")!;
    expect(m.params).toEqual({ winnerId: "w", winnerName: "Acme Corp" });
    expect(m.evidence.facts).toEqual([{ key: "sameEmail", value: 1 }]);
    // Filing applies nothing.
    expect(h.closeCalls).toHaveLength(0);
    expect(calls.apply).toHaveLength(0);
  });

  it("refuses an action this pod cannot apply yet, and a qualifier that does not match its params", async () => {
    const params: CleanupActionParams["add_link"] = {
      relationType: "works_at",
      targetId: "c1",
      targetName: "Acme",
    };
    // An action with no handler: add_link's real one steps aside here.
    const realLink = getCleanupAction("add_link");
    unregisterCleanupAction("add_link");
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [
        { action: "add_link", subjectId: "p1", params, analysis },
        {
          action: "merge_entities",
          subjectId: "e1",
          qualifier: "nope",
          params: { winnerId: "w" },
          analysis,
        },
      ],
      now: NOW,
    }).finally(() => {
      if (realLink) registerCleanupAction(realLink);
    });
    expect(out).toEqual({
      status: "nothing_to_file",
      suppressed: [],
      failed: [],
      refused: [
        {
          ref: stableItemRef(
            "add_link",
            "p1",
            cleanupItemQualifier("add_link", params)
          ),
          reason: "This pod cannot apply this action yet",
        },
        {
          ref: M_REF("e1"),
          reason: expect.stringContaining("derived from its params"),
        },
      ],
    });
  });

  it("drops a ref open in ANY pack (the cron's too) or accepted, and reports why", async () => {
    const stale = await staleSession(A);
    await fileCleanupPacks(NOW); // the cron's pack now holds `stale`
    // An old, decided analysis pack where the person kept e1 "as it is".
    await q(
      `insert into proposals (id, status, target_type, target_id, proposal_type, data, subject_user_id, created_at, updated_at, reviewed_at)
       values ($1, 'approved', 'pod_hygiene', $2, 'cleanup_pack', $3::jsonb, $2, '2025-01-01', '2025-01-01', '2025-01-02')`,
      [
        randomUUID(),
        A,
        JSON.stringify({
          schema: 3,
          origin: "analysis",
          items: [
            {
              ref: M_REF("e1"),
              action: "merge_entities",
              subject: { kind: "entity", id: "e1", name: "Acme Inc" },
              evidence: { createdAt: OLD, lastActivityAt: null },
              reversible: false,
              risk: "low",
              snapshot: { updatedAt: OLD },
              params: { winnerId: "w", winnerName: "Acme Corp" },
              origin: "analysis",
              analysis,
            },
          ],
          dispositions: {
            [M_REF("e1")]: { status: "reject", reasonCode: "accepted" },
          },
        }),
      ]
    );

    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [
        { action: "close_session", subjectId: stale, analysis },
        merge("e1"),
      ],
      now: NOW,
    });
    expect(out).toEqual({
      status: "nothing_to_file",
      refused: [],
      failed: [],
      suppressed: [
        { ref: stableItemRef("close_session", stale), reason: "open" },
        { ref: M_REF("e1"), reason: "kept" },
      ],
    });
    expect([...(await acceptedItemRefs({ ownerUserId: A }))]).toEqual([
      M_REF("e1"),
    ]);
  });

  /** A session of `owner` in `status`, quiet since `at`, owing one ask per key. */
  async function sessionOwing(
    owner: string,
    status: string,
    at: string,
    keys: readonly string[]
  ): Promise<string> {
    const id = randomUUID();
    const slots = keys.map((key) => ({
      key,
      label: `Answer ${key}`,
      owner: "human",
      status: "pending",
      owedSince: "2026-08-01T00:00:00Z",
    }));
    await q(
      `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, metadata, created_at, updated_at)
       values ($1, $2, 'g', 'Brand refresh', $3, $4::jsonb, '{}'::jsonb, $5, $5)`,
      [id, owner, status, JSON.stringify(slots), at]
    );
    return id;
  }
  const askOn = (sessionId: string, key: string) => ({
    action: "withdraw_ask" as const,
    subjectId: sessionId,
    qualifier: key,
    analysis,
  });

  it("files a withdraw_ask on a STALE session as on an ended one; a running or freshly quiet session is refused by name (Q8)", async () => {
    const stale = await sessionOwing(A, "stale", OLD, ["logo"]);
    const closed = await sessionOwing(A, "closed", OLD, ["logo"]);
    const running = await sessionOwing(A, "active", OLD, ["logo"]);
    const fresh = await sessionOwing(A, "stale", "2026-09-12T00:00:00Z", [
      "logo",
    ]);

    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [
        askOn(stale, "logo"),
        askOn(closed, "logo"),
        askOn(running, "logo"),
        askOn(fresh, "logo"),
      ],
      now: NOW,
    });

    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    expect(out.filed).toBe(2);
    expect(out.refused).toEqual([
      {
        ref: stableItemRef("withdraw_ask", running, "logo"),
        reason: "Its session has not ended or gone idle",
      },
      {
        ref: stableItemRef("withdraw_ask", fresh, "logo"),
        reason: "Its session was active less than 7 days ago",
      },
    ]);
    const items = (await row(out.proposalId)).data.items as Array<{
      ref: string;
    }>;
    expect(items.map((i) => i.ref).sort()).toEqual(
      [
        stableItemRef("withdraw_ask", stale, "logo"),
        stableItemRef("withdraw_ask", closed, "logo"),
      ].sort()
    );
  });

  it("one filing carries a backlog: 100 asks land in ONE pack, none cut (Q8)", async () => {
    const keys = Array.from({ length: 34 }, (_, i) => `k${i}`);
    // Ended sessions, so this guards the ask budget alone, not the stale rule.
    const sessions = await Promise.all(
      [0, 1, 2].map(() => sessionOwing(A, "closed", OLD, keys))
    );
    // 102 owed; the agent door takes at most 100 candidates per call.
    const asks = sessions
      .flatMap((s) => keys.map((k) => askOn(s, k)))
      .slice(0, 100);
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: asks,
      now: NOW,
    });
    expect(out).toMatchObject({ status: "proposed", filed: 100 });
    if (out.status !== "proposed") return;
    expect(out.truncated).toEqual({});
  });

  it("caps like the cron's pack and counts every cut", async () => {
    const many = Array.from({ length: MAX_ITEMS_PER_ACTION + 3 }, (_, i) => {
      records.set(`e${i + 10}`, { name: `Dup ${i}`, updatedAt: OLD });
      return merge(`e${i + 10}`);
    });
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: many,
      now: NOW,
    });
    expect(out).toMatchObject({
      status: "proposed",
      filed: MAX_ITEMS_PER_ACTION,
      truncated: { merge_entities: 3 },
    });
    if (out.status !== "proposed") return;
    // The three cut are the LAST three the agent named, and it is told which.
    expect(out.cutRefs).toEqual(
      many.slice(MAX_ITEMS_PER_ACTION).map((m) => M_REF(m.subjectId))
    );
  });

  it("supersedes ITS OWN undecided analysis pack past the window; the cron never touches an analysis pack", async () => {
    const first = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      sessionId: null,
      items: [merge("e1")],
      now: NOW,
    });
    if (first.status !== "proposed") throw new Error("not filed");
    await q(`update proposals set created_at = $2 where id = $1`, [
      first.proposalId,
      "2026-08-01T00:00:00Z",
    ]);
    // The cron does not recall an agent's pack, however old.
    await fileCleanupPacks(NOW);
    expect((await row(first.proposalId)).status).toBe("pending");

    records.set("e2", { name: "Acme Ltd", updatedAt: OLD });
    const second = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      sessionId: null,
      items: [merge("e2")],
      now: NOW,
    });
    expect(second).toMatchObject({
      status: "proposed",
      superseded: [first.proposalId],
    });
    const old = await row(first.proposalId);
    expect(old.status).toBe("withdrawn");
    expect(old.data.supersededBy).toBe(
      (second as { proposalId: string }).proposalId
    );
  });
});

describe("approval through the registry", () => {
  async function filedMerge(): Promise<string> {
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [merge("e1")],
      now: NOW,
    });
    if (out.status !== "proposed") throw new Error("not filed");
    return out.proposalId;
  }

  it("measures a handled item again, applies it as the owner, and stores what it did by ref", async () => {
    const id = await filedMerge();
    await approve(id, A);
    expect(calls.apply).toEqual([
      {
        ref: M_REF("e1"),
        ctx: { ownerUserId: A, approverUserId: A, packId: id },
      },
    ]);
    const r = await row(id);
    expect(r.status).toBe("approved");
    expect(r.data.outcomes[M_REF("e1")].outcome).toBe("applied");
    expect(r.data.materialized.byItem[M_REF("e1")]).toEqual({
      loserId: "e1",
      winnerId: "w",
    });
  });

  it("refuses an item that changed since it was proposed, and never applies it", async () => {
    const id = await filedMerge();
    records.set("e1", { name: "Acme Inc", updatedAt: "2026-09-13T00:00:00Z" });
    await approve(id, A);
    expect(calls.apply).toHaveLength(0);
    expect((await row(id)).data.outcomes[M_REF("e1")]).toMatchObject({
      outcome: "refused",
      reason: "Changed since it was proposed",
    });
  });

  it("refuses a v3 action with no handler instead of a silent no-op", async () => {
    const params = {
      relationType: "works_at",
      targetId: "c1",
      targetName: "Acme",
    };
    const ref = stableItemRef(
      "add_link",
      "p1",
      cleanupItemQualifier("add_link", params)
    );
    const id = randomUUID();
    await q(
      `insert into proposals (id, status, target_type, target_id, proposal_type, data, subject_user_id, created_at, updated_at)
       values ($1, 'pending', 'pod_hygiene', $2, 'cleanup_pack', $3::jsonb, $2, now(), now())`,
      [
        id,
        A,
        JSON.stringify({
          schema: 3,
          origin: "analysis",
          sourceId: A,
          items: [
            {
              ref,
              action: "add_link",
              subject: { kind: "entity", id: "p1", name: "Ada" },
              evidence: { createdAt: OLD, lastActivityAt: null },
              reversible: false,
              risk: "low",
              snapshot: { updatedAt: OLD },
              params,
              origin: "analysis",
              analysis,
            },
          ],
        }),
      ]
    );
    // An action with no handler: add_link's real one steps aside here.
    const realLink = getCleanupAction("add_link");
    unregisterCleanupAction("add_link");
    const result = await approve(id, A).finally(() => {
      if (realLink) registerCleanupAction(realLink);
    });
    expect((await row(id)).data.outcomes[ref]).toMatchObject({
      outcome: "refused",
      reason: expect.stringContaining("cannot apply"),
    });
    expect(result.effect).toMatchObject({ applied: "none" });
  });
});

describe("per-item undo (revertCleanupPackItem)", () => {
  async function appliedPack(): Promise<string> {
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [merge("e1")],
      now: NOW,
    });
    if (out.status !== "proposed") throw new Error("not filed");
    await approve(out.proposalId, A);
    return out.proposalId;
  }

  it("undoes one applied item from what its apply stored, once", async () => {
    const id = await appliedPack();
    const done = await revert(id, M_REF("e1"));
    expect(done).toMatchObject({ outcome: "reverted", ref: M_REF("e1") });
    expect(calls.revert).toEqual([
      { ref: M_REF("e1"), materialized: { loserId: "e1", winnerId: "w" } },
    ]);
    const r = await row(id);
    expect(r.status).toBe("approved");
    expect(r.data.outcomes[M_REF("e1")]).toMatchObject({
      outcome: "reverted",
      revertedBy: A,
    });
    await expect(revert(id, M_REF("e1"))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(calls.revert).toHaveLength(1);
  });

  it("a refused undo leaves the item applied", async () => {
    const id = await appliedPack();
    calls.revertThrows = true;
    await expect(revert(id, M_REF("e1"))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("The winner is gone"),
    });
    expect((await row(id)).data.outcomes[M_REF("e1")].outcome).toBe("applied");
  });

  it("refuses an item that was not applied, an action with no undo, and a pack that is not approved", async () => {
    // Not applied: the reviewer left it out.
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [merge("e1")],
      now: NOW,
    });
    if (out.status !== "proposed") throw new Error("not filed");
    await expect(revert(out.proposalId, M_REF("e1"))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("not applied"),
    });
    await q(
      `update proposals set data = jsonb_set(data, '{dispositions}', $2::jsonb) where id = $1`,
      [out.proposalId, JSON.stringify({ [M_REF("e1")]: { status: "reject" } })]
    );
    await approve(out.proposalId, A);
    await expect(revert(out.proposalId, M_REF("e1"))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("not applied"),
    });

    // No undo: a v2 action applied by the switch.
    const stale = await staleSession(A);
    const sOut = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [{ action: "close_session", subjectId: stale, analysis }],
      now: NOW,
    });
    if (sOut.status !== "proposed") throw new Error("not filed");
    await approve(sOut.proposalId, A);
    expect(h.closeCalls).toEqual([{ sessionId: stale, userId: A }]);
    await expect(
      revert(sOut.proposalId, stableItemRef("close_session", stale))
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "This item cannot be undone.",
    });
  });
});

// ── Review round 1 (lead, wave W2) ───────────────────────────────────────────

describe("a read that fails is not a refusal", () => {
  const brokenRef = (id: string) => stableItemRef("merge_playbooks", id);
  const broken = (id: string) => ({
    action: "merge_playbooks" as const,
    subjectId: id,
    params: { keepPlaybookId: "k" },
    analysis,
  });

  it("nothing measured: `inspect_failed`, the failure apart from the refusals", async () => {
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [broken("p1"), merge("missing")],
      now: NOW,
    });
    expect(out).toEqual({
      status: "inspect_failed",
      failed: [{ ref: brokenRef("p1"), reason: "It could not be measured" }],
      refused: [{ ref: M_REF("missing"), reason: "No such record" }],
      suppressed: [],
    });
    expect((await q(`select id from proposals`)).rows).toHaveLength(0);
  });

  it("some measured: the pack is filed and the failure is still named", async () => {
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [broken("p1"), merge("e1")],
      now: NOW,
    });
    expect(out).toMatchObject({
      status: "proposed",
      filed: 1,
      failed: [{ ref: brokenRef("p1") }],
      refused: [],
    });
  });

  it("the verb's run is a FAILED run, never an applied one", async () => {
    await expect(
      BUILTIN_VERBS["pod_hygiene.propose_pack"]!(
        { items: [broken("p1")] },
        { userId: A, workspaceId: null }
      )
    ).rejects.toThrow(
      /Nothing was filed: 1 candidate\(s\) could not be measured/
    );
  });
});

describe("the filing records the person's session, owned by the person", () => {
  it("keeps the person's own session; ignores another's and uses the run's", async () => {
    const mine = await staleSession(A, "2026-09-10T00:00:00Z");
    const theirs = await staleSession(M, "2026-09-10T00:00:00Z");
    const kept = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      sessionId: mine,
      contextSessionId: RUN,
      items: [merge("e1")],
      now: NOW,
    });
    if (kept.status !== "proposed") throw new Error("not filed");
    expect(kept.sessionIgnored).toBeUndefined();
    expect(await row(kept.proposalId)).toMatchObject({
      session_id: mine,
      // A person owns what an agent makes; the agent is the actor.
      created_by: A,
      agent_user_id: AGENT,
    });

    records.set("e2", { name: "Acme Ltd", updatedAt: OLD });
    const ignored = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      sessionId: theirs,
      contextSessionId: RUN,
      items: [merge("e2")],
      now: NOW,
    });
    if (ignored.status !== "proposed") throw new Error("not filed");
    expect(ignored.sessionIgnored).toBe(true);
    const r = await row(ignored.proposalId);
    expect(r.session_id).toBe(RUN);
    expect(r.data.filedBy.sessionId).toBe(RUN);
  });
});

describe("humanApprovalOnly", () => {
  const R_REF = (bot: string) => stableItemRef("retire_agent", bot);
  async function filed(bot: string): Promise<string> {
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [{ action: "retire_agent", subjectId: bot, analysis }],
      now: NOW,
    });
    if (out.status !== "proposed") throw new Error("not filed");
    return out.proposalId;
  }

  it("is refused on an auto-approved pack, and when an agent approves", async () => {
    const auto = await filed("bot-1");
    await q(`update proposals set status = 'auto_approved' where id = $1`, [
      auto,
    ]);
    await approve(auto, A);
    expect((await row(auto)).data.outcomes[R_REF("bot-1")]).toMatchObject({
      outcome: "refused",
      reason: "Only a person's approval can apply this",
    });

    const byAgent = await filed("bot-2");
    await approve(byAgent, AGENT);
    expect((await row(byAgent)).data.outcomes[R_REF("bot-2")]).toMatchObject({
      outcome: "refused",
      reason: "Only a person's approval can apply this",
    });
    expect(calls.apply).toHaveLength(0);
  });

  it("is applied when a person approves", async () => {
    const id = await filed("bot-3");
    await approve(id, A);
    expect((await row(id)).data.outcomes[R_REF("bot-3")].outcome).toBe(
      "applied"
    );
    expect(calls.apply).toHaveLength(1);
  });
});

describe("one undo at a time", () => {
  async function appliedPack(loser = "e1"): Promise<string> {
    records.set(loser, { name: `Dup ${loser}`, updatedAt: OLD });
    const out = await proposeCleanupPack({
      callerUserId: A,
      agentUserId: null,
      sessionId: null,
      items: [merge(loser)],
      now: NOW,
    });
    if (out.status !== "proposed") throw new Error("not filed");
    await approve(out.proposalId, A);
    return out.proposalId;
  }

  it("two concurrent undos run the handler exactly once; reverted is written only after it succeeds", async () => {
    const id = await appliedPack();
    const results = await Promise.allSettled([
      revert(id, M_REF("e1")),
      revert(id, M_REF("e1")),
    ]);
    expect(calls.revert).toHaveLength(1);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const lost = results.find((r) => r.status === "rejected") as
      PromiseRejectedResult | undefined;
    expect(lost?.reason).toMatchObject({ code: "CONFLICT" });
    expect((await row(id)).data.outcomes[M_REF("e1")].outcome).toBe("reverted");
  });

  it("while the handler runs the item reads `reverting`, not `reverted`", async () => {
    const id = await appliedPack();
    let seen: string | undefined;
    const original = mergeHandler.revert!;
    mergeHandler.revert = async (item, materialized, ctx) => {
      seen = (await row(id)).data.outcomes[M_REF("e1")].outcome;
      return original(item, materialized, ctx);
    };
    try {
      await revert(id, M_REF("e1"));
    } finally {
      mergeHandler.revert = original;
    }
    expect(seen).toBe("reverting");
  });

  it("a lapsed claim (its process died) is taken again", async () => {
    const id = await appliedPack();
    const appliedAt = (await row(id)).data.outcomes[M_REF("e1")].at;
    await q(
      `update proposals set data = jsonb_set(data, ARRAY['outcomes', $2::text], $3::jsonb) where id = $1`,
      [
        id,
        M_REF("e1"),
        JSON.stringify({
          outcome: "reverting",
          at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          revertedBy: M,
          appliedAt,
        }),
      ]
    );
    await expect(revert(id, M_REF("e1"))).resolves.toMatchObject({
      outcome: "reverted",
    });
    expect(calls.revert).toHaveLength(1);
    // A fresh claim is not.
    const fresh = await appliedPack("e3");
    await q(
      `update proposals set data = jsonb_set(data, ARRAY['outcomes', $2::text], $3::jsonb) where id = $1`,
      [
        fresh,
        M_REF("e3"),
        JSON.stringify({
          outcome: "reverting",
          at: new Date().toISOString(),
          revertedBy: M,
          appliedAt,
        }),
      ]
    );
    await expect(revert(fresh, M_REF("e3"))).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});
