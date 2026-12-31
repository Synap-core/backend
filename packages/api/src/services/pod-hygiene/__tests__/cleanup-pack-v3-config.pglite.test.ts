/**
 * CLEANUP PACK v3, the configuration items (pod health W2, lane C), on a real
 * Postgres (PGlite), filed through the agent's filing door and approved
 * through the pack's executor, undone through `revertCleanupPackItem`:
 *
 *  - retire_agent: an idle agent of the person is PAUSED through
 *    `setAgentPaused` (real) as the approver; the door's owner/admin check
 *    refuses an approver who may not; undo resumes it;
 *  - widen_auto_approve: approving the pack NEVER writes a governance rule (a
 *    pack approval's proof is asked as a deletion, not a grant); it files the governed
 *    `settings.update` through `fileRuleGrant` (real), whose approval is a
 *    sensitive one, marked with the pack item it came from; undo withdraws
 *    the request, or revokes the rule its approval wrote;
 *  - propose_reaction: the reaction is declared through the link door as the
 *    approver; undo re-links the prior reactions, refused when they changed.
 *
 * Every handler: inspect ok + each refusal, a drift refused at approval
 * ("Changed since it was proposed"), apply through its door, revert.
 *
 * Stubbed, and why: `isPodAdmin` (a flag per user), `auditLog` (its own
 * table), the widen door's draft (`draftMatrixWiden`: it asks the full
 * governance resolver, covered by `widen-cell.pglite.test.ts`; here it
 * returns the ladder's real `nextRungRuleDraft` or the door's refusal), the
 * link door (`linkProfileRelation`, the router's own act: here it writes the
 * row and refuses a person without the schema write) and the schema-write
 * gate, `governanceRules.revoke` and `withdrawOwnProposal` (their own
 * suites; here they record the call and write the row), notifications and
 * events.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
  schemaWriters: new Set<string>(),
  widenRefusal: null as string | null,
  linkCalls: [] as Array<Record<string, unknown>>,
  revokes: [] as Array<{ id: string; userId: string }>,
  withdraws: [] as Array<{ id: string; userId: string; reason?: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    // The real SSOT insert, on the test database.
    insertPendingProposal: (input: unknown) =>
      (actual.insertPendingProposal as (i: unknown, e: unknown) => unknown)(
        input,
        h.db
      ),
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../notifications/notify-proposal-created-ordered.js", () => ({
  notifyProposalCreatedOrdered: vi.fn(async () => undefined),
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
  completeFocusSession: vi.fn(async () => null),
}));
vi.mock("../../../routers/automations.js", () => ({
  automationsRouter: { createCaller: () => ({}) },
}));
vi.mock("../../governance/widen-cell.js", async () => {
  const { TRPCError } = await import("@trpc/server");
  const { nextRungRuleDraft } = await import("@synap-core/types/trust-ladder");
  return {
    draftMatrixWiden: vi.fn(
      async (probe: {
        agentUserId: string;
        workspaceId: string | null;
        action: string;
        profileSlug: string | null;
      }) => {
        if (h.widenRefusal) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `NO_NEXT_RUNG: ${h.widenRefusal}`,
          });
        }
        const { sourceProposalId: _l, ...rule } = nextRungRuleDraft({
          proposalId: "",
          agentUserId: probe.agentUserId,
          workspaceId: probe.workspaceId,
          eventKey: probe.action,
          profileSlug: probe.profileSlug,
        });
        return rule;
      }
    ),
  };
});
vi.mock("../../../utils/profile-schema-write-access.js", async () => {
  const { TRPCError } = await import("@trpc/server");
  const writer = async (_db: unknown, userId: string) => {
    if (!h.schemaWriters.has(userId)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Not yours" });
    }
  };
  return {
    assertProfileSchemaWrite: vi.fn(writer),
    // The parent kind's schema, asked for a reaction: the same writers here.
    assertRelationReactionsWrite: vi.fn(writer),
  };
});
vi.mock("../../profiles/link-profile-relation.js", async () => {
  const { TRPCError } = await import("@trpc/server");
  return {
    linkProfileRelation: vi.fn(
      async (input: {
        userId: string;
        sourceProfileId: string;
        targetProfileId: string;
        relationDefId: string;
        metadata?: Record<string, unknown>;
      }) => {
        if (!h.schemaWriters.has(input.userId)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Not yours" });
        }
        h.linkCalls.push(input as unknown as Record<string, unknown>);
        await h.client!.query(
          `update profile_relations set metadata = $4::jsonb
           where source_profile_id = $1 and target_profile_id = $2 and relation_def_id = $3`,
          [
            input.sourceProfileId,
            input.targetProfileId,
            input.relationDefId,
            JSON.stringify(input.metadata ?? {}),
          ]
        );
        return { link: {}, alreadyLinked: true };
      }
    ),
  };
});
vi.mock("../../../routers/governance-rules.js", () => ({
  governanceRulesRouter: {
    createCaller: (ctx: { userId: string }) => ({
      revoke: async ({ id }: { id: string }) => {
        h.revokes.push({ id, userId: ctx.userId });
        await h.client!.query(
          `update governance_rules set revoked_at = now() where id = $1`,
          [id]
        );
        return { rule: { id } };
      },
    }),
  },
}));
vi.mock("../../../routers/proposals.js", () => ({
  withdrawOwnProposal: vi.fn(
    async (ctx: { userId: string }, id: string, end: { reason: string }) => {
      h.withdraws.push({ id, userId: ctx.userId, reason: end.reason });
      await h.client!.query(
        `update proposals set status = 'withdrawn' where id = $1`,
        [id]
      );
      return { success: true };
    }
  ),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  proposals,
  governanceRules,
  users,
  workspaces,
  workspaceMembers,
  apiKeys,
  grants,
  links,
  sessionRunners,
  playbookRuns,
  profiles,
  profileRelations,
  relationDefs,
  lifecycleTransitionOutbox,
  eventOutbox,
  focusSessions,
  automations,
  automationRuns,
  personalities,
  agentPersonalities,
} from "@synap/database";
import {
  CLEANUP_ACTION_HUMAN_APPROVAL_ONLY,
  CLEANUP_PACK_ACTIONS,
  cleanupItemQualifier,
  stableItemRef,
  type CleanupActionParams,
  type CleanupPackAction,
  type CleanupWidenRule,
} from "@synap-core/types/pod-hygiene";
import { sensitiveApprovalReason } from "@synap-core/types/presence";
import { proposeCleanupPack } from "../propose-pack.js";
import { revertCleanupPackItem } from "../revert-item.js";
import {
  getCleanupAction,
  CHANGED_SINCE_PROPOSED,
  NEEDS_A_PERSON,
} from "../actions/index.js";
import { profileRelationId } from "../actions/propose-reaction.js";
import { olderAgentInPlace } from "../actions/retire-agent.js";
import { samePlaceCandidates } from "../cleanup-pack.js";
import { officialAgentDutiesSeedSql } from "../../../__tests__/agent-duties-seed.js";
import { registerPodHygieneExecutors } from "../../../routers/proposals/executors/pod-hygiene.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";

const A = "user-a"; // pod admin, the pack's person
const M = "user-m"; // a plain member
const FILER = "agent-filer"; // A's agent that files the pack
const AG = "agent-idle"; // A's agent the items are about
const WS = "11111111-1111-4111-8111-111111111111";
const SCENE = "22222222-2222-4222-8222-222222222222";
const FILM = "33333333-3333-4333-8333-333333333333";
const PART_OF = "44444444-4444-4444-8444-444444444444";

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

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

const TABLES = [
  proposals,
  governanceRules,
  users,
  workspaces,
  workspaceMembers,
  apiKeys,
  grants,
  links,
  sessionRunners,
  playbookRuns,
  profiles,
  profileRelations,
  relationDefs,
  lifecycleTransitionOutbox,
  eventOutbox,
  focusSessions,
  automations,
  automationRuns,
  personalities,
  agentPersonalities,
];

const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Row = Record<string, any>;
async function row(id: string): Promise<Row> {
  return (await q<Row>(`select * from proposals where id = $1`, [id])).rows[0]!;
}

async function approve(proposalId: string, approver: string) {
  const r = await row(proposalId);
  const executor = proposalExecRegistry.resolveExact(
    `${r.target_type}/${r.proposal_type}`
  );
  if (!executor) throw new Error("executor not registered");
  return executor.execute({
    proposal: {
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
    },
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

const analysis = { verdict: "evidence" as const, claim: "Measured" };

/** File one item through the agent's door; the pack id, or the refusal. */
async function file(
  action: CleanupPackAction,
  subjectId: string,
  params: Record<string, unknown> = {}
) {
  const out = await proposeCleanupPack({
    callerUserId: FILER,
    agentUserId: FILER,
    sessionId: null,
    items: [{ action, subjectId, params, analysis }],
  });
  return out;
}

