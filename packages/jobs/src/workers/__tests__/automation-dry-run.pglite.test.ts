/**
 * The automation DRY RUN (decision 1a016724 R2, plan f051d7d0): one run of an
 * automation, walked by THE executor in its dry mode (`previewAutomationRun`),
 * on real Postgres (PGlite, every table of the schema).
 *
 * Pinned:
 *   1. a dry run changes NO row in ANY table (every table fingerprinted before
 *      and after), over a flow that holds every step type that writes, waits,
 *      starts something or reaches outside;
 *   2. it makes NO call outside: the HTTP door, the AI/capability router, the
 *      notification door, the session door, the fan-out and the job queue are
 *      counted, and stay at zero, while each step says what it WOULD call;
 *   3. the preview MATCHES what the live run then does on the same trigger:
 *      the same branch taken and skipped, the same record edited to the same
 *      values (before/after), the same state written, the same notification;
 *   4. CONTROL: the live run of the same flow does call out (the stubs are
 *      reached), so a zero in (2) is the dry mode, not a dead stub.
 *
 * Stubbed (each a door with its own suite): session open/close, run
 * narration, the fan-out, the HTTP fetch, the capability router, the
 * notification door. The governance verdict and the walk are real.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    calls: {
      fetch: 0,
      router: 0,
      capability: 0,
      notification: 0,
      sessionOpen: 0,
      sideEffects: 0,
      boss: 0,
      proposals: 0,
    },
    /** What was filed: the space a proposal waits in. */
    filed: [] as Array<{
      workspaceId: string | null;
      subjectUserId?: string | null;
      data?: Record<string, unknown>;
    }>,
    /** What reached the verb router through the role and link steps. */
    dispatched: [] as Array<{ verbId?: string; workspaceId: string | null }>,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    openRunSession: async () => {
      h.calls.sessionOpen += 1;
      return { sessionId: randomUUID(), reused: false };
    },
    // The proposal row (its own suite): this DDL has no constraints or
    // defaults the real insert relies on. Counted, so a dry run that filed
    // one would show.
    insertPendingProposal: async (input: { workspaceId: string | null }) => {
      h.calls.proposals += 1;
      h.filed.push(input);
      return { proposal: { id: randomUUID() }, deduped: false };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    // The real owe, counted; its delivery is events' own suite.
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      h.calls.sideEffects += 1;
      return actual.oweEvent(...args);
    },
    dispatchOwed: async () => 0,
    dispatchLifecycleTransition: async () => undefined,
    getBoss: () => {
      h.calls.boss += 1;
      return { send: async () => "job" };
    },
  };
});
vi.mock("@synap/shared-utils", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    safePublicFetch: async () => {
      h.calls.fetch += 1;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
});
vi.mock("../capability-dispatch.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runVerbOnRouter: async () => {
      h.calls.router += 1;
      return "generated text";
    },
    dispatchViaCapabilityRouter: async () => {
      h.calls.capability += 1;
      return { kind: "run", result: { ok: true } };
    },
  };
});
vi.mock("../../utils/notification-creator.js", () => ({
  createNotificationViaService: async () => {
    h.calls.notification += 1;
    return randomUUID();
  },
}));
vi.mock("../../utils/realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  handleAutomationExecute,
  previewAutomationRun,
} from "../automation-executor.js";
import { AUTOMATION_WRITE_NEEDS_SPACE } from "../../utils/automation-governance.js";
import { moveStatusFromAutomation } from "../../utils/lifecycle-move.js";
import { decideAutomationWrite } from "../../utils/automation-governance.js";
import { registerCapabilityExecutor } from "../capability-dispatch.js";
import { executeEntityReadStep } from "../steps/entity-lookup.js";
import { messageInputWithoutRecord } from "../../utils/withheld-record.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const TABLES: string[] = Object.values(schema)
  .filter((v) => is(v, PgTable))
  .map((t) => getTableConfig(t as PgTable).name);

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Every table's content, fingerprinted: any insert, update or delete shows. */
async function fingerprint(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of [...new Set(TABLES)].sort()) {
    const r = await q<{ n: number; h: string | null }>(
      `select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h from "${name}" t`
    );
    out[name] = `${r.rows[0]!.n}:${r.rows[0]!.h}`;
  }
  return out;
}

const WS = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";
const DEAL = "44444444-4444-4444-8444-444444444444";
const CHILD = "55555555-5555-4555-8555-555555555555";
const AGENT = "66666666-6666-4666-8666-666666666666";
const ELSEWHERE = "77777777-7777-4777-8777-777777777777";
const FOREIGN = "88888888-8888-4888-8888-888888888888";

type Node = { id: string; type: string; data: Record<string, unknown> };

function chain(nodes: Node[], extraEdges: Array<Record<string, unknown>> = []) {
  const all: Node[] = [{ id: "t", type: "trigger", data: {} }, ...nodes];
  const edges = all.slice(1).map((n, i) => ({
    id: `e${i}`,
    source: all[i]!.id,
    target: n.id,
  }));
  return { nodes: all, edges: [...edges, ...extraEdges] };
}

