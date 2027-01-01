/**
 * A person lets agents run ONE playbook without asking (founder decision,
 * 10 Nov 2026, proposal a01b9d46): when the run door's grant names that rule
 * (`preApprovedByRuleId`), an agent's run starts at once instead of waiting
 * as the person's draft (B6), as long as it stays what the person allowed:
 * pod data only, the pod's own AI, no other playbook. Otherwise it is held as
 * before, and the reply and the draft (`metadata.triage.heldBecause`) say
 * why. The rule is read again at the start: its version must be the
 * playbook's, and it must be the person's own (`principal_owner_id`).
 *
 * SAFE RUNS (founder decision 6207d8da, 22 Dec 2026): the same eligibility,
 * with NO rule, starts an agent's run at once when the run door found it safe
 * (`safeRun`); every case that is not safe (runs elsewhere, declares tools,
 * nests a playbook, an earlier version allowed) is held exactly as above.
 *
 * Same harness as `run-playbook.agent-draft.pglite.test.ts` (real
 * `runPlaybook` on PGlite, the executor captured), plus `governance_rules`
 * for the "an earlier version was allowed" read.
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
  playbook: {} as Record<string, unknown>,
  granted: [] as unknown[],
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
      // A run that goes elsewhere lists the person's agents, which asks
      // whether they are a pod admin (`podRoleOf`).
      workspaces: actual.workspaces as never,
      workspaceMembers: actual.workspaceMembers as never,
      podMembers: actual.podMembers as never,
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
      executor: "is-agent",
      metadata: {},
      inputStrategy: null,
      goalTemplate: "Research it",
      stages: [],
      params: [],
      version: 3,
      runner: null,
      tools: [],
      ...h.playbook,
    })),
    instantiateSession: vi.fn(
      async (i: {
        userId: string;
        workspaceId: string;
        origin?: string;
        agentIds?: string[];
        metadata?: unknown;
      }) => {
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
vi.mock("../executors/registry.js", () => ({
  resolveExecutor: () => ({
    run: async (ctx: Record<string, unknown>) => {
      h.dispatched.push(ctx);
      return { status: "running" };
    },
  }),
}));
vi.mock("../../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLinksFor: async () => [],
  resolveGrantedCapabilities: async () => h.granted,
}));
vi.mock("../../focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async () => undefined,
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => "evt",
}));

import { SQL, is } from "drizzle-orm";
import {
  getTableConfig,
  PgTable as PgTableClass,
  type PgTable,
} from "drizzle-orm/pg-core";
import * as database from "@synap/database";
import { runPlaybook } from "../run-playbook.js";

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
  // Every table of the schema: the run reads the assigned agent (`links`),
  // a runner's agents (`resolveRunner`: members, pod members, apps) and the
  // person's rule (`governance_rules`).
  const seen = new Set<string>();
  for (const t of Object.values(database)) {
    if (!is(t, PgTableClass)) continue;
    const name = getTableConfig(t as PgTable).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(t as PgTable));
  }
});

beforeEach(async () => {
  h.dispatched.length = 0;
  h.playbook = {};
  h.granted = [];
  await h.client!.exec(
    "delete from focus_sessions; delete from channels; delete from playbook_runs; delete from governance_rules;"
  );
});

const RULE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_PERSON = "55555555-5555-4555-8555-555555555555";

/** The person's rule letting agents run the playbook at `version`. */
const allow = (version: number, owner = PERSON, id = RULE) =>
  q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by, target_subject_id, target_subject_version, principal_owner_id)
     values ($1, 'any', 'pod', 'action', 'playbook.run', 'auto', 'user:x', $2, $3, $4)`,
    [id, PLAYBOOK, version, owner]
  );

const agentRun = (preApprovedByRuleId?: string, safeRun?: boolean) =>
  runPlaybook({
    playbookId: PLAYBOOK,
    workspaceId: WS,
    userId: PERSON,
    agentUserId: AGENT,
    params: { question: "Who sells to bakeries?" },
    ...(preApprovedByRuleId ? { preApprovedByRuleId } : {}),
    ...(safeRun ? { safeRun: true } : {}),
  });
/** An agent's run the run door found safe, with no rule. */
const safeAgentRun = () => agentRun(undefined, true);

describe("an agent's run of a playbook the person allowed beforehand", () => {
  beforeEach(() => allow(3));

  it("starts at once: run row running, dispatched once, born accepted under the rule", async () => {
    const r = await agentRun(RULE);
    expect(r.held).toBeUndefined();
    expect(r.run?.status).toBe("running");
    expect(h.dispatched).toHaveLength(1);
    expect(await runsOf(r.session!.id)).toHaveLength(1);
    // Still the agent's start (origin), but accepted in advance by the rule.
    expect(r.session?.origin).toBe("agent");
    const metadata = await metadataOf(r.session!.id);
    expect(metadata.heldRun).toBeUndefined();
    expect(metadata.triage).toMatchObject({
      acceptedBy: PERSON,
      preApprovedByRuleId: RULE,
    });
  });

  it("CONTROL — without the rule, and not found safe by the door (or asked to stay a draft), the same run is held as the person's draft", async () => {
    const r = await agentRun();
    expect(r.held).toBe(true);
    expect(r.heldBecause).toBeUndefined();
    expect((await metadataOf(r.session!.id)).triage).toBeUndefined();
    expect(h.dispatched).toHaveLength(0);
    expect(await runsOf(r.session!.id)).toHaveLength(0);
  });

  it("is held, and says so on the draft, when the person allowed an EARLIER version", async () => {
    await h.client!.exec("delete from governance_rules");
    await allow(2);
    const r = await agentRun();
    expect(r).toMatchObject({ held: true, heldBecause: "version_changed" });
    expect((await metadataOf(r.session!.id)).triage).toEqual({
      heldBecause: "version_changed",
    });
    expect(h.dispatched).toHaveLength(0);
  });

  it("another person's rule for an earlier version says nothing about this person's run", async () => {
    await h.client!.exec("delete from governance_rules");
    await allow(2, OTHER_PERSON);
    const r = await agentRun();
    expect(r.held).toBe(true);
    expect(r.heldBecause).toBeUndefined();
  });

  it("is held when the playbook changed between the run door's check and the start", async () => {
    // The door matched the rule at version 3; the playbook now reads version 4.
    h.playbook = { version: 4 };
    const r = await agentRun(RULE);
    expect(r).toMatchObject({ held: true, heldBecause: "version_changed" });
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held, with no reason, when the rule is gone since the door's check", async () => {
    await h.client!.exec("delete from governance_rules");
    const r = await agentRun(RULE);
    expect(r.held).toBe(true);
    expect(r.heldBecause).toBeUndefined();
  });

  it("is held when the playbook uses tools beyond pod data (a capability, an intent, a web read, a grants link)", async () => {
    for (const [playbook, granted] of [
      [{ tools: ["gmail"] }, []],
      [{ tools: ["send_email"] }, []],
      [{ tools: ["get_entity", "web_search"] }, []],
      [{}, [{ kind: "tool", id: "gmail", name: "Gmail" }]],
    ] as const) {
      h.playbook = playbook as Record<string, unknown>;
      h.granted = [...granted];
      const r = await agentRun(RULE);
      expect(r).toMatchObject({ held: true, heldBecause: "declares_tools" });
    }
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held when the run goes to another agent or computer", async () => {
    for (const playbook of [
      { executor: "external-agent" },
      { runner: { role: "coder", computer: "devbox" } },
      { stages: [{ key: "s", title: "S", runner: { engine: "claude-code" } }] },
    ]) {
      h.playbook = playbook;
      const r = await agentRun(RULE);
      expect(r).toMatchObject({ held: true, heldBecause: "runs_elsewhere" });
    }
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held when a step runs another playbook", async () => {
    h.playbook = {
      stages: [
        { key: "s", title: "S", uses: { playbookId: RULE, version: 1 } },
      ],
    };
    const r = await agentRun(RULE);
    expect(r).toMatchObject({ held: true, heldBecause: "runs_other_playbook" });
  });

  it("Synap AI as the runner, a step done by the run's own runner, and pod-data run tools still start at once", async () => {
    h.playbook = {
      runner: ["synap_ai", { synapAi: { persona: "researcher" } }],
      tools: ["get_entity", "synap_list_sessions", "update_document"],
      stages: [
        { key: "s", title: "S", runner: "self", tools: ["update_document"] },
      ],
    };
    const r = await agentRun(RULE);
    expect(r.held).toBeUndefined();
    expect(h.dispatched).toHaveLength(1);
  });
});

describe("SAFE RUNS — an agent's run on the pod's own data and AI starts with no rule (founder 6207d8da)", () => {
  it("starts at once: run row running, dispatched once, born accepted as a safe run under no rule", async () => {
    const r = await safeAgentRun();
    expect(r.held).toBeUndefined();
    expect(r.run?.status).toBe("running");
    expect(h.dispatched).toHaveLength(1);
    expect(await runsOf(r.session!.id)).toHaveLength(1);
    // Still the agent's start (origin), accepted at birth.
    expect(r.session?.origin).toBe("agent");
    const metadata = await metadataOf(r.session!.id);
    expect(metadata.heldRun).toBeUndefined();
    expect(metadata.triage).toMatchObject({
      acceptedBy: PERSON,
      via: "safe_run",
    });
    expect(metadata.triage).not.toHaveProperty("preApprovedByRuleId");
  });

  it("Synap AI as the runner, a step done by the run's own runner, and pod-data run tools are safe", async () => {
    h.playbook = {
      runner: ["synap_ai", { synapAi: { persona: "researcher" } }],
      tools: ["get_entity", "synap_list_sessions", "update_document"],
      stages: [
        { key: "s", title: "S", runner: "self", tools: ["update_document"] },
      ],
    };
    const r = await safeAgentRun();
    expect(r.held).toBeUndefined();
    expect(h.dispatched).toHaveLength(1);
  });

  it("is held when it declares a tool beyond pod data, with no reason (no rule of the person's was broken)", async () => {
    for (const [playbook, granted] of [
      [{ tools: ["gmail"] }, []],
      [{ tools: ["send_email"] }, []],
      [{ tools: ["get_entity", "web_search"] }, []],
      [{}, [{ kind: "tool", id: "gmail", name: "Gmail" }]],
    ] as const) {
      h.playbook = playbook as Record<string, unknown>;
      h.granted = [...granted];
      const r = await safeAgentRun();
      expect(r.held).toBe(true);
      expect(r.heldBecause).toBeUndefined();
      expect((await metadataOf(r.session!.id)).heldRun).toBeTruthy();
    }
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held when the run goes to another agent or computer", async () => {
    for (const playbook of [
      { executor: "external-agent" },
      { runner: { role: "coder", computer: "devbox" } },
      { stages: [{ key: "s", title: "S", runner: { engine: "claude-code" } }] },
    ]) {
      h.playbook = playbook;
      const r = await safeAgentRun();
      expect(r.held).toBe(true);
    }
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held when a step runs another playbook", async () => {
    h.playbook = {
      stages: [
        { key: "s", title: "S", uses: { playbookId: RULE, version: 1 } },
      ],
    };
    const r = await safeAgentRun();
    expect(r.held).toBe(true);
    expect(h.dispatched).toHaveLength(0);
  });

  it("is held, and says so, when the person allowed an EARLIER version: that rule asks again", async () => {
    await allow(2);
    const r = await safeAgentRun();
    expect(r).toMatchObject({ held: true, heldBecause: "version_changed" });
    expect(h.dispatched).toHaveLength(0);
  });
});