async function inspect<Act extends CleanupPackAction>(
  action: Act,
  subjectId: string,
  params: CleanupActionParams[Act],
  ownerUserId = A
) {
  return getCleanupAction(action)!.inspect({
    ownerUserId,
    subjectId,
    qualifier: cleanupItemQualifier(action, params) ?? null,
    params: params as never,
  });
}

beforeAll(async () => {
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  for (const t of TABLES) await client.exec(ddlFor(t as unknown as PgTable));
  h.db = drizzle(client, {
    schema: {
      proposals,
      governanceRules,
      users,
      profiles,
      profileRelations,
      focusSessions,
      automations,
    },
  });
  registerPodHygieneExecutors();
});

beforeEach(async () => {
  for (const t of TABLES) {
    await q(`delete from "${getTableConfig(t as unknown as PgTable).name}"`);
  }
  h.admins = new Set([A]);
  h.schemaWriters = new Set([A]);
  h.widenRefusal = null;
  h.linkCalls.length = 0;
  h.revokes.length = 0;
  h.withdraws.length = 0;
  await q(
    `insert into users (id, email, user_type, created_by_user_id, created_at, updated_at) values
       ($1, 'a@x.test', 'human', null, $4, $4),
       ($2, 'm@x.test', 'human', null, $4, $4),
       ($3, 'f@x.test', 'agent', $1, $4, $4)`,
    [A, M, FILER, ago(400)]
  );
});

// ── retire_agent ─────────────────────────────────────────────────────────────