/** Every step type that writes, waits, starts something or reaches outside. */
const EVERY_EFFECT = chain([
  { id: "read", type: "query", data: { profileSlug: "deal", limit: 5 } },
  {
    id: "create",
    type: "output",
    data: {
      outputType: "entity_create",
      config: {
        profileSlug: "note",
        title: "About {{trigger.payload.data.name}}",
      },
    },
  },
  {
    id: "edit",
    type: "output",
    data: {
      outputType: "entity_update",
      config: { entityId: DEAL, title: "{{trigger.payload.data.name}}" },
    },
  },
  {
    id: "edit-new",
    type: "output",
    data: {
      outputType: "entity_update",
      config: {
        entityId: "{{steps.create.output.entityId}}",
        title: "Renamed",
      },
    },
  },
  {
    id: "state",
    type: "output",
    data: {
      outputType: "set_state",
      config: { lastName: "{{trigger.payload.data.name}}" },
    },
  },
  {
    id: "notify",
    type: "output",
    data: {
      outputType: "notification",
      config: { title: "Deal", body: "{{trigger.payload.data.name}} moved" },
    },
  },
  {
    id: "post",
    type: "output",
    data: { outputType: "channel_message", config: { content: "hello" } },
  },
  {
    id: "hook",
    type: "output",
    data: {
      outputType: "webhook",
      config: { url: "https://hooks.example.com/in", body: { a: 1 } },
    },
  },
  {
    id: "call",
    type: "fetch",
    data: {
      method: "GET",
      url: "https://api.example.com/items/{{trigger.payload.data.name}}",
      headers: {},
      body: "",
    },
  },
  {
    id: "ai",
    type: "command",
    data: {
      commandTitle: "Summarise",
      inputMapping: { name: "{{trigger.payload.data.name}}" },
    },
  },
  { id: "skill", type: "skill", data: { skillId: "enrich" } },
  {
    id: "cap",
    type: "capability",
    data: { verbId: "mail.send", inputMapping: { to: "a@b.c" } },
  },
  {
    id: "pb",
    type: "playbook_run",
    data: { playbookName: "Follow up", mode: "propose" },
  },
  { id: "sub", type: "sub_automation", data: { automationId: CHILD } },
  {
    id: "claim",
    type: "claim",
    data: { namespace: "deal", key: "{{trigger.payload.data.name}}" },
  },
  { id: "wait", type: "delay", data: { duration: "1h" } },
  {
    id: "after-wait",
    type: "output",
    data: { outputType: "set_state", config: { afterWait: true } },
  },
]);

/** A branch, an edit, a state write and a notification: what parity compares. */
const BRANCHED = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "hot",
      type: "condition",
      data: { expression: "trigger.payload.data.score > 5" },
    },
    {
      id: "rename",
      type: "output",
      data: {
        outputType: "entity_update",
        config: { entityId: DEAL, title: "Hot: {{trigger.payload.data.name}}" },
      },
    },
    {
      id: "remember",
      type: "output",
      data: {
        outputType: "set_state",
        config: { hot: "{{trigger.payload.data.name}}" },
      },
    },
    {
      id: "tell",
      type: "output",
      data: {
        outputType: "notification",
        config: { title: "Hot deal", body: "{{trigger.payload.data.name}}" },
      },
    },
    {
      id: "cold",
      type: "output",
      data: { outputType: "set_state", config: { cold: true } },
    },
  ],
  edges: [
    { id: "e1", source: "t", target: "hot" },
    { id: "e2", source: "hot", target: "rename", sourceHandle: "yes" },
    { id: "e3", source: "rename", target: "remember" },
    { id: "e4", source: "remember", target: "tell" },
    { id: "e5", source: "hot", target: "cold", sourceHandle: "no" },
  ],
};

const PAYLOAD = {
  eventType: "entity.update.completed",
  subjectId: DEAL,
  data: { name: "Acme", score: 9 },
  userId: OWNER,
  timestamp: "2026-12-17T10:00:00.000Z",
};

async function automation(flow: unknown): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, metadata, state, status, success_count, failure_count, run_count, version)
     values ($1, $2, $3, $4, 'event', '{"eventPattern":"entity.update.completed"}'::jsonb, $5::jsonb, '{}'::jsonb, '{}'::jsonb, 'active', 0, 0, 0, 1)`,
    [id, WS, OWNER, `rule-${id}`, JSON.stringify(flow)]
  );
  return id;
}

async function row(id: string) {
  const r = await q<Record<string, unknown>>(
    "select * from automations where id = $1",
    [id]
  );
  // Drizzle's camelCase row, as the door hands it.
  const raw = r.rows[0]!;
  return {
    id: raw.id,
    workspaceId: raw.workspace_id,
    createdBy: raw.created_by,
    agentUserId: raw.agent_user_id ?? null,
    name: raw.name,
    description: raw.description ?? null,
    triggerType: raw.trigger_type,
    triggerConfig: raw.trigger_config,
    flowDefinition: raw.flow_definition,
    status: raw.status,
    errorMessage: null,
    version: raw.version,
    approvedByUserId: raw.approved_by_user_id ?? null,
    approvedDefinitionHash: raw.approved_definition_hash ?? null,
    lastRunAt: null,
    nextRunAt: null,
    runCount: 0,
    successCount: 0,
    failureCount: 0,
    state: raw.state ?? {},
    metadata: raw.metadata ?? {},
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Parameters<typeof previewAutomationRun>[0]["automation"];
}

const preview = async (automationId: string, producer?: string) =>
  previewAutomationRun({
    automation: await row(automationId),
    workspaceId: WS,
    triggerPayload: PAYLOAD,
    subjectEntityId: DEAL,
    triggeredBy: OWNER,
    ...(producer ? { producerAgentUserId: producer } : {}),
  });

async function liveRun(
  automationId: string,
  producer?: string,
  payload: Record<string, unknown> = PAYLOAD,
  subject: string | null = DEAL
): Promise<string> {
  const runId = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, subject_entity_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, 'running', 0, now())`,
    [runId, automationId, WS, subject, OWNER, JSON.stringify(payload)]
  );
  await handleAutomationExecute({
    data: {
      runId,
      automationId,
      workspaceId: WS,
      automationContext: {
        automationRunId: runId,
        automationId,
        chainDepth: 0,
      },
      ...(producer ? { producerAgentUserId: producer } : {}),
    } as never,
  });
  return runId;
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
  // What an owed fact's key is deduped on (0502).
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  // The kinds a create step saves.
  for (const slug of ["note", "bookmark"]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope) values ($1, $2, $2, 'kind', true, 'system', 'workspace')`,
      [randomUUID(), slug]
    );
  }
}, 180_000);

beforeEach(async () => {
  for (const k of Object.keys(h.calls) as Array<keyof typeof h.calls>) {
    h.calls[k] = 0;
  }
  h.filed = [];
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_step_runs; delete from automation_claims; delete from users; delete from workspace_members; delete from pod_members; delete from entities;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, OWNER]
  );
  // What a run in no space asks of its person.
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'a@x.test', 'agent', $2)`,
    [AGENT, OWNER]
  );
  await q(
    `insert into entities (id, workspace_id, user_id, type, title, properties) values ($1, $2, $3, 'deal', 'Old name', '{}'::jsonb)`,
    [DEAL, WS, OWNER]
  );
  // A record in a space this run does not happen in.
  await q(
    `insert into entities (id, workspace_id, user_id, type, title, properties) values ($1, $2, $3, 'deal', 'Secret name', '{"price": 9}'::jsonb)`,
    [FOREIGN, ELSEWHERE, OWNER]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, version)
     values ($1, $2, $3, 'Child', 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', 1)`,
    [CHILD, WS, OWNER]
  );
});

