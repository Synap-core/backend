/**
 * B6 (founder default, FB1020 wave-2 fix round): a run an agent starts
 * DIRECTLY waits as the person's draft and does NOT execute until they accept
 * it — through the existing triage-accept door (`acceptFromTriage`) — unless
 * it is SAFE (founder decision 6207d8da, 22 Dec 2026: the pod's own data and
 * AI, no outside tool, hand-off or nested playbook): the run door then says
 * so (`safeRun`) and the run starts at once, with nothing to accept. A run the
 * door did not find safe, or asked to stay a draft (`draft: true`), waits.
 *
 * Before: the draft was only a triage DISPLAY. `runPlaybook` dispatched the
 * run at once, so the agent's run was already working while it "waited".
 *
 * Real, on PGlite: `runPlaybook` → `executeSingleRun` (channel, run ledger,
 * the hold), `acceptFromTriage` (the stamp, the claim) → `startHeldRun` →
 * the shared dispatch → `recordExecutorResult`. Rows are read back.
 *
 * Stubbed, and why: the playbook resolver + `instantiateSession` (their own
 * suites; the stub inserts the session row the real one would, with the
 * `origin` it is asked for), the executor (CAPTURED — the dispatch is what is
 * under test), grants (no links), needs-you notify and the event/side-effect
 * appends (no transport).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  dispatched: [] as Array<Record<string, unknown>>,
  instantiated: [] as Array<Record<string, unknown>>,
  posted: [] as Array<Record<string, unknown>>,
  // What the resolved playbook declares (the announce reads its defaults).
  declared: [] as Array<Record<string, unknown>>,
  // The executor the resolved playbook has ("generate" = the one-shot path).
  executor: "is-agent" as string,
  // What the one-shot run was handed (`executeGenerateRun`'s input).
  generated: [] as Array<Record<string, unknown>>,
  // The dispatch count each post saw: proves the line comes BEFORE dispatch.
  dispatchedAtPost: [] as number[],
}));

vi.mock("../../focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: {
      focusSessions: actual.focusSessions as never,
      channels: actual.channels as never,
      playbookRuns: actual.playbookRuns as never,
      entities: actual.entities as never,
    },
  });
  const mocked = { ...actual, getDb: async () => db };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});

vi.mock("../playbook-lifecycle.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../playbook-lifecycle.js")>();
  return {
    ...actual,
    resolveRunnablePlaybook: vi.fn(async () => ({
      id: PLAYBOOK,
      name: "Research a Question",
      executor: h.executor,
      metadata: {},
      inputStrategy: null,
      goalTemplate: "Research it",
      stages: [],
      params: h.declared,
      // What a safe run reads (`isSafeAgentRun`): the pod's own AI, no tools.
      version: 3,
      runner: null,
      tools: [],
    })),
    instantiateSession: vi.fn(
      async (i: {
        userId: string;
        workspaceId: string;
        origin?: string;
        agentIds?: string[];
        metadata?: unknown;
      }) => {
        h.instantiated.push(i as Record<string, unknown>);
        const id = randomUUID();
        await h.client!.query(
          `insert into focus_sessions (id, user_id, workspace_id, goal, status, playbook_id, origin, agent_ids, metadata, expected_outputs, started_at, updated_at, created_at)
           values ($1, $2, $3, 'Research it', 'active', $4, $5, $6, $7::jsonb, '[]'::jsonb, now(), now(), now())`,
          [
            id,
            i.userId,
            i.workspaceId,
            PLAYBOOK,
            i.origin ?? "human",
            i.agentIds ?? [],
            JSON.stringify(i.metadata ?? {}),
          ]
        );
        return { id, workspaceId: i.workspaceId, expectedOutputs: [] };
      }
    ),
  };
});
// The goal a run is filed into: its own suite reads it for real.
vi.mock("../../tracks/tracks-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTrackFiling: async (p: { trackId: string }) => ({
    trackId: p.trackId,
    projectId: "55555555-5555-4555-8555-555555555555",
    trackStage: null,
    trackName: "Migrate the site",
    methodParams: undefined,
    goal: {
      id: p.trackId,
      name: "Migrate the site",
      userId: PERSON,
      criteria: [
        {
          key: "pages",
          statement: "All 12 pages migrated",
          check: { kind: "judge" },
        },
      ],
    },
  }),
}));
vi.mock("../generate-run.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeGenerateRun: async (i: Record<string, unknown>) => {
    h.generated.push(i);
    return { run: null, generated: null };
  },
}));
// Pass-through spy: the real fill runs, the calls are counted.
vi.mock("../fill-run-params.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../fill-run-params.js")>();
  return { ...actual, fillRunParams: vi.fn(actual.fillRunParams) };
});
vi.mock("../executors/registry.js", () => ({
  resolveExecutor: () => ({
    run: async (ctx: Record<string, unknown>) => {
      h.dispatched.push(ctx);
      return { status: "running" };
    },
  }),
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async (p: Record<string, unknown>) => {
    h.posted.push(p);
    h.dispatchedAtPost.push(h.dispatched.length);
    return { messageId: randomUUID() };
  },
}));
vi.mock("../../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLinksFor: async () => [],
  resolveGrantedCapabilities: async () => [],
}));
vi.mock("../../focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async () => undefined,
}));
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => "evt",
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  channels,
  playbookRuns,
  lifecycleTransitionOutbox,
  eventOutbox,
  playbookEnrollments,
  entities,
  links,
  users,
  governanceRules,
} from "@synap/database";
import { runPlaybook, startHeldRun } from "../run-playbook.js";
import { fillRunParams } from "../fill-run-params.js";
import { acceptFromTriage } from "../../focus-sessions/triage.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WS = "44444444-4444-4444-8444-444444444444";
const PLAYBOOK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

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
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const runsOf = async (sessionId: string) =>
  (
    await q<{ id: string; status: string; created_by: string }>(
      `select id, status, created_by from playbook_runs where session_id = $1`,
      [sessionId]
    )
  ).rows;
const metadataOf = async (sessionId: string) =>
  (
    await q<{ metadata: Record<string, unknown> }>(
      `select metadata from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.metadata;

beforeAll(async () => {
  for (const t of [
    focusSessions,
    channels,
    playbookRuns,
    playbookEnrollments,
    entities,
    // A run that names nobody asks THE route for the playbook's assigned
    // agent (`resolveRunHandOff`): no assignment here, so nothing changes.
    links,
    users,
    // A safe run reads the person's rule for an earlier version.
    governanceRules,
    lifecycleTransitionOutbox,
    // The triage acceptance OWES its event (durable-events E2, FULL).
    eventOutbox,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
});

beforeEach(async () => {
  h.dispatched.length = 0;
  h.posted.length = 0;
  h.dispatchedAtPost.length = 0;
  h.declared.length = 0;
  h.executor = "is-agent";
  h.generated.length = 0;
  await h.client!.exec(
    "delete from focus_sessions; delete from channels; delete from playbook_runs;"
  );
});

describe("a run names the goal criterion it works on", () => {
  const run = (extra: object) =>
    runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentUserId: AGENT,
      ...extra,
    });
  const trackId = "66666666-6666-4666-8666-666666666666";

  it("its session is born with the goal's criterion, never required", async () => {
    h.instantiated.length = 0;
    await run({ trackId, goalCriterionKeys: ["pages"] });
    expect(h.instantiated[0]).toMatchObject({
      trackId,
      criteria: [
        {
          key: "pages",
          statement: "All 12 pages migrated",
          check: { kind: "judge" },
          required: false,
          fromGoal: trackId,
        },
      ],
    });
    // CONTROL: none named, the playbook's own list applies.
    await run({ trackId });
    expect(h.instantiated[1]).not.toHaveProperty("criteria");
  });

  it("an unknown key, or no goal to look in, starts nothing", async () => {
    h.instantiated.length = 0;
    await expect(
      run({ trackId, goalCriterionKeys: ["speed"] })
    ).rejects.toThrow(/Its criteria: pages\./);
    await expect(run({ goalCriterionKeys: ["pages"] })).rejects.toThrow(
      /trackId/
    );
    expect(h.instantiated).toEqual([]);
  });
});

describe("B6 — an agent's direct run waits for the person's acceptance", () => {
  it("is HELD when the door did not find it safe: a draft session and its room exist, but no run row and nothing dispatched", async () => {
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentUserId: AGENT,
      params: { question: "Who sells to bakeries?" },
      agentType: "researcher",
    });
    expect(r.held).toBe(true);
    expect(r.run).toBeNull();
    expect(r.session?.origin).toBe("agent");
    expect(r.session?.channelId).toBeTruthy();
    expect(h.dispatched).toHaveLength(0);
    expect(await runsOf(r.session!.id)).toHaveLength(0);
    expect((await metadataOf(r.session!.id)).heldRun).toMatchObject({
      params: { question: "Who sells to bakeries?" },
      agentType: "researcher",
    });
  });

  it("starts ONCE when the person accepts the draft, with the params and agent it was asked with", async () => {
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentUserId: AGENT,
      params: { question: "Who sells to bakeries?" },
      agentType: "researcher",
    });
    const sessionId = r.session!.id;

    const accepted = await acceptFromTriage({ sessionId, userId: PERSON });
    expect(accepted.ok).toBe(true);
    const runs = await runsOf(sessionId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "running", created_by: PERSON });
    expect(accepted).toMatchObject({
      heldRun: { status: "started", runId: runs[0]!.id },
    });
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]).toMatchObject({
      sessionId,
      channelId: r.session!.channelId,
      userId: PERSON,
      agentType: "researcher",
      input: { question: "Who sells to bakeries?", runId: runs[0]!.id },
    });
    expect((await metadataOf(sessionId)).heldRun).toBeUndefined();

    // A second acceptance (or a direct retry) starts nothing.
    expect(await acceptFromTriage({ sessionId, userId: PERSON })).toEqual({
      ok: false,
      reason: "not_pending",
    });
    expect(await startHeldRun(sessionId)).toEqual({ status: "nothing_held" });
    expect(h.dispatched).toHaveLength(1);
    expect(await runsOf(sessionId)).toHaveLength(1);
  });

  it("a SAFE run never waits: dispatched once, born accepted, nothing held to accept", async () => {
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentUserId: AGENT,
      params: { question: "Who sells to bakeries?" },
      safeRun: true,
    });
    expect(r.held).toBeUndefined();
    expect(r.run?.status).toBe("running");
    expect(r.session?.origin).toBe("agent");
    expect(h.dispatched).toHaveLength(1);
    const metadata = await metadataOf(r.session!.id);
    expect(metadata.heldRun).toBeUndefined();
    expect(metadata.triage).toMatchObject({
      acceptedBy: PERSON,
      via: "safe_run",
    });
    // Not a draft: the accept door has nothing to take.
    expect(
      await acceptFromTriage({ sessionId: r.session!.id, userId: PERSON })
    ).toEqual({ ok: false, reason: "not_pending" });
    expect(h.dispatched).toHaveLength(1);
  });

  it("CONTROL — a run nobody's agent started dispatches at once, as before", async () => {
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
    });
    expect(r.held).toBeUndefined();
    expect(r.run?.status).toBe("running");
    expect(h.dispatched).toHaveLength(1);
    expect((await metadataOf(r.session!.id)).heldRun).toBeUndefined();
  });
});

describe("a run SAYS the inputs it started with that nobody gave", () => {
  const declare = () =>
    h.declared.push(
      { name: "count", label: "Accounts", type: "number", default: 25 },
      { name: "market", label: "Market", type: "text", defaultValue: "France" }
    );
  const LINE =
    "Started with Accounts: 25 (default), Market: France (default). To use other values, run it again with them.";

  it("a run that starts at once posts ONE plain system update before it is dispatched", async () => {
    declare();
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
    });
    expect(r.run?.status).toBe("running");
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]).toMatchObject({
      role: "system",
      kind: "update",
      content: LINE,
      idempotencyKey: `run-inputs:${r.session!.id}`,
    });
    expect(h.dispatchedAtPost).toEqual([0]);
  });

  it("says nothing when the caller gave every value", async () => {
    declare();
    await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
      params: { count: 5, market: "Spain" },
    });
    expect(h.posted).toEqual([]);
  });

  it("a HELD agent run says nothing while it waits, and says it on acceptance, before the dispatch", async () => {
    declare();
    const r = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentUserId: AGENT,
      agentType: "researcher",
    });
    expect(r.held).toBe(true);
    expect(h.posted).toEqual([]);
    await acceptFromTriage({ sessionId: r.session!.id, userId: PERSON });
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]!.content).toBe(LINE);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatchedAtPost).toEqual([0]);
  });

  it("a goal override written @{arg:count} reads the default the line says was used", async () => {
    declare();
    h.instantiated.length = 0;
    await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
      goalTemplateOverride: "Find @{arg:count} accounts in @{arg:market}",
    });
    expect(h.instantiated.at(-1)).toMatchObject({
      goalOverride: "Find 25 accounts in France",
    });
  });
  it("reads the run's params ONCE for its goal override and its room line (it was read twice, three times with the funnel's own)", async () => {
    declare();
    vi.mocked(fillRunParams).mockClear();
    await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
      goalTemplateOverride: "Find @{arg:count} accounts in @{arg:market}",
    });
    // Non-vacuity: both readers of the fill ran (the override was rendered
    // with it; the room line named the defaults).
    expect(h.instantiated.at(-1)).toMatchObject({
      goalOverride: "Find 25 accounts in France",
    });
    expect(h.posted).toHaveLength(1);
    expect(vi.mocked(fillRunParams)).toHaveBeenCalledTimes(1);
  });

  describe("a goal override reads the value the run's SUBJECT answers, not the stale default", () => {
    const SUBJECT = "77777777-7777-4777-8777-777777777777";
    const declareFromSubject = () =>
      h.declared.push({
        name: "market",
        label: "Market",
        type: "text",
        default: "France",
        from: "subject.market",
      });
    const withSubject = async () => {
      await q(`delete from entities where id = $1`, [SUBJECT]);
      await q(
        `insert into entities (id, user_id, workspace_id, type, title, properties)
         values ($1, $2, $3, 'company', 'Acme', $4::jsonb)`,
        [SUBJECT, PERSON, WS, JSON.stringify({ market: "Spain" })]
      );
    };
    const run = () =>
      runPlaybook({
        playbookId: PLAYBOOK,
        workspaceId: WS,
        userId: PERSON,
        agentIds: [AGENT],
        subjectId: SUBJECT,
        goalTemplateOverride: "Find accounts in @{arg:market}",
      });

    it("the session's goal says Spain, as the room line does", async () => {
      declareFromSubject();
      await withSubject();
      h.instantiated.length = 0;
      await run();
      expect(h.posted[0]!.content).toContain("Market: Spain (from Acme)");
      expect(h.instantiated.at(-1)).toMatchObject({
        goalOverride: "Find accounts in Spain",
      });
    });

    it("the one-shot run is handed the same Spain", async () => {
      h.executor = "generate";
      declareFromSubject();
      await withSubject();
      await run();
      expect(h.generated.at(-1)).toMatchObject({
        goalOverride: "Find accounts in Spain",
      });
    });
  });
  it("the scheduled step's own resolver output (a bare {param} template, returned unchanged) reaches the funnel raw, to be rendered there", async () => {
    declare();
    h.instantiated.length = 0;
    const template = "Find about {count} accounts in {market}";
    await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: WS,
      userId: PERSON,
      agentIds: [AGENT],
      // `executePlaybookRun`'s goalResolver: `resolveTemplate` speaks only
      // {{mustache}}, so a single-brace template comes back unchanged
      // (pinned in jobs: playbook-run.goal-resolver.test.ts).
      goalTemplateOverride: template,
      goalResolver: (t: string) => t,
    });
    expect(h.instantiated.at(-1)).toMatchObject({ goalOverride: template });
  });
});