async function idleAgent(
  opts: { owner?: string | null; agentType?: string | null } = {}
) {
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, created_at, updated_at)
     values ($1, 'idle@x.test', 'Scout', 'agent', $2, $3, $4, $4)`,
    [
      AG,
      opts.agentType ?? null,
      opts.owner === undefined ? A : opts.owner,
      ago(120),
    ]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, last_used_at, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
    [randomUUID(), AG, ago(45)]
  );
  await q(
    `insert into proposals (id, status, target_type, target_id, proposal_type, data, agent_user_id, created_by, created_at, updated_at)
     values ($1, 'approved', 'entity', 'x', 'update', '{"actsWithAccountOf":null}'::jsonb, $2, $2, $3, $3)`,
    [randomUUID(), AG, ago(50)]
  );
}

const RETIRE_REF = stableItemRef("retire_agent", AG);

describe("retire_agent", () => {
  it("measures an idle agent of the person: each fact, the last activity", async () => {
    await idleAgent();
    const out = await inspect("retire_agent", AG, {});
    expect(out).toMatchObject({ ok: true, subjectName: "Scout" });
    if (!out.ok) return;
    const facts = Object.fromEntries(
      out.evidence.facts!.map((f) => [f.key, f.value])
    );
    expect(String(facts.lastCallAt).slice(0, 10)).toBe(ago(45).slice(0, 10));
    expect(String(facts.lastRequestAt).slice(0, 10)).toBe(ago(50).slice(0, 10));
    expect(facts.lastSessionAt).toBe("never");
    expect(facts.lastRunAt).toBe("never");
    expect(facts.daysIdle).toBe(45);
    expect(out.evidence.lastActivityAt!.slice(0, 10)).toBe(
      ago(45).slice(0, 10)
    );
  });

  it("refuses a paused agent, another person's, a computer, a new one, an active one", async () => {
    await idleAgent();
    await q(`update users set agent_paused_at = now() where id = $1`, [AG]);
    expect(await inspect("retire_agent", AG, {})).toEqual({
      ok: false,
      reason: "Already paused",
    });

    await q(
      `update users set agent_paused_at = null, created_by_user_id = $2 where id = $1`,
      [AG, M]
    );
    expect(await inspect("retire_agent", AG, {})).toEqual({
      ok: false,
      reason: "Not this person's agent",
    });

    await q(
      `update users set created_by_user_id = $2, agent_type = 'machine' where id = $1`,
      [AG, A]
    );
    expect(await inspect("retire_agent", AG, {})).toEqual({
      ok: false,
      reason: "A computer is not retired here",
    });

    await q(
      `update users set agent_type = null, created_at = $2 where id = $1`,
      [AG, ago(5)]
    );
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Made less than/),
    });

    await q(`update users set created_at = $2 where id = $1`, [AG, ago(120)]);
    // A runner served it once: not the "never served" rule, so activity counts.
    await q(`update api_keys set worker_served_at = $2 where user_id = $1`, [
      AG,
      ago(45),
    ]);
    await q(
      `insert into playbook_runs (id, playbook_id, executor, status, created_by, agent_user_id, started_at)
       values ($1, $2, 'is-agent', 'completed', $3, $4, $5)`,
      [randomUUID(), randomUUID(), A, AG, ago(2)]
    );
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Active in the last/),
    });
  });

  it("pauses through the door as the approver, and the undo resumes it", async () => {
    await idleAgent();
    const out = await file("retire_agent", AG);
    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    const pack = await row(out.proposalId);
    expect(pack.data.items[0].reversible).toBe(true);

    await approve(out.proposalId, A);
    const after = await row(out.proposalId);
    expect(after.data.outcomes[RETIRE_REF].outcome).toBe("applied");
    const agent = (await q(`select * from users where id = $1`, [AG])).rows[0]!;
    expect(agent.agent_paused_at).not.toBeNull();
    expect(agent.agent_paused_by).toBe(A);
    expect(after.data.materialized.byItem[RETIRE_REF]).toMatchObject({
      agentUserId: AG,
    });

    await revert(out.proposalId, RETIRE_REF);
    const resumed = (await q(`select * from users where id = $1`, [AG]))
      .rows[0]!;
    expect(resumed.agent_paused_at).toBeNull();
    expect((await row(out.proposalId)).data.outcomes[RETIRE_REF].outcome).toBe(
      "reverted"
    );
  });

  it("is refused at approval when what it measured moved, or when the approver may not pause it", async () => {
    await idleAgent();
    const out = await file("retire_agent", AG);
    if (out.status !== "proposed") throw new Error("not filed");
    // Activity since filing, still older than the idle window.
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, first_seen_at, last_seen_at)
       values ($1, 'k', $2, $3, 'claude-code', 'c', '', $4, $4)`,
      [randomUUID(), A, AG, ago(35)]
    );
    await approve(out.proposalId, A);
    expect((await row(out.proposalId)).data.outcomes[RETIRE_REF]).toMatchObject(
      {
        outcome: "refused",
        reason: CHANGED_SINCE_PROPOSED,
      }
    );

    // A fresh pack, approved by someone who is neither its owner nor an admin:
    // the door itself refuses them.
    await q(`delete from proposals where target_type = 'pod_hygiene'`);
    const again = await file("retire_agent", AG);
    if (again.status !== "proposed") throw new Error("not filed");
    await approve(again.proposalId, M);
    expect(
      (await row(again.proposalId)).data.outcomes[RETIRE_REF]
    ).toMatchObject({
      outcome: "refused",
      reason: expect.stringMatching(/owner or a pod admin/),
    });
    const agent = (
      await q(`select agent_paused_at from users where id = $1`, [AG])
    ).rows[0]!;
    expect(agent.agent_paused_at).toBeNull();
  });

  it("refuses the undo when the agent was paused again since", async () => {
    await idleAgent();
    const out = await file("retire_agent", AG);
    if (out.status !== "proposed") throw new Error("not filed");
    await approve(out.proposalId, A);
    await q(`update users set agent_paused_at = $2 where id = $1`, [
      AG,
      ago(0.5),
    ]);
    await expect(revert(out.proposalId, RETIRE_REF)).rejects.toThrow(
      /Paused again since/
    );
  });

  // ── roster cleanup: a computer revoked, a pull agent nobody ever ran ──────

  const HOST = "machine-host";
  async function hostMachine(key: "live" | "revoked" | "none") {
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, created_at, updated_at)
       values ($1, 'host@x.test', 'devbox', 'agent', 'machine', $2, $3, $3)`,
      [HOST, A, ago(200)]
    );
    if (key === "none") return;
    await q(
      `insert into api_keys (id, user_id, key_type, is_active, revoked_at, created_at)
       values ($1, $2, 'hub_inbound', $3, $4, $5)`,
      [
        randomUUID(),
        HOST,
        key === "live",
        key === "revoked" ? ago(3) : null,
        ago(100),
      ]
    );
  }

  it("offers an agent whose computer was revoked, even a recent one that was just active", async () => {
    await hostMachine("revoked");
    await idleAgent();
    await q(
      `update users set host_user_id = $2, created_at = $3 where id = $1`,
      [AG, HOST, ago(5)]
    );
    await q(`update api_keys set last_used_at = $2 where user_id = $1`, [
      AG,
      ago(1),
    ]);
    const out = await inspect("retire_agent", AG, {});
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    const facts = Object.fromEntries(
      out.evidence.facts!.map((f) => [f.key, f.value])
    );
    expect(facts.why).toBe("host_revoked");
    expect(facts.hostName).toBe("devbox");

    // Filed and approved: paused through the door, never deleted.
    const filed = await file("retire_agent", AG);
    if (filed.status !== "proposed") throw new Error("not filed");
    await approve(filed.proposalId, A);
    expect(
      (await row(filed.proposalId)).data.outcomes[RETIRE_REF].outcome
    ).toBe("applied");
    const agent = (await q(`select * from users where id = $1`, [AG])).rows[0]!;
    expect(agent.agent_paused_at).not.toBeNull();
  });

  it("does not offer a recent agent on a live or a key-less computer", async () => {
    await hostMachine("live");
    await idleAgent();
    await q(
      `update users set host_user_id = $2, created_at = $3 where id = $1`,
      [AG, HOST, ago(5)]
    );
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Made less than/),
    });
    await q(`delete from api_keys where user_id = $1`, [HOST]);
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Made less than/),
    });
  });

  it("offers the second agent of a place (0530), recent and active, naming the one kept; the scan files it, never the oldest", async () => {
    await hostMachine("live");
    await idleAgent({ agentType: "claude-code" });
    // The place's oldest: the same person, program, computer and OS user.
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, host_seat, created_at, updated_at)
       values ('agent-kept', 'kept@x.test', 'Claude Code', 'agent', 'claude-code', $1, $2, 'antoine', $3, $3)`,
      [A, HOST, ago(300)]
    );
    await h.client!.exec(officialAgentDutiesSeedSql());
    // The second one 0395 made for a role: recent, and used an hour ago.
    await q(
      `update users set host_user_id = $2, host_seat = 'antoine', agent_role = 'crm-worker', created_at = $3 where id = $1`,
      [AG, HOST, ago(5)]
    );
    await q(`update api_keys set last_used_at = $2 where user_id = $1`, [
      AG,
      new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    ]);
    const out = await inspect("retire_agent", AG, {});
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    const facts = Object.fromEntries(
      out.evidence.facts!.map((f) => [f.key, f.value])
    );
    // What pausing and removing it costs is measured: used within the day
    // (risk medium), and a role the one kept does not wear.
    expect(facts).toEqual({
      why: "same_place",
      keptName: "Claude Code",
      role: "crm-worker",
      roleLabel: "CRM keeper",
      keptWearsRole: "no",
      usedWithinDay: "yes",
    });
    expect(out.risk).toBe("medium");
    expect(await olderAgentInPlace(AG)).toEqual({
      id: "agent-kept",
      name: "Claude Code",
    });
    // The oldest is the one kept, never the extra.
    expect(await olderAgentInPlace("agent-kept")).toBeNull();
    // Another OS user's agent of the program is its own place.
    await q(`update users set host_seat = 'ops' where id = 'agent-kept'`);
    expect(await olderAgentInPlace(AG)).toBeNull();
    await q(`update users set host_seat = 'antoine' where id = 'agent-kept'`);

    // The scan files exactly the extra, for its person, at its risk.
    const found = await samePlaceCandidates();
    expect(found).toEqual([
      expect.objectContaining({
        ownerUserId: A,
        item: expect.objectContaining({
          ref: RETIRE_REF,
          action: "retire_agent",
          subject: expect.objectContaining({ id: AG }),
          origin: "scan",
          risk: "medium",
        }),
      }),
    ]);
    // Not used in the last day, its role worn by the one kept: low, said so.
    await q(`update api_keys set last_used_at = $2 where user_id = $1`, [
      AG,
      ago(3),
    ]);
    await q(
      `update users set agent_role = 'crm-worker' where id = 'agent-kept'`
    );
    const calm = await inspect("retire_agent", AG, {});
    if (!calm.ok) throw new Error("not offered");
    expect(calm.risk ?? "low").toBe("low");
    expect(
      Object.fromEntries(calm.evidence.facts!.map((f) => [f.key, f.value]))
    ).toMatchObject({ keptWearsRole: "yes", usedWithinDay: "no" });
  });

  it("offers a pull agent no runner ever served whose keys sat unused for 30 days, whatever else it did", async () => {
    await idleAgent();
    // A recent run: it does not make a never-served agent work.
    await q(
      `insert into playbook_runs (id, playbook_id, executor, status, created_by, agent_user_id, started_at)
       values ($1, $2, 'is-agent', 'completed', $3, $4, $5)`,
      [randomUUID(), randomUUID(), A, AG, ago(2)]
    );
    const out = await inspect("retire_agent", AG, {});
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    const facts = Object.fromEntries(
      out.evidence.facts!.map((f) => [f.key, f.value])
    );
    expect(facts.why).toBe("never_served");
    expect(facts.daysIdle).toBe(45);

    // A runner served it once: the rule no longer applies.
    await q(`update api_keys set worker_served_at = $2 where user_id = $1`, [
      AG,
      ago(45),
    ]);
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Active in the last/),
    });
  });

  it("does not offer a never-served pull agent whose key was used within 30 days", async () => {
    await idleAgent();
    await q(`update api_keys set last_used_at = $2 where user_id = $1`, [
      AG,
      ago(10),
    ]);
    expect(await inspect("retire_agent", AG, {})).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Active in the last/),
    });
  });
});