describe("a dry run writes nothing and calls nothing outside", () => {
  it("leaves every table byte-identical over a flow with every effect step", async () => {
    const a = await automation(EVERY_EFFECT);
    const before = await fingerprint();

    const report = await preview(a);

    expect(await fingerprint()).toEqual(before);
    // Every step was walked: none was cut short by a write.
    expect(report.steps.map((s) => s.nodeId)).toEqual(
      EVERY_EFFECT.nodes.slice(1).map((n) => n.id)
    );
    expect(report.outcome).toBe("completed");
  });

  it("makes no outside call, and says what it would call instead", async () => {
    const a = await automation(EVERY_EFFECT);

    const report = await preview(a);

    expect(h.calls).toEqual({
      fetch: 0,
      router: 0,
      capability: 0,
      notification: 0,
      sessionOpen: 0,
      sideEffects: 0,
      boss: 0,
      proposals: 0,
    });
    const by = (id: string) => report.steps.find((s) => s.nodeId === id)!;
    expect(by("call").outsideCall).toEqual({
      service: "api.example.com",
      detail: expect.stringContaining(
        "would call GET https://api.example.com/items/Acme"
      ),
    });
    expect(by("hook").outsideCall?.service).toBe("hooks.example.com");
    expect(by("ai").outsideCall?.service).toMatch(/AI/);
    expect(by("ai").aiDispatch).toBe(true);
    expect(by("cap").outsideCall?.service).toBe("mail.send");
    expect(by("pb").approval).toBe("needs_approval");
    expect(by("wait").summary).toMatch(/wait 1h/);
    // The walk goes on past the delay, as the resumed run would.
    expect(by("after-wait").status).toBe("would_do");
    // Every step carries the act type, unknown until acts are classified.
    expect(new Set(report.steps.map((s) => s.actType))).toEqual(
      new Set(["unknown"])
    );
  });

  it("says what each write would be: a create, an edit with before/after, an edit of the new record", async () => {
    const a = await automation(EVERY_EFFECT);

    const report = await preview(a);
    const by = (id: string) => report.steps.find((s) => s.nodeId === id)!;

    expect(by("read").status).toBe("ran");
    expect(by("create")).toMatchObject({
      status: "would_do",
      approval: "auto",
      write: {
        kind: "create",
        target: { type: "entity", profileSlug: "note", title: "About Acme" },
      },
    });
    expect(by("edit")).toMatchObject({
      status: "would_do",
      approval: "auto",
      write: {
        kind: "update",
        target: { id: DEAL, title: "Old name" },
        before: { title: "Old name" },
        after: { title: "Acme" },
      },
    });
    // The record step "create" would make: named, never looked up.
    const placeholder = by("create").write!.target.id!;
    expect(report.placeholders[placeholder]).toBe("create");
    expect(by("edit-new").write).toMatchObject({
      target: { id: placeholder, createdByNodeId: "create" },
      before: null,
      after: { title: "Renamed" },
    });
    expect(by("state").write).toMatchObject({
      kind: "state",
      before: { lastName: null },
      after: { lastName: "Acme" },
    });
  });
});

