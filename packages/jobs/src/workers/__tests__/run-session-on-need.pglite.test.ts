/**
 * Founder decision d475fb8c R9 (8 Dec 2026): "A reaction opens a session only
 * when a person or agent must work in it." The GitHub automation "A pull
 * request moves its change" opened one session per GitHub event (399 in 90 min
 * on 8 Dec), most of them a workflow event its switch routed to nothing.
 *
 * Proved through the REAL `handleAutomationExecute` on PGlite:
 *   1. a run whose switch routes the event to nothing completes and opens NO
 *      session; CONTROL: the same automation, an event that reaches a command
 *      node, opens one;
 *   2. an entity write that applies directly opens no session; one whose write
 *      is PROPOSED opens exactly one (however often it asks), before the
 *      proposal is filed, and a later node of the run sees it; the run closes
 *      the session it opened;
 *   3. a run that opens no session still records its run row (runs stay
 *      listed).
 *
 * Stubbed (seams with their own suites): session open/close, narration, the
 * command transport and the output step (its governance gate's `openSession`
 * contract is proved in `utils/__tests__/automation-governance.test.ts`).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sessionsOpened: [] as string[],
  sessionsClosed: [] as string[],
  /** The chain each opened session was born with (`extraMetadata`). */
  sessionStamps: [] as unknown[],
  /** Set: `openRunSession` answers this session as REUSED (a channel's). */
  reuseSessionId: null as string | null,
  commandCalls: 0,
  /** Per output-step call: the session the step saw at its start and end. */
  outputCalls: [] as Array<{ label: string; before?: string; after?: string }>,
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
      schema: {
        automations: actual.automations as never,
        automationRuns: actual.automationRuns as never,
      },
    }),
    openRunSession: async (input: {
      automationRunId?: string | null;
      extraMetadata?: Record<string, unknown>;
    }) => {
      h.sessionsOpened.push(String(input.automationRunId));
      h.sessionStamps.push(input.extraMetadata?.automationChainContext);
      if (h.reuseSessionId) {
        return { sessionId: h.reuseSessionId, reused: true };
      }
      return {
        sessionId: `session-of-${input.automationRunId}`,
        reused: false,
      };
    },
  };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", () => ({
  closeSessionViaDoor: async (input: { sessionId: string }) => {
    h.sessionsClosed.push(input.sessionId);
    return null;
  },
}));
vi.mock("../steps/command-skill-capability.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    executeCommandStep: async () => {
      h.commandCalls += 1;
      return { ok: true };
    },
  };
});
// The output step as the executor sees it: a write that applies directly
// returns; a write governance PROPOSES calls the run's session opener (the
// gate's `openSession`), twice here to prove it opens once.
vi.mock("../steps/output.js", () => ({
  executeOutputStep: async (
    data: { label?: string; config: Record<string, unknown> },
    _context: unknown,
    _workspaceId: string,
    automationContext: { focusSessionId?: string },
    _ownerId: string,
    _actingUserId: string,
    _attribution: unknown,
    _subject: unknown,
    _producer: unknown,
    openRunSession?: () => Promise<string | undefined>
  ) => {
    const call: { label: string; before?: string; after?: string } = {
      label: String(data.label),
      before: automationContext.focusSessionId,
    };
    h.outputCalls.push(call);
    if (data.config.proposed === true) {
      await openRunSession?.();
      await openRunSession?.();
      call.after = automationContext.focusSessionId;
      return { status: "proposed", proposalId: "p-1" };
    }
    call.after = automationContext.focusSessionId;
    return { status: "updated" };
  },
}));

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { handleAutomationExecute } from "../automation-executor.js";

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

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WS = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";

/** A reaction, not an ingest: before R9 every run of it opened a session. */
const REACT = {
  dataContract: {
    version: 1,
    mode: "react",
    gets: [
      {
        id: "g",
        label: "events",
        nodeIds: ["t"],
        origin: "external",
        event: "e",
      },
    ],
    stores: [],
    reacts: [{ id: "r", label: "move", nodeIds: ["act"], kind: "agent" }],
  },
};

/** The shape of "A pull request moves its change": a switch on the event. */
const ROUTED = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "route",
      type: "switch",
      data: {
        label: "Which GitHub event",
        expression: "{{trigger.payload.event}}",
        cases: [{ value: "pull_request", label: "A pull request" }],
      },
    },
    { id: "act", type: "command", data: { label: "c", commandId: "x" } },
  ],
  edges: [
    { id: "e1", source: "t", target: "route" },
    { id: "e2", source: "route", target: "act", sourceHandle: "pull_request" },
  ],
};

const write = (proposed: boolean) => ({
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "move",
      type: "output",
      data: {
        label: "move",
        outputType: "entity_update",
        config: { entityId: "e-1", proposed },
      },
    },
    {
      id: "after",
      type: "output",
      data: {
        label: "after",
        outputType: "entity_update",
        config: { entityId: "e-1", proposed: false },
      },
    },
  ],
  edges: [
    { id: "e1", source: "t", target: "move" },
    { id: "e2", source: "move", target: "after" },
  ],
});

async function automation(flow: unknown): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, metadata, status, success_count, failure_count, run_count, version)
     values ($1, $2, $3, $4, 'webhook', '{}'::jsonb, $5::jsonb, $6::jsonb, 'active', 0, 0, 0, 1)`,
    [id, WS, OWNER, `rule-${id}`, JSON.stringify(flow), JSON.stringify(REACT)]
  );
  return id;
}

async function run(
  automationId: string,
  payload: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
     values ($1, $2, $3, 'system', $4::jsonb, 'running', 0, now())`,
    [id, automationId, WS, JSON.stringify(payload)]
  );
  return id;
}