// ── move_agent ───────────────────────────────────────────────────────────────

const MOVE_REF = stableItemRef("move_agent", AG);
const BOX = "machine-box";
const MAC = "machine-mac";
const NO_PARAMS = { computerId: "", computerName: "" };

async function twin(labels: string[]) {
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, created_at, updated_at)
     values ($1, 'twin@x.test', 'Claude Code', 'agent', 'claude-code', $2, $3, $3)`,
    [AG, A, ago(120)]
  );
  for (const label of labels) {
    await q(
      `insert into api_keys (id, user_id, key_type, instance_label, last_used_at, is_active)
       values ($1, $2, 'hub_inbound', $3, $4, true)`,
      [randomUUID(), AG, label, ago(3)]
    );
  }
}

async function computer(id: string, name: string, hostname?: string) {
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata, created_at, updated_at)
     values ($1, $2, $3, 'agent', 'machine', $4, $5::jsonb, $6, $6)`,
    [
      id,
      `${id}@x.test`,
      name,
      A,
      JSON.stringify(hostname ? { hostname } : {}),
      ago(200),
    ]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, is_active, created_at)
     values ($1, $2, 'hub_inbound', true, $3)`,
    [randomUUID(), id, ago(100)]
  );
}

describe("move_agent", () => {
  it("offers the move when its key's label names exactly one computer, and moves the SAME agent through the move door", async () => {
    await computer(BOX, "devbox");
    await computer(MAC, "MacBook");
    await twin(["Devbox"]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toMatchObject({
      ok: true,
      params: { computerId: BOX, computerName: "devbox" },
    });

    const filed = await file("move_agent", AG);
    if (filed.status !== "proposed") throw new Error("not filed");
    expect((await row(filed.proposalId)).data.items[0].reversible).toBe(false);
    await approve(filed.proposalId, A);
    expect((await row(filed.proposalId)).data.outcomes[MOVE_REF].outcome).toBe(
      "applied"
    );
    const moved = (await q(`select * from users where id = $1`, [AG])).rows[0]!;
    expect(moved.host_user_id).toBe(BOX);
  });

  it("matches a computer by its hostname too", async () => {
    await computer(BOX, "the build box", "devbox.local");
    await twin(["devbox"]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toMatchObject({
      ok: true,
      params: { computerId: BOX },
    });
  });

  it("refuses when the keys name two computers, none, or no label", async () => {
    await computer(BOX, "devbox");
    await computer(MAC, "MacBook");
    await twin(["devbox", "macbook"]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toEqual({
      ok: false,
      reason: "Its keys name more than one computer",
    });
    await q(
      `update api_keys set instance_label = 'laptop' where user_id = $1`,
      [AG]
    );
    expect(await inspect("move_agent", AG, NO_PARAMS)).toEqual({
      ok: false,
      reason: "No computer of this person has that name",
    });
    await q(`update api_keys set instance_label = null where user_id = $1`, [
      AG,
    ]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toEqual({
      ok: false,
      reason: "Its keys name no computer",
    });
  });

  it("refuses an agent already on a computer, and a place another agent holds there", async () => {
    await computer(BOX, "devbox");
    await twin(["devbox"]);
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, created_at, updated_at)
       values ('agent-holder', 'h@x.test', 'Claude Code on devbox', 'agent', 'claude-code', $1, $2, $3, $3)`,
      [A, BOX, ago(50)]
    );
    expect(await inspect("move_agent", AG, NO_PARAMS)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Another agent already runs there/),
    });
    await q(`delete from users where id = 'agent-holder'`);
    await q(`update users set host_user_id = $2 where id = $1`, [AG, BOX]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toEqual({
      ok: false,
      reason: "Not a computer-less agent of this person",
    });
  });

  it("refuses a computer that was revoked", async () => {
    await computer(BOX, "devbox");
    await q(
      `update api_keys set is_active = false, revoked_at = now() where user_id = $1`,
      [BOX]
    );
    await twin(["devbox"]);
    expect(await inspect("move_agent", AG, NO_PARAMS)).toEqual({
      ok: false,
      reason: "That computer was revoked",
    });
  });
});