describe("an automation that asks first: its sends wait for the owner's yes", () => {
  const SENDS = chain([
    {
      id: "hook",
      type: "output",
      data: {
        outputType: "webhook",
        config: { url: "https://hooks.example.com/in", body: { a: 1 } },
      },
    },
    {
      id: "post-call",
      type: "fetch",
      data: {
        method: "POST",
        url: "https://api.example.com/items",
        headers: {},
        body: "{}",
      },
    },
    {
      id: "read-call",
      type: "fetch",
      data: {
        method: "GET",
        url: "https://api.example.com/items",
        headers: {},
        body: "",
      },
    },
    {
      id: "post",
      type: "output",
      data: { outputType: "channel_message", config: { content: "hi" } },
    },
    {
      id: "wake",
      type: "output",
      data: {
        outputType: "channel_message",
        config: { content: "hi", wakeAgent: true },
      },
    },
  ]);

  it("each send says it would ask first; a read runs; a wake stays refused; nothing is filed or called", async () => {
    const a = await automation(SENDS);
    await q(
      `update automations set metadata = '{"governance":{"forceProposeWrites":true}}'::jsonb where id = $1`,
      [a]
    );

    const report = await preview(a);
    const by = (id: string) => report.steps.find((s) => s.nodeId === id)!;

    expect(h.calls.fetch).toBe(0);
    expect(h.calls.proposals).toBe(0);
    expect(by("hook")).toMatchObject({
      approval: "needs_approval",
      summary: "Would ask you before sending a webhook to hooks.example.com.",
    });
    expect(by("post-call")).toMatchObject({
      approval: "needs_approval",
      summary:
        "Would ask you before calling POST https://api.example.com/items.",
    });
    expect(by("read-call").approval).toBe("auto");
    expect(by("post")).toMatchObject({
      approval: "needs_approval",
      summary: expect.stringMatching(/^Would ask you before posting a message/),
    });
    expect(by("wake").approval).toBe("blocked");
  });
});

describe("the preview matches what the live run then does", () => {
  it("takes the same branch, edits the same record to the same values, writes the same state", async () => {
    const a = await automation(BRANCHED);

    const report = await preview(a);
    expect(report.outcome).toBe("completed");
    const by = (id: string) => report.steps.find((s) => s.nodeId === id)!;
    expect(by("cold").status).toBe("skipped");
    expect(by("hot").status).toBe("ran");

    const runId = await liveRun(a);

    // Same verdict.
    const run = await q<{ status: string }>(
      "select status from automation_runs where id = $1",
      [runId]
    );
    expect(run.rows[0]!.status).toBe(report.outcome);

    // Same steps done, same steps skipped.
    const steps = await q<{ node_id: string; status: string }>(
      "select node_id, status from automation_step_runs where run_id = $1",
      [runId]
    );
    const live = Object.fromEntries(
      steps.rows.map((r) => [r.node_id, r.status])
    );
    for (const s of report.steps) {
      expect(live[s.nodeId]).toBe(
        s.status === "skipped" ? "skipped" : "completed"
      );
    }
    expect(Object.keys(live).sort()).toEqual(
      report.steps.map((s) => s.nodeId).sort()
    );

    // The edit landed as previewed.
    const deal = await q<{ title: string }>(
      "select title from entities where id = $1",
      [DEAL]
    );
    expect(deal.rows[0]!.title).toBe(by("rename").write!.after!.title);
    expect(by("rename").write!.before).toEqual({ title: "Old name" });

    // The state landed as previewed.
    const state = await q<{ state: Record<string, unknown> }>(
      "select state from automations where id = $1",
      [a]
    );
    expect(state.rows[0]!.state).toMatchObject(by("remember").write!.after!);

    // The notification the preview named was sent, once.
    expect(by("tell").write?.after).toEqual({
      title: "Hot deal",
      body: "Acme",
    });
    expect(h.calls.notification).toBe(1);
  });

  it("CONTROL: the live run of a flow that calls out does reach the stubbed doors", async () => {
    const a = await automation(
      chain([
        {
          id: "call",
          type: "fetch",
          data: {
            method: "GET",
            url: "https://api.example.com/x",
            headers: {},
            body: "",
          },
        },
      ])
    );

    await preview(a);
    expect(h.calls.fetch).toBe(0);

    await liveRun(a);
    expect(h.calls.fetch).toBe(1);
  });
});

describe("what the preview reads and decides, as the run would", () => {
  it("an agent-produced trigger: the preview's verdict is the run's verdict", async () => {
    const a = await automation(
      chain([
        {
          id: "rename",
          type: "output",
          data: {
            outputType: "entity_update",
            config: { entityId: DEAL, title: "By agent" },
          },
        },
      ])
    );

    const report = await preview(a, AGENT);
    const step = report.steps.find((st) => st.nodeId === "rename")!;
    // The producer reached the gate: the confused-deputy verdict, never the
    // owner's plain grant (an owner write with no producer is "auto").
    const ownerOnly = (await preview(a)).steps.find(
      (st) => st.nodeId === "rename"
    )!;
    expect(ownerOnly.approval).toBe("auto");

    const runId = await liveRun(a, AGENT);
    const live = (
      await q<{
        status: string;
        output: Record<string, unknown> | null;
        error_message: string | null;
      }>(
        "select status, output, error_message from automation_step_runs where run_id = $1 and node_id = 'rename'",
        [runId]
      )
    ).rows[0]!;
    const deal = await q<{ title: string }>(
      "select title from entities where id = $1",
      [DEAL]
    );
    // The live step's own record says what happened; the preview said the same.
    const said = JSON.stringify({ preview: step.approval, live });
    if (step.approval === "auto") {
      expect(live.status, said).toBe("completed");
      expect(deal.rows[0]!.title).toBe("By agent");
    } else if (step.approval === "needs_approval") {
      expect(live.status, said).toBe("completed");
      expect(live.output?.status, said).toBe("proposed");
      expect(h.calls.proposals, said).toBe(1);
      expect(deal.rows[0]!.title).toBe("Old name");
    } else {
      expect(step.approval).toBe("blocked");
      expect(live.status, said).toBe("blocked_by_policy");
      expect(deal.rows[0]!.title).toBe("Old name");
    }
  });

  it("never shows a record outside the run's space", async () => {
    const a = await automation(
      chain([
        {
          id: "peek",
          type: "output",
          data: {
            outputType: "entity_update",
            config: { entityId: FOREIGN, properties: { price: 1 } },
          },
        },
      ])
    );

    const report = await preview(a);
    const step = report.steps.find((st) => st.nodeId === "peek")!;
    expect(JSON.stringify(step)).not.toContain("Secret name");
    expect(step.write?.before).toEqual({ price: null });
    expect(step.summary).toMatch(/could not be read/);
  });

  it("previews each loop item's effect steps, writing nothing", async () => {
    const a = await automation({
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "each",
          type: "loop",
          data: {
            iteratorExpression: "trigger.payload.data.items",
            itemVariable: "item",
          },
        },
        {
          id: "tell",
          type: "output",
          data: {
            outputType: "notification",
            config: { title: "Item", body: "{{loop.item}}" },
          },
        },
      ],
      edges: [
        { id: "e1", source: "t", target: "each" },
        { id: "e2", source: "each", target: "tell" },
      ],
    });
    const before = await fingerprint();

    const report = await previewAutomationRun({
      automation: await row(a),
      workspaceId: WS,
      triggerPayload: { ...PAYLOAD, data: { items: ["x", "y"] } },
      subjectEntityId: DEAL,
      triggeredBy: OWNER,
    });

    expect(await fingerprint()).toEqual(before);
    expect(h.calls.notification).toBe(0);
    expect(report.steps.map((st) => [st.nodeId, st.iteration])).toEqual([
      ["each", undefined],
      ["tell", 0],
      ["tell", 1],
    ]);
    expect(
      report.steps
        .filter((st) => st.nodeId === "tell")
        .map((st) => st.write?.after?.body)
    ).toEqual(["x", "y"]);
  });
});