const execute = (automationId: string, runId: string) =>
  handleAutomationExecute({
    data: {
      runId,
      automationId,
      workspaceId: WS,
      automationContext: {
        automationRunId: runId,
        automationId,
        chainDepth: 0,
      },
    } as never,
  });

const runStatus = async (id: string) =>
  (
    await q<{ status: string }>(
      "select status from automation_runs where id = $1",
      [id]
    )
  ).rows[0]?.status;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  h.sessionsOpened = [];
  h.sessionsClosed = [];
  h.sessionStamps = [];
  h.reuseSessionId = null;
  h.commandCalls = 0;
  h.outputCalls = [];
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_step_runs; delete from users; delete from workspace_members; delete from focus_sessions;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, OWNER]
  );
});

describe("a reaction opens a session only when someone must work in it (R9)", () => {
  it("an event its switch routes to nothing records the run and opens no session", async () => {
    const a = await automation(ROUTED);
    const r = await run(a, { event: "workflow_run" });

    await execute(a, r);

    expect(h.commandCalls).toBe(0);
    expect(h.sessionsOpened).toEqual([]);
    expect(h.sessionsClosed).toEqual([]);
    // Runs stay listed: the run row is the record.
    expect(await runStatus(r)).toBe("completed");
  });

  it("CONTROL: an event that reaches a node someone works in opens one session", async () => {
    const a = await automation(ROUTED);
    const r = await run(a, { event: "pull_request" });

    await execute(a, r);

    expect(h.commandCalls).toBe(1);
    expect(h.sessionsOpened).toEqual([r]);
    expect(h.sessionsClosed).toEqual([`session-of-${r}`]);
  });

  it("an entity write that applies directly opens no session", async () => {
    const a = await automation(write(false));
    const r = await run(a);

    await execute(a, r);

    expect(h.outputCalls.map((c) => c.label)).toEqual(["move", "after"]);
    expect(h.sessionsOpened).toEqual([]);
    expect(h.outputCalls.every((c) => c.after === undefined)).toBe(true);
    expect(await runStatus(r)).toBe("completed");
  });

  it("a PROPOSED write opens exactly one session, which the rest of the run sees and the run closes", async () => {
    const a = await automation(write(true));
    const r = await run(a);

    await execute(a, r);

    expect(h.sessionsOpened).toEqual([r]);
    const [move, after] = h.outputCalls;
    expect(move).toMatchObject({ label: "move", before: undefined });
    expect(move!.after).toBe(`session-of-${r}`);
    expect(after).toMatchObject({
      label: "after",
      before: `session-of-${r}`,
    });
    expect(h.sessionsClosed).toEqual([`session-of-${r}`]);
  });
});

/**
 * R2: a run's capability steps write in its session and their events carry
 * that session and no cause, so the session carries the run's link in its
 * chain (`utils/run-session-chain.ts`): the trigger matcher and the
 * reactions worker re-derive it (the matcher's half is proved in
 * `automation-trigger-matcher.chain-floor.test.ts`).
 */
describe("the run's session carries the run's chain (R2)", () => {
  const ROOT = randomUUID();
  const EARLIER = randomUUID();
  const executeCaused = (automationId: string, runId: string) =>
    handleAutomationExecute({
      data: {
        runId,
        automationId,
        workspaceId: WS,
        cause: {
          by: "automation",
          automationId,
          transitionId: runId,
          chainId: ROOT,
          depth: 2,
          seenAutomationIds: [EARLIER, automationId],
        },
        runContext: { triggerEventId: randomUUID() },
      } as never,
    });

  it("a session the run opens is born with the run's link", async () => {
    const a = await automation(ROUTED);
    const r = await run(a, { event: "pull_request" });

    await executeCaused(a, r);

    expect(h.sessionsOpened).toEqual([r]);
    expect(h.sessionStamps).toEqual([
      {
        automationRunId: r,
        automationId: a,
        chainDepth: 2,
        rootRunId: ROOT,
        chainAutomationIds: [EARLIER, a],
      },
    ]);
  });

  it("a channel session it reuses is restamped with this run's link, keeping a playbook's provenance", async () => {
    const reused = randomUUID();
    h.reuseSessionId = reused;
    await q(
      `insert into focus_sessions (id, metadata) values ($1, $2::jsonb)`,
      [
        reused,
        JSON.stringify({
          source: "automation",
          automationChainContext: {
            automationRunId: "an-earlier-run",
            automationId: "an-earlier-automation",
            chainDepth: 0,
            stepRunId: "step-1",
          },
        }),
      ]
    );
    const a = await automation(ROUTED);
    const r = await run(a, { event: "pull_request" });

    await executeCaused(a, r);

    const [row] = (
      await q<{ metadata: Record<string, unknown> }>(
        "select metadata from focus_sessions where id = $1",
        [reused]
      )
    ).rows;
    expect(row!.metadata).toMatchObject({
      source: "automation",
      automationChainContext: {
        automationRunId: r,
        automationId: a,
        chainDepth: 2,
        rootRunId: ROOT,
        chainAutomationIds: [EARLIER, a],
        stepRunId: "step-1",
      },
    });
  });
});