// ── widen_auto_approve ───────────────────────────────────────────────────────

const RULE: CleanupWidenRule = {
  principalKind: "agent",
  agentUserId: AG,
  scopeKind: "workspace",
  workspaceId: WS,
  targetKind: "action",
  targetPattern: "entity.update",
  targetProfile: "task",
  verdict: "auto",
};
const WIDEN_REF = stableItemRef(
  "widen_auto_approve",
  AG,
  cleanupItemQualifier("widen_auto_approve", { rule: RULE })
);

/** `n` deliberate approvals of AG's task updates in WS, over several days. */
async function decisions(n: number, status = "approved", offsetDays = 0) {
  for (let i = 0; i < n; i++) {
    const reviewed = new Date(
      Date.now() - (offsetDays + 1 + (i % 4)) * DAY - i * 60_000
    );
    const filed = new Date(reviewed.getTime() - 60_000);
    await q(
      `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data, agent_user_id, created_by, created_at, reviewed_at, reviewed_by, updated_at)
       values ($1, $2, $3, 'entity', 'x', 'update', '{"data":{"profileSlug":"task"}}'::jsonb, $4, $4, $5, $6, $7, $6)`,
      [
        randomUUID(),
        status,
        WS,
        AG,
        filed.toISOString(),
        reviewed.toISOString(),
        A,
      ]
    );
  }
}