describe("a loop's body may compute and choose (L-loop)", () => {
  it("each invoice's balance is computed per item, and only the one still owed gets the reminder", async () => {
    const a = await automation({
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "each",
          type: "loop",
          data: {
            iteratorExpression: "trigger.payload.data.invoices",
            itemVariable: "item",
          },
        },
        {
          id: "balance",
          type: "compute",
          data: {
            operation: "subtract",
            left: "{{loop.item.amount}}",
            right: "{{loop.item.received}}",
          },
        },
        {
          id: "owed",
          type: "condition",
          data: { expression: "steps.balance.output.result > 0" },
        },
        {
          id: "who",
          type: "select",
          data: {
            when: "{{loop.item.vip}}",
            ifTrue: "{{loop.item.contact}}",
            ifFalse: "{{loop.item.accounts}}",
          },
        },
        {
          id: "remind",
          type: "output",
          data: {
            outputType: "notification",
            config: {
              title: "Still owed",
              body: "{{steps.balance.output.result}} to {{steps.who.output.value}}",
            },
          },
        },
      ],
      edges: [
        { id: "e1", source: "t", target: "each" },
        { id: "e2", source: "each", target: "balance" },
        { id: "e3", source: "balance", target: "owed" },
        { id: "e4", source: "owed", target: "who" },
        { id: "e5", source: "who", target: "remind" },
      ],
    });

    const report = await previewAutomationRun({
      automation: await row(a),
      workspaceId: WS,
      triggerPayload: {
        ...PAYLOAD,
        data: {
          invoices: [
            {
              amount: 1000,
              received: 1000,
              vip: false,
              contact: "c1",
              accounts: "a1",
            },
            {
              amount: 2500,
              received: 1000,
              vip: true,
              contact: "c2",
              accounts: "a2",
            },
            {
              amount: 500,
              received: 600,
              vip: false,
              contact: "c3",
              accounts: "a3",
            },
          ],
        },
      },
      subjectEntityId: DEAL,
      triggeredBy: OWNER,
    });

    expect(report.steps.some((st) => st.status === "failed")).toBe(false);
    // The balance is computed for EACH item, inside the loop.
    expect(
      report.steps
        .filter((st) => st.nodeId === "balance")
        .map((st) => st.iteration)
    ).toEqual([0, 1, 2]);
    // Only the second invoice is still owed; its VIP contact is chosen.
    const reminders = report.steps.filter((st) => st.nodeId === "remind");
    expect(reminders.map((st) => st.iteration)).toEqual([1]);
    expect(reminders[0]!.write?.after?.body).toBe("1500 to c2");
  });
});

// ── A run in no space, and the one space its automation saves to ─────────────

/** WS is the chosen space; ELSEWHERE is a third one. */
const MINE = "99999999-9999-4999-8999-999999999999";
const THEIRS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STRANGER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("a run in no space saves to the space its automation names", () => {
  beforeEach(async () => {
    await h.client!.exec(
      "delete from event_outbox; delete from governance_rules; delete from proposals;"
    );
    for (const [id, owner] of [
      [MINE, OWNER],
      [THEIRS, STRANGER],
    ]) {
      await q(
        `insert into entities (id, workspace_id, user_id, type, title, properties) values ($1, NULL, $2, 'deal', 'Loose', '{}'::jsonb)`,
        [id, owner]
      );
    }
  });

  const CREATE: Node = {
    id: "w",
    type: "output",
    data: {
      outputType: "entity_create",
      config: { profileSlug: "note", title: "Saved" },
    },
  };
  const retitle = (entityId: string): Node => ({
    id: "w",
    type: "output",
    data: { outputType: "entity_update", config: { entityId, title: "New" } },
  });

  /** An all-spaces automation; `runSpace` null is a run in no space. */
  async function runIt(
    node: Node,
    opts: { save?: string; agent?: string; runSpace?: string | null } = {}
  ) {
    const id = randomUUID();
    const runSpace = opts.runSpace ?? null;
    await q(
      `insert into automations (id, workspace_id, created_by, agent_user_id, name, trigger_type, trigger_config, flow_definition, metadata, state, status, success_count, failure_count, run_count, version)
       values ($1, NULL, $2, $3, $4, 'event', $5::jsonb, $6::jsonb, '{}'::jsonb, '{}'::jsonb, 'active', 0, 0, 0, 1)`,
      [
        id,
        OWNER,
        opts.agent ?? null,
        `rule-${id}`,
        JSON.stringify({
          eventPattern: "entity.update.completed",
          ...(opts.save ? { saveWorkspaceId: opts.save } : {}),
        }),
        JSON.stringify(chain([node])),
      ]
    );
    const report = await previewAutomationRun({
      automation: await row(id),
      workspaceId: runSpace as never,
      triggerPayload: PAYLOAD,
      subjectEntityId: null as never,
      triggeredBy: OWNER,
    });
    const runId = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
       values ($1, $2, $3, $4, $5::jsonb, 'running', 0, now())`,
      [runId, id, runSpace, OWNER, JSON.stringify(PAYLOAD)]
    );
    await handleAutomationExecute({
      data: {
        runId,
        automationId: id,
        workspaceId: runSpace,
        automationContext: {
          automationRunId: runId,
          automationId: id,
          chainDepth: 0,
          rootRunId: runId,
          chainAutomationIds: [],
        },
      } as never,
    });
    const live = (
      await q<{
        status: string;
        output: Record<string, unknown> | null;
        error_message: string | null;
      }>(
        "select status, output, error_message from automation_step_runs where run_id = $1 and node_id = 'w'",
        [runId]
      )
    ).rows[0]!;
    return { preview: report.steps.find((s) => s.nodeId === "w")!, live };
  }

  const saved = async () =>
    (
      await q<{ workspace_id: string | null }>(
        "select workspace_id from entities where title = 'Saved'"
      )
    ).rows;
  const record = async (id: string) =>
    (
      await q<{ title: string; workspace_id: string | null }>(
        "select title, workspace_id from entities where id = $1",
        [id]
      )
    ).rows[0]!;
  const facts = async () =>
    (
      await q<{ type: string; workspace_id: string | null }>(
        "select type, workspace_id from event_outbox"
      )
    ).rows;

  it("creates one row there, with one fact carrying that space", async () => {
    const { preview, live } = await runIt(CREATE, { save: WS });
    expect(preview).toMatchObject({ status: "would_do", approval: "auto" });
    expect(live.status, live.error_message ?? "").toBe("completed");
    expect(await saved()).toEqual([{ workspace_id: WS }]);
    expect(await facts()).toEqual([
      { type: "entity.create.completed", workspace_id: WS },
    ]);
  });

  it("that space's approval rule makes it a proposal in that space", async () => {
    await proposeInSaveSpace("entity.create");
    const { preview, live } = await runIt(CREATE, { save: WS, agent: AGENT });
    expect(preview.approval).toBe("needs_approval");
    expect(live.output?.status, live.error_message ?? "").toBe("proposed");
    expect(h.filed.map((p) => p.workspaceId)).toEqual([WS]);
    expect(await saved()).toEqual([]);
  });

  it("an owner no longer in that space is refused at run time", async () => {
    await h.client!.exec("delete from workspace_members");
    const { preview, live } = await runIt(CREATE, { save: WS });
    expect(preview.approval).toBe("blocked");
    expect(live.status).toBe("blocked_by_policy");
    expect(live.error_message).toMatch(/not a member/);
    expect(await saved()).toEqual([]);
  });

  it("with no space chosen it is refused, naming the fix", async () => {
    const { preview, live } = await runIt(CREATE);
    expect(preview).toMatchObject({
      approval: "blocked",
      approvalReason: AUTOMATION_WRITE_NEEDS_SPACE,
    });
    expect(live.error_message).toContain(AUTOMATION_WRITE_NEEDS_SPACE);
    expect(await saved()).toEqual([]);
  });

  it.each([
    ["a record of that space", DEAL, WS],
    ["its owner's record in no space, which stays there", MINE, null],
  ])("changes %s", async (_name, id, space) => {
    const { preview, live } = await runIt(retitle(id), { save: WS });
    expect(preview.approval).toBe("auto");
    expect(live.status, live.error_message ?? "").toBe("completed");
    expect(await record(id)).toEqual({ title: "New", workspace_id: space });
    expect(await facts()).toEqual([
      { type: "entity.update.completed", workspace_id: space },
    ]);
  });

  it.each([
    ["a record of a third space", FOREIGN, /another space/],
    ["somebody else's record in no space", THEIRS, /somebody else's/],
  ])("refuses %s", async (_name, id, reason) => {
    const before = await record(id);
    const { preview, live } = await runIt(retitle(id), { save: WS });
    expect(preview.approval).toBe("blocked");
    expect(preview.approvalReason).toMatch(reason);
    expect(live.status).toBe("blocked_by_policy");
    expect(live.error_message).toMatch(reason);
    expect(await record(id)).toEqual(before);
    expect(h.filed).toEqual([]);
  });

  it("refuses a status move and a link on a third space's record", async () => {
    await expect(
      moveStatusFromAutomation({
        ownerId: OWNER,
        workspaceId: null,
        entityId: FOREIGN,
        to: "done",
        automationContext: { saveWorkspaceId: WS } as never,
      })
    ).resolves.toMatchObject({
      status: "denied",
      reason: expect.stringMatching(/another space/),
    });
    const { preview, live } = await runIt(
      {
        id: "w",
        type: "output",
        data: {
          outputType: "relation_create",
          config: {
            fromEntityId: MINE,
            toEntityId: FOREIGN,
            relationType: "related_to",
          },
        },
      },
      { save: WS }
    );
    expect(preview.approval).toBe("blocked");
    expect(live.status).toBe("blocked_by_policy");
    expect(h.calls.capability).toBe(0);
  });

  it("a run in a space ignores the setting", async () => {
    const { live } = await runIt(CREATE, { save: ELSEWHERE, runSpace: WS });
    expect(live.status, live.error_message ?? "").toBe("completed");
    expect(await saved()).toEqual([{ workspace_id: WS }]);
  });

  it.each([
    ["a space", WS],
    ["no space", null],
  ])(
    "a run in %s reads its owner's record in no space, never somebody else's",
    async (_name, runSpace) => {
      const read = (entityId: string) =>
        executeEntityReadStep(
          { entityId },
          { trigger: { payload: {} }, steps: {} } as never,
          runSpace,
          OWNER
        );
      await expect(read(MINE)).resolves.toBeDefined();
      await expect(read(THEIRS)).rejects.toThrow(/not visible/);
    }
  );

  // The space's rule for everyone: an automation's write reads no rule set for
  // one agent (`preferAgentMetadataAutoApproveFor: false`).
  const proposeInSaveSpace = (action: string) =>
    q(
      `insert into governance_rules (id, principal_kind, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       values ($1, 'any', 'workspace', $2, 'action', $3, 'propose', $4)`,
      [randomUUID(), WS, action, OWNER]
    );

  it("two runs with the same key save one record", async () => {
    const SAVE: Node = {
      id: "w",
      type: "output",
      data: {
        outputType: "entity_create",
        config: {
          profileSlug: "bookmark",
          title: "Saved",
          properties: { url: "u-1" },
          dedupeBy: "url",
        },
      },
    };
    await runIt(SAVE, { save: WS });
    const { preview, live } = await runIt(SAVE, { save: WS });
    expect(live.output, live.error_message ?? "").toMatchObject({
      status: "skipped",
      reason: "duplicate",
    });
    expect(preview.status).toBe("skipped");
    expect(await saved()).toEqual([{ workspace_id: WS }]);
  });

  it("a request about a private record is filed in no space, for its owner", async () => {
    await proposeInSaveSpace("entity.update");
    const { preview, live } = await runIt(retitle(MINE), {
      save: WS,
      agent: AGENT,
    });
    expect(preview.approval).toBe("needs_approval");
    expect(live.output?.status, live.error_message ?? "").toBe("proposed");
    expect(h.filed).toHaveLength(1);
    expect(h.filed[0]).toMatchObject({
      workspaceId: null,
      subjectUserId: OWNER,
      data: { sourceId: OWNER },
    });
    // CONTROL: a record of the space is still filed there.
    h.filed = [];
    await runIt(retitle(DEAL), { save: WS, agent: AGENT });
    expect(h.filed.map((p) => p.workspaceId)).toEqual([WS]);
  });

  it("is refused when another person's AI would file it", async () => {
    const THEIR_AI = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 't@x.test', 'agent', $2)`,
      [THEIR_AI, STRANGER]
    );
    await proposeInSaveSpace("entity.update");
    const write = {
      ownerId: OWNER,
      actorAgentUserId: THEIR_AI,
      workspaceId: WS,
      subjectType: "entity",
      action: "update",
      data: {},
    };
    await expect(
      decideAutomationWrite({ ...write, privateRecord: true })
    ).resolves.toMatchObject({
      verdict: "denied",
      reason: expect.stringMatching(/shown to another person/),
    });
    // CONTROL: the same write to a record of the space is a request.
    await expect(decideAutomationWrite(write)).resolves.toMatchObject({
      verdict: "propose",
    });
  });

  it.each([
    [
      "attaches a role",
      "entity_facet.attach",
      {
        outputType: "facet_attach",
        config: { entityId: MINE, facetSlug: "lead" },
      },
    ],
    [
      "links two records",
      "graph.link",
      {
        outputType: "relation_create",
        config: {
          fromEntityId: MINE,
          toEntityId: DEAL,
          relationType: "related_to",
        },
      },
    ],
  ])("%s in the save space", async (_name, verbId, data) => {
    h.dispatched = [];
    registerCapabilityExecutor(async (input) => {
      h.dispatched.push(input);
      return { kind: "run", skillId: "s", result: { status: "done" } };
    });
    const { live } = await runIt(
      { id: "w", type: "output", data },
      {
        save: WS,
      }
    );
    expect(live.status, live.error_message ?? "").toBe("completed");
    expect(
      h.dispatched.map((d) => ({
        verbId: d.verbId,
        workspaceId: d.workspaceId,
      }))
    ).toEqual([{ verbId, workspaceId: WS }]);
  });

  it("updates its owner's session in no space", async () => {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, status, expected_outputs) values ($1, $2, NULL, 'active', '[]'::jsonb)`,
      [sessionId, OWNER]
    );
    const { live } = await runIt(
      {
        id: "w",
        type: "output",
        data: {
          outputType: "session_update",
          config: {
            sessionId,
            addOutput: { kind: "document", label: "Recap" },
          },
        },
      },
      { save: WS }
    );
    expect(live.status, live.error_message ?? "").toBe("completed");
    const { rows } = await q<{
      workspace_id: string | null;
      expected_outputs: Array<{ label: string }>;
    }>(
      "select workspace_id, expected_outputs from focus_sessions where id = $1",
      [sessionId]
    );
    expect(rows[0]!.workspace_id).toBeNull();
    expect(rows[0]!.expected_outputs.map((o) => o.label)).toEqual(["Recap"]);
  });
});

describe("a step that starts another automation", () => {
  const OTHER = "99999999-9999-4999-8999-999999999999";
  const childRuns = async () =>
    (
      await q<{ id: string }>(
        "select id from automation_runs where automation_id = $1",
        [CHILD]
      )
    ).rows.length;
  const status = async (runId: string) =>
    (
      await q<{ status: string }>(
        "select status from automation_runs where id = $1",
        [runId]
      )
    ).rows[0]!.status;
  const parentFlow = chain([
    { id: "sub", type: "sub_automation", data: { automationId: CHILD } },
  ]);

  it("starts its own person's automation", async () => {
    const runId = await liveRun(await automation(parentFlow));
    expect(await status(runId)).toBe("completed");
    expect(await childRuns()).toBe(1);
  });

  it("an agent's automation starts its person's automation", async () => {
    const parent = await automation(parentFlow);
    await q("update automations set created_by = $2 where id = $1", [
      parent,
      AGENT,
    ]);
    await liveRun(parent);
    expect(await childRuns()).toBe(1);
  });

  it("does not start another person's automation, and writes no run for it", async () => {
    await q(
      `insert into users (id, email, user_type) values ($1, 'other@x.test', 'human')`,
      [OTHER]
    );
    await q("update automations set created_by = $2 where id = $1", [
      CHILD,
      OTHER,
    ]);
    const parent = await automation(parentFlow);
    // A refused step fails the run; whether the worker also rethrows is the
    // queue's business, not this rule's.
    await liveRun(parent).catch(() => undefined);
    const parentRuns = await q<{
      status: string;
      error_message: string | null;
    }>(
      "select status, error_message from automation_runs where automation_id = $1",
      [parent]
    );
    expect(parentRuns.rows).toHaveLength(1);
    expect(parentRuns.rows[0]!.status).not.toBe("completed");
    expect(await childRuns()).toBe(0);
  });
});

/**
 * A message whose record the automation's person cannot read: the run's input
 * holds the message and no record (`messageInputWithoutRecord`).
 */
describe("a run handed a message without the record it is filed on", () => {
  const CHANNEL = randomUUID();
  const INPUT = messageInputWithoutRecord({
    eventType: "external_message.received.completed",
    subjectId: DEAL,
    data: { entityId: DEAL, channelId: CHANNEL, content: "hello" },
    message: { entityId: DEAL, channelId: CHANNEL, content: "hello" },
    userId: OWNER,
  });
  const RECORD = "{{trigger.payload.data.entityId}}";
  const saves = (title: string) => ({
    outputType: "entity_create",
    config: { profileSlug: "note", title },
  });
  const run = async (flow: unknown) => {
    const a = await automation(flow);
    const runId = await liveRun(a, undefined, INPUT, null).catch(() => null);
    const runs = await q<{ status: string; error_message: string | null }>(
      "select status, error_message from automation_runs where automation_id = $1",
      [a]
    );
    const titles = await q<{ title: string }>(
      "select title from entities where id not in ($1, $2) order by title",
      [DEAL, FOREIGN]
    );
    return {
      runId,
      ...runs.rows[0]!,
      saved: titles.rows.map((r) => r.title),
    };
  };

  it.each([
    RECORD,
    "{{trigger.payload.message.entityId}}",
    "{{trigger.payload.subjectId}}",
    "{{trigger.subject}}",
    '{{trigger.payload["data"].entityId}}',
  ])(
    "a step that names it fails, says why, and writes nothing: %s",
    async (ref) => {
      const out = await run(
        chain([{ id: "save", type: "output", data: saves(`About ${ref}`) }])
      );
      expect(out.status).toBe("failed");
      expect(out.error_message).toMatch(
        /not everybody who reads this run can read that record/
      );
      expect(out.saved).toEqual([]);
    }
  );

  it("a lookup filtered on it fails, and never answers with other records", async () => {
    const out = await run(
      chain([
        {
          id: "find",
          type: "query",
          data: { profileSlug: "deal", filter: `{"person":"${RECORD}"}` },
        },
        { id: "save", type: "output", data: saves("after the lookup") },
      ])
    );
    expect(out.status).toBe("failed");
    expect(out.error_message).toMatch(
      /not everybody who reads this run can read that record/
    );
    expect(out.saved).toEqual([]);
  });

  it("a step that uses the message alone runs", async () => {
    const out = await run(
      chain([
        {
          id: "save",
          type: "output",
          data: saves("Said {{trigger.payload.data.content}}"),
        },
      ])
    );
    expect(out).toMatchObject({ status: "completed", saved: ["Said hello"] });
  });

  it("a condition asks whether there is one, hears no, and the step is skipped", async () => {
    const out = await run({
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "filed",
          type: "condition",
          data: { expression: "trigger.payload.data.entityId != ''" },
        },
        { id: "save", type: "output", data: saves(`About ${RECORD}`) },
      ],
      edges: [
        { id: "e1", source: "t", target: "filed" },
        { id: "e2", source: "filed", target: "save", sourceHandle: "yes" },
      ],
    });
    expect(out).toMatchObject({ status: "completed", saved: [] });
  });
});