async function widenAgent() {
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id, created_at, updated_at)
     values ($1, 'w@x.test', 'Scout', 'agent', $2, $3, $3)`,
    [AG, A, ago(200)]
  );
}

describe("widen_auto_approve", () => {
  it("offers the gap a deliberate approval run measured: the facts, the widen door's draft", async () => {
    await widenAgent();
    await decisions(12);
    const out = await inspect("widen_auto_approve", AG, { rule: RULE });
    expect(out).toMatchObject({ ok: true, params: { rule: RULE } });
    if (!out.ok) return;
    expect(
      Object.fromEntries(out.evidence.facts!.map((f) => [f.key, f.value]))
    ).toMatchObject({
      approvals: 12,
      rejections: 0,
      reverts: 0,
      approveRatePercent: 100,
      deliberateApprovalsInARow: 12,
    });
  });

  it("refuses a rejection, too few approvals, a covered gap, the widen door's no, another agent's rule", async () => {
    await widenAgent();
    await decisions(12);
    await decisions(1, "rejected", 6);
    expect(
      await inspect("widen_auto_approve", AG, { rule: RULE })
    ).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Rejected or undone/),
    });

    await q(`delete from proposals where status = 'rejected'`);
    await q(
      `delete from proposals where id in (select id from proposals limit 5)`
    );
    expect(
      await inspect("widen_auto_approve", AG, { rule: RULE })
    ).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^7 deliberate approvals in a row/),
    });

    await decisions(5, "approved", 0);
    await q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, target_profile, verdict, created_by)
       values ($1, 'agent', $2, 'workspace', $3, 'action', 'entity.update', 'task', 'auto', 'user:x')`,
      [randomUUID(), AG, WS]
    );
    expect(await inspect("widen_auto_approve", AG, { rule: RULE })).toEqual({
      ok: false,
      reason: "A rule already lets this through",
    });

    await q(`delete from governance_rules`);
    h.widenRefusal = "a floor decides this write; no rule can widen it.";
    expect(await inspect("widen_auto_approve", AG, { rule: RULE })).toEqual({
      ok: false,
      reason:
        "The widen door refuses it: a floor decides this write; no rule can widen it.",
    });

    h.widenRefusal = null;
    expect(
      await inspect("widen_auto_approve", AG, {
        rule: { ...RULE, agentUserId: FILER },
      })
    ).toEqual({ ok: false, reason: "The rule must name this agent" });
  });

  it("approving the pack writes NO rule: it files the settings.update the owner approves with their proof, marked with the pack item", async () => {
    await widenAgent();
    await decisions(12);
    const out = await file("widen_auto_approve", AG, { rule: RULE });
    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    const pack = await row(out.proposalId);
    // Why it does not write the rule: a pack approval asks its proof as a
    // deletion, never as a governance grant.
    expect(
      sensitiveApprovalReason({
        targetType: pack.target_type,
        proposalType: pack.proposal_type,
      })
    ).toBe("deletion");

    await approve(out.proposalId, A);
    expect((await row(out.proposalId)).data.outcomes[WIDEN_REF].outcome).toBe(
      "applied"
    );
    expect((await q(`select id from governance_rules`)).rows).toHaveLength(0);

    const requests = (
      await q<Row>(
        `select * from proposals where proposal_type = 'settings.update'`
      )
    ).rows;
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request).toMatchObject({
      status: "pending",
      target_type: "settings",
      subject_user_id: A,
    });
    // Its approval IS sensitive: the governance proof the rule doors ask for.
    expect(
      sensitiveApprovalReason({
        targetType: request.target_type,
        proposalType: request.proposal_type,
      })
    ).toBe("governance");
    expect(request.data).toMatchObject({
      store: "governance_rules",
      op: "set",
      agentUserId: AG,
      workspaceId: WS,
      targetPattern: "entity.update",
      targetProfile: "task",
      verdict: "auto",
      fromCleanupPack: {
        packId: out.proposalId,
        itemRef: WIDEN_REF,
        origin: "analysis",
        filedByAgentUserId: FILER,
      },
    });
    expect(
      (await row(out.proposalId)).data.materialized.byItem[WIDEN_REF]
    ).toEqual({ requestId: request.id });

    // Undo while it waits: the approver withdraws their request.
    await revert(out.proposalId, WIDEN_REF);
    expect(h.withdraws).toEqual([
      { id: request.id, userId: A, reason: "cleanup_pack" },
    ]);
    expect((await row(request.id)).status).toBe("withdrawn");
  });

  it("every registered handler's humanApprovalOnly is the row the review surfaces mark from", () => {
    // Pod admin's pack review marks an item "only your approval applies it"
    // from `CLEANUP_ACTION_HUMAN_APPROVAL_ONLY`; the executor refuses from
    // the handler's flag. One must never say what the other does not.
    // An action with no handler is applied by the executor itself, which
    // refuses nothing on that ground: its row must say false.
    for (const action of CLEANUP_PACK_ACTIONS) {
      const handler = getCleanupAction(action);
      expect([action, handler?.humanApprovalOnly === true]).toEqual([
        action,
        CLEANUP_ACTION_HUMAN_APPROVAL_ONLY[action],
      ]);
    }
  });

  it("only a person's approval applies it: an auto-approved pack or an agent approver files no request", async () => {
    expect(getCleanupAction("widen_auto_approve")!.humanApprovalOnly).toBe(
      true
    );
    await widenAgent();
    await decisions(12);
    const auto = await file("widen_auto_approve", AG, { rule: RULE });
    if (auto.status !== "proposed") throw new Error("not filed");
    await q(`update proposals set status = 'auto_approved' where id = $1`, [
      auto.proposalId,
    ]);
    await approve(auto.proposalId, A);
    expect((await row(auto.proposalId)).data.outcomes[WIDEN_REF]).toMatchObject(
      { outcome: "refused", reason: NEEDS_A_PERSON }
    );

    await q(`delete from proposals where id = $1`, [auto.proposalId]);
    const byAgent = await file("widen_auto_approve", AG, { rule: RULE });
    if (byAgent.status !== "proposed") throw new Error("not filed");
    await approve(byAgent.proposalId, FILER);
    expect(
      (await row(byAgent.proposalId)).data.outcomes[WIDEN_REF]
    ).toMatchObject({ outcome: "refused", reason: NEEDS_A_PERSON });

    expect(
      (
        await q(
          `select id from proposals where proposal_type = 'settings.update'`
        )
      ).rows
    ).toHaveLength(0);
    expect((await q(`select id from governance_rules`)).rows).toHaveLength(0);
  });

  it("undo after the request was approved revokes exactly the rule it wrote", async () => {
    await widenAgent();
    await decisions(12);
    const out = await file("widen_auto_approve", AG, { rule: RULE });
    if (out.status !== "proposed") throw new Error("not filed");
    await approve(out.proposalId, A);
    const { id: requestId } = (
      await q<Row>(
        `select id from proposals where proposal_type = 'settings.update'`
      )
    ).rows[0]!;
    // The owner approved it (with their proof): the rule names it as source.
    await q(`update proposals set status = 'approved' where id = $1`, [
      requestId,
    ]);
    const ruleId = randomUUID();
    const other = randomUUID();
    await q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, target_profile, verdict, created_by, source_proposal_id)
       values ($1, 'agent', $2, 'workspace', $3, 'action', 'entity.update', 'task', 'auto', $5, $4),
              ($6, 'agent', $2, 'workspace', $3, 'action', 'note.update', null, 'auto', $5, null)`,
      [ruleId, AG, WS, requestId, A, other]
    );
    await revert(out.proposalId, WIDEN_REF);
    expect(h.revokes).toEqual([{ id: ruleId, userId: A }]);
  });

  it("is refused at approval when the agent changed hands since it was filed", async () => {
    await widenAgent();
    await decisions(12);
    const out = await file("widen_auto_approve", AG, { rule: RULE });
    if (out.status !== "proposed") throw new Error("not filed");
    await q(`update users set created_by_user_id = $2 where id = $1`, [AG, M]);
    await approve(out.proposalId, A);
    expect((await row(out.proposalId)).data.outcomes[WIDEN_REF]).toMatchObject({
      outcome: "refused",
      reason: CHANGED_SINCE_PROPOSED,
    });
    expect(
      (
        await q(
          `select id from proposals where proposal_type = 'settings.update'`
        )
      ).rows
    ).toHaveLength(0);
  });
});

// ── propose_reaction ─────────────────────────────────────────────────────────

const PRID = profileRelationId({
  sourceProfileId: SCENE,
  targetProfileId: FILM,
  relationDefId: PART_OF,
});
const ROLLUP = { kind: "rollup" as const };
const REACTION_PARAMS: CleanupActionParams["propose_reaction"] = {
  profileRelationId: PRID,
  reaction: ROLLUP,
};
const REACTION_REF = stableItemRef(
  "propose_reaction",
  SCENE,
  cleanupItemQualifier("propose_reaction", REACTION_PARAMS)
);

async function kindsAndLink(
  metadata: Record<string, unknown> = { note: "kept" }
) {
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, is_active, profile_kind, created_at, updated_at) values
       ($1, 'scene', 'Scene', 'workspace', $3, true, 'kind', $4, $4),
       ($2, 'film', 'Film', 'workspace', $3, true, 'kind', $4, $4)`,
    [SCENE, FILM, WS, ago(90)]
  );
  await q(
    `insert into relation_defs (id, slug, display_name) values ($1, 'part_of', 'Part of')`,
    [PART_OF]
  );
  await q(
    `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order, metadata)
     values ($1, $2, $3, 4, $4::jsonb)`,
    [SCENE, FILM, PART_OF, JSON.stringify(metadata)]
  );
  // Scenes moved 3 times this month, once long ago; a film moved once.
  for (const [slug, at] of [
    ["scene", ago(1)],
    ["scene", ago(3)],
    ["scene", ago(9)],
    ["scene", ago(80)],
    ["film", ago(2)],
  ] as const) {
    await q(
      `insert into lifecycle_transition_outbox (transition_id, transition, created_at) values ($1, $2::jsonb, $3)`,
      [
        randomUUID(),
        JSON.stringify({
          subjectType: "entity",
          entityId: randomUUID(),
          profileSlug: slug,
        }),
        at,
      ]
    );
  }
}

async function linkMetadata(): Promise<Record<string, unknown>> {
  return (
    await q<Row>(
      `select metadata from profile_relations where source_profile_id = $1`,
      [SCENE]
    )
  ).rows[0]!.metadata;
}

describe("propose_reaction", () => {
  it("measures the child kind's moves a roll-up would carry", async () => {
    await kindsAndLink();
    const out = await inspect("propose_reaction", SCENE, REACTION_PARAMS);
    expect(out).toMatchObject({
      ok: true,
      subjectName: "Scene",
      params: REACTION_PARAMS,
    });
    if (!out.ok) return;
    expect(
      Object.fromEntries(out.evidence.facts!.map((f) => [f.key, f.value]))
    ).toMatchObject({
      childStatusMoves: 3,
      parentKind: "Film",
      childKind: "Scene",
    });
  });

  it("refuses a link it cannot name, a gone link, a reaction already there or not readable, a kind not the person's", async () => {
    await kindsAndLink();
    expect(
      await inspect("propose_reaction", SCENE, {
        ...REACTION_PARAMS,
        profileRelationId: "nope",
      })
    ).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^Name the link as/),
    });
    expect(await inspect("propose_reaction", FILM, REACTION_PARAMS)).toEqual({
      ok: false,
      reason: "The link must start at this kind",
    });
    expect(
      await inspect("propose_reaction", SCENE, {
        ...REACTION_PARAMS,
        reaction: { kind: "cascade" } as never,
      })
    ).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^The reaction does not read/),
    });

    h.schemaWriters = new Set();
    expect(await inspect("propose_reaction", SCENE, REACTION_PARAMS)).toEqual({
      ok: false,
      reason: "Not this person's kind to change",
    });
    h.schemaWriters = new Set([A]);

    await q(
      `update profile_relations set metadata = '{"reactions":[{"kind":"rollup"}]}'::jsonb`
    );
    expect(await inspect("propose_reaction", SCENE, REACTION_PARAMS)).toEqual({
      ok: false,
      reason: "A rollup is already declared on this link",
    });

    await q(`delete from profile_relations`);
    expect(await inspect("propose_reaction", SCENE, REACTION_PARAMS)).toEqual({
      ok: false,
      reason: "That link between kinds is gone",
    });
  });

  it("declares it through the link door as the approver, and the undo puts the prior reactions back", async () => {
    await kindsAndLink();
    const out = await file("propose_reaction", SCENE, REACTION_PARAMS);
    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    await approve(out.proposalId, A);
    expect(
      (await row(out.proposalId)).data.outcomes[REACTION_REF].outcome
    ).toBe("applied");
    expect(h.linkCalls).toHaveLength(1);
    expect(h.linkCalls[0]).toMatchObject({
      userId: A,
      workspaceId: WS,
      sourceProfileId: SCENE,
      targetProfileId: FILM,
      relationDefId: PART_OF,
      displayOrder: 4,
    });
    expect(await linkMetadata()).toEqual({ note: "kept", reactions: [ROLLUP] });

    await revert(out.proposalId, REACTION_REF);
    expect(await linkMetadata()).toEqual({ note: "kept" });
  });

  it("refuses at approval what moved since filing, an approver without the schema write, an undo over a later change", async () => {
    await kindsAndLink();
    const out = await file("propose_reaction", SCENE, REACTION_PARAMS);
    if (out.status !== "proposed") throw new Error("not filed");
    await q(`update profiles set updated_at = now() where id = $1`, [SCENE]);
    await approve(out.proposalId, A);
    expect(
      (await row(out.proposalId)).data.outcomes[REACTION_REF]
    ).toMatchObject({
      outcome: "refused",
      reason: CHANGED_SINCE_PROPOSED,
    });

    await q(`delete from proposals`);
    const again = await file("propose_reaction", SCENE, REACTION_PARAMS);
    if (again.status !== "proposed") throw new Error("not filed");
    await approve(again.proposalId, M);
    expect(
      (await row(again.proposalId)).data.outcomes[REACTION_REF]
    ).toMatchObject({
      outcome: "refused",
    });
    expect(await linkMetadata()).toEqual({ note: "kept" });

    await q(`delete from proposals`);
    const third = await file("propose_reaction", SCENE, REACTION_PARAMS);
    if (third.status !== "proposed") throw new Error("not filed");
    await approve(third.proposalId, A);
    await q(
      `update profile_relations set metadata = '{"note":"kept","reactions":[{"kind":"rollup","to":"done"}]}'::jsonb`
    );
    await expect(revert(third.proposalId, REACTION_REF)).rejects.toThrow(
      /reactions changed since/
    );
  });
});
