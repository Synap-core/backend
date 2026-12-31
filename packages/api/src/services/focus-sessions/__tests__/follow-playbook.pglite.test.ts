/**
 * FOLLOW A PLAYBOOK with a live session — driven through the REAL door on
 * PGlite, never a hand-built object.
 *
 * Real: `updateFocusSession` (the MCP door's service), `followPlaybook`,
 * `mergeExpectedOutputs` / `sanitizeDeclaredOutputs` / `mergeCriteria` /
 * `collectPlaybookCriteria`, `projectSessionKind` (a followed session stays
 * `work` — follow ≠ run, 2026-10-12), `listRuns` (the playbook's runs feed),
 * `createLinks`, the `playbook_runs` ledger write, and the
 * `focus_session/update` executor on the approved path. Tables are generated
 * from the Drizzle definitions.
 *
 * Stubbed, and why:
 *  - `checkPermissionOrPropose` — the governance ladder has its own suites.
 *    Here it answers per (subjectType, action) so BOTH halves are reachable:
 *    the session update auto-approving while the GRANT WIDENING proposes is
 *    the discriminating case, and a single blanket stub cannot express it.
 *  - channel mint / realtime emit / block guidance — side effects with their
 *    own suites and their own connections.
 *
 * NOT covered, measured: the tRPC and Hub REST doors' argument plumbing
 * (typecheck + the cross-door parity tripwire only — this file drives the MCP
 * service), and true cross-connection lock contention (PGlite is ONE
 * connection).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});

const { permSpy } = vi.hoisted(() => ({
  permSpy: vi.fn(
    async (_args: Record<string, unknown>) => ({}) as Record<string, unknown>
  ),
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: permSpy,
  proposedMessageFor: (_t: unknown, fallback: string) => fallback,
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { updateFocusSession } from "../update-session.js";
import { followPlaybook } from "../follow-playbook.js";
import { projectSessionKind } from "../session-kind.js";
import { listRuns } from "../../runs/index.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "user-1";
const AGENT = randomUUID();

/** A live human work session with one human-owned blocked slot and criteria. */
async function seedSession(
  opts: { outputs?: unknown[]; criteria?: unknown[]; metadata?: unknown } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, started_at, updated_at)
     values ($1, $2, 'Q3 billing', 'Ship billing to every customer', 'active', 'human',
             $3::jsonb, $4::jsonb, $5::jsonb, '{}', now(), now())`,
    [
      id,
      USER,
      JSON.stringify(
        opts.outputs ?? [
          {
            kind: "decision",
            label: "Pricing sign-off",
            status: "pending",
            owner: "human",
            blockedReason: "decision",
            why: "only you can price the enterprise tier",
            owedSince: "2026-09-01T10:00:00.000Z",
          },
        ]
      ),
      JSON.stringify(
        opts.criteria ?? [
          {
            key: "shipped",
            statement: "My own wording for shipped",
            check: { kind: "human" },
          },
        ]
      ),
      JSON.stringify(opts.metadata ?? {}),
    ]
  );
  return id;
}

async function seedPlaybook(
  opts: {
    stages?: unknown[];
    criteria?: unknown[];
    expectedOutputs?: unknown[];
    params?: unknown[];
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks
       (id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
     values ($1, $2, 'Billing launch', 'Run the billing launch', 'is-agent',
             $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, 3, 'active', now(), now())`,
    [
      id,
      USER,
      JSON.stringify(
        opts.stages ?? [
          { key: "discover", name: "Discover" },
          { key: "build", name: "Build", gate: { kind: "human" } },
        ]
      ),
      JSON.stringify(
        opts.criteria ?? [
          {
            key: "shipped",
            statement: "The playbook's wording for shipped",
            check: { kind: "judge" },
          },
          {
            key: "announced",
            statement: "Customers were told",
            check: { kind: "judge" },
          },
        ]
      ),
      JSON.stringify(
        opts.expectedOutputs ?? [{ kind: "document", label: "Launch note" }]
      ),
      JSON.stringify(opts.params ?? []),
    ]
  );
  return id;
}

type Row = {
  id: string;
  title: string | null;
  goal: string;
  origin: string | null;
  status: string | null;
  playbook_id: string | null;
  current_stage: string | null;
  criteria: unknown;
  expected_outputs: unknown;
  metadata: Record<string, unknown>;
};

const readRow = async (id: string): Promise<Row> =>
  (await q<Row>(`select * from focus_sessions where id = $1`, [id])).rows[0];

const runsOf = (playbookId: string) =>
  q<{
    id: string;
    session_id: string;
    status: string;
    definition_snapshot: {
      stages?: { key: string }[];
      version?: number;
    } | null;
  }>(
    `select id, session_id, status, definition_snapshot from playbook_runs where playbook_id = $1`,
    [playbookId]
  ).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table whose DDL PGlite cannot express is not one these doors read.
      }
    }
  }
  // A KNOWN principal (Sites W2 S2): an id with no `users` row is an unknown
  // principal and reads no pod-level row (pod-wide globals, pod-visible
  // workspaces) — `podReaderWhere`. Nor does a person with no seat, so this
  // fixture's people are pod members.
  await h.client!.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
  await h.client!.exec(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), '${USER}', 'member')`
  );
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type);`
  );
  registerFocusSessionExecutors();
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from playbooks; delete from playbook_runs; delete from links; delete from proposals;"
  );
  permSpy.mockClear();
  permSpy.mockImplementation(async () => ({}));
});

describe("attach: the session joins the playbook's runs and STAYS WORK", () => {
  it("writes playbookId, stays `work`, and joins the playbook's runs feed", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();

    const before = await readRow(sessionId);
    expect(
      projectSessionKind({
        origin: before.origin,
        playbookId: before.playbook_id,
        metadata: before.metadata,
        status: before.status,
      })
    ).toBe("work");

    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") return;
    expect(res.follow).toMatchObject({
      action: "attached",
      playbookId,
      playbookName: "Billing launch",
      becameRun: false,
      stageKey: null,
    });

    const after = await readRow(sessionId);
    expect(after.playbook_id).toBe(playbookId);
    expect(
      projectSessionKind({
        origin: after.origin,
        playbookId: after.playbook_id,
        metadata: after.metadata,
        status: after.status,
      })
    ).toBe("work");

    // It appears in the PLAYBOOK's runs — the founder's 09-20 reason, which
    // follow ≠ run must keep true: the ledger row…
    const runs = await runsOf(playbookId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ session_id: sessionId, status: "running" });
    // …and the runs FEED a playbook page reads, through its real reader.
    const feed = await listRuns({
      userId: USER,
      flowType: "playbook",
      flowId: playbookId,
    });
    expect(feed.map((r) => r.id)).toEqual([runs[0]!.id]);

    // …and carries the provenance edge an instantiate writes, so "every run of
    // this playbook" is ONE graph query however the run began.
    const edges = await q<{ to_id: string }>(
      `select to_id from links where from_id = $1 and link_type = 'instantiated_from'`,
      [sessionId]
    );
    expect(edges.rows).toEqual([{ to_id: playbookId }]);
  });

  it("PINS the definition: the run row carries a definitionSnapshot", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    const [run] = await runsOf(playbookId);
    // Without this, `resolveStageGateForSession` falls back to the LIVE
    // playbook and the definition drifts under a running session.
    expect(run.definition_snapshot?.version).toBe(3);
    expect(run.definition_snapshot?.stages?.map((s) => s.key)).toEqual([
      "discover",
      "build",
    ]);
  });

  it("NEVER auto-seeds currentStage — NULL without a key, set with one", async () => {
    const a = await seedSession();
    const playbookId = await seedPlaybook();
    await updateFocusSession({
      sessionId: a,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect((await readRow(a)).current_stage).toBeNull();

    const b = await seedSession();
    const res = await updateFocusSession({
      sessionId: b,
      userId: USER,
      followPlaybookId: playbookId,
      followStageKey: "build",
    });
    expect((await readRow(b)).current_stage).toBe("build");
    expect(res.status === "updated" && res.follow?.stageKey).toBe("build");
  });

  it("OWES the stage slots of every stage up to the one it follows into (db6a5e17)", async () => {
    const playbookId = await seedPlaybook({
      stages: [
        {
          key: "discover",
          name: "Discover",
          expectedOutputs: [{ kind: "document", label: "Brief" }],
        },
        {
          key: "build",
          name: "Build",
          expectedOutputs: [
            {
              kind: "decision",
              label: "Founder sign-off",
              owner: "human",
              blockedReason: "decision",
              why: "only the founder signs the build off",
            },
          ],
        },
        {
          key: "ship",
          name: "Ship",
          expectedOutputs: [{ kind: "report", label: "Release notes" }],
        },
      ],
    });

    const inBuild = await seedSession();
    const res = await updateFocusSession({
      sessionId: inBuild,
      userId: USER,
      followPlaybookId: playbookId,
      followStageKey: "build",
    });
    expect(res.status === "updated" && res.follow?.mergedOutputs).toBe(3);
    const owed = (await readRow(inBuild)).expected_outputs as Array<{
      label: string;
      owner?: string;
    }>;
    expect(owed.map((o) => o.label)).toEqual([
      "Pricing sign-off",
      "Launch note",
      "Brief",
      "Founder sign-off",
    ]);
    // The stage's PERSON slot lands as the person's, so they see its ask.
    expect(owed.find((o) => o.label === "Founder sign-off")?.owner).toBe(
      "human"
    );

    // Following again owes nothing twice.
    await updateFocusSession({
      sessionId: inBuild,
      userId: USER,
      followPlaybookId: playbookId,
      followStageKey: "build",
    });
    expect(
      ((await readRow(inBuild)).expected_outputs as unknown[]).length
    ).toBe(4);

    // In no stage: no stage is owed, only the playbook's own slots.
    const nowhere = await seedSession();
    await updateFocusSession({
      sessionId: nowhere,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(
      ((await readRow(nowhere)).expected_outputs as { label: string }[]).map(
        (o) => o.label
      )
    ).toEqual(["Pricing sign-off", "Launch note"]);
  });

  it("REFUSES an unknown stage key, names the valid ones, and changes NOTHING", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
      followStageKey: "ship",
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") return;
    expect(res.follow).toBeUndefined();
    expect(res.followRefusal).toContain('"discover"');
    expect(res.followRefusal).toContain('"build"');

    const row = await readRow(sessionId);
    expect(row.playbook_id).toBeNull();
    expect(row.current_stage).toBeNull();
    expect(await runsOf(playbookId)).toEqual([]);
  });

  it("MERGES criteria and deliverables — a live blocked slot survives intact", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(res.status === "updated" && res.follow).toMatchObject({
      mergedCriteria: 1,
      mergedOutputs: 1,
    });

    const row = await readRow(sessionId);
    // CRITERIA: the caller's wording WINS on a shared key; the playbook's own
    // key is added. A clobber would read "The playbook's wording for shipped".
    expect(row.criteria).toEqual([
      {
        key: "shipped",
        statement: "My own wording for shipped",
        check: { kind: "human" },
      },
      {
        key: "announced",
        statement: "Customers were told",
        check: { kind: "judge" },
      },
    ]);
    // DELIVERABLES: the human-owned blocked slot survives BYTE-IDENTICAL —
    // its owner, its classified blocker, its one-line why and above all its
    // `owedSince` clock, which the "needs you" feed ages rows by.
    expect(row.expected_outputs).toEqual([
      {
        kind: "decision",
        label: "Pricing sign-off",
        status: "pending",
        owner: "human",
        blockedReason: "decision",
        why: "only you can price the enterprise tier",
        owedSince: "2026-09-01T10:00:00.000Z",
        // The slot's KEY (A2) — its identity, frozen on this first write.
        key: "pricing-sign-off",
      },
      { kind: "document", label: "Launch note", key: "launch-note" },
    ]);
  });

  it("NEVER rewrites title, goal or origin", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    const before = await readRow(sessionId);
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    const after = await readRow(sessionId);
    // `goal` is the dedup key (`findOpenSessionTwin`); `origin` answers what
    // shaped the row and a PERSON opened it.
    expect(after.title).toBe(before.title);
    expect(after.goal).toBe(before.goal);
    expect(after.origin).toBe("human");
    expect(after.metadata).toMatchObject({ followedVia: "attach" });
    expect(typeof after.metadata.followedAt).toBe("string");
  });

  it("a GRANT WIDENING files a proposal instead of widening silently", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    // The playbook grants a tool — read at RUN TIME from these links, so the
    // attach alone would widen what the session may call.
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
       values (gen_random_uuid(), 'playbook', $1, 'tool', $2, 'grants', '{}'::jsonb, now())`,
      [playbookId, randomUUID()]
    );
    permSpy.mockImplementation(async (args) =>
      args.action === "grant_capability"
        ? { proposalId: "prop-grant-1", proposalType: "focus_session.grant" }
        : {}
    );

    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") return;
    expect(res.follow).toBeUndefined();
    expect(res.followRefusal).toMatch(/widen/i);

    const row = await readRow(sessionId);
    expect(row.playbook_id).toBeNull();
    expect(await runsOf(playbookId)).toEqual([]);
    expect(
      permSpy.mock.calls.some(
        ([a]) =>
          a.subjectType === "focus_session" && a.action === "grant_capability"
      )
    ).toBe(true);
  });

  it("refuses a SECOND playbook while one is followed", async () => {
    const sessionId = await seedSession();
    const first = await seedPlaybook();
    const second = await seedPlaybook();
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: first,
    });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: second,
    });
    expect(res.status === "updated" && res.followRefusal).toMatch(
      /already follows/
    );
    expect((await readRow(sessionId)).playbook_id).toBe(first);
  });
});

describe("release: the session is work again, and keeps what it learned", () => {
  it("clears playbookId, cancels the run, KEEPS the merged criteria", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });

    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: null,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") return;
    expect(res.follow).toMatchObject({
      action: "detached",
      playbookId: null,
      playbookName: "Billing launch",
      becameRun: false,
      mergedCriteria: 2,
      mergedOutputs: 2,
    });
    expect(res.follow?.note).toMatch(/STAY/);

    const row = await readRow(sessionId);
    expect(row.playbook_id).toBeNull();
    expect(
      projectSessionKind({
        origin: row.origin,
        playbookId: row.playbook_id,
        metadata: row.metadata,
        status: row.status,
      })
    ).toBe("work");
    // Deleting work a person may already have graded is worse than residue.
    expect(
      (row.criteria as unknown[]).map((c) => (c as { key: string }).key)
    ).toEqual(["shipped", "announced"]);
    expect((row.expected_outputs as unknown[]).length).toBe(2);
    expect(typeof row.metadata.unfollowedAt).toBe("string");

    const runs = await runsOf(playbookId);
    // `cancelled`, not `failed`: the run did not fail, and a `failed` row would
    // grade the playbook for a person's change of mind.
    expect(runs.map((r) => r.status)).toEqual(["cancelled"]);
  });

  it("is REFUSED while a stage gate is pending", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
       values (gen_random_uuid(), 'pending', 'focus_session.stage_gate', 'focus_session', $1,
               $2::jsonb, now(), now())`,
      [
        sessionId,
        JSON.stringify({
          actsWithAccountOf: null,
          changeType: "stage_gate",
          stageKey: "build",
        }),
      ]
    );

    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: null,
    });
    expect(res.status === "updated" && res.followRefusal).toMatch(
      /waiting for approval/
    );
    expect((await readRow(sessionId)).playbook_id).toBe(playbookId);
    expect((await runsOf(playbookId))[0].status).toBe("running");
  });

  it("refuses a release when nothing is followed", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: null,
    });
    expect(res.status === "updated" && res.followRefusal).toMatch(
      /does not follow a playbook/
    );
  });
});

describe("the PROPOSED path is not a silent no-op", () => {
  it("an AI attach rides the proposal and LANDS on approval", async () => {
    const sessionId = await seedSession();
    const playbookId = await seedPlaybook();
    permSpy.mockImplementation(async (args) =>
      args.subjectType === "focus_session" && args.action === "update"
        ? { proposalId: randomUUID(), proposalType: "update" }
        : {}
    );

    const proposed = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
      followStageKey: "build",
    });
    expect(proposed.status).toBe("proposed");
    // The gate payload CARRIES the follow — without it the executor has
    // nothing to apply and approving changes nothing.
    const gate = permSpy.mock.calls.find(
      ([a]) => a.subjectType === "focus_session" && a.action === "update"
    )![0].data as Record<string, unknown>;
    expect(gate).toMatchObject({
      followPlaybookId: playbookId,
      followStageKey: "build",
    });
    expect((await readRow(sessionId)).playbook_id).toBeNull();

    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
       values ($1, 'pending', 'update', 'focus_session', $2, $3::jsonb, now(), now())`,
      [
        proposalId,
        sessionId,
        JSON.stringify({ actsWithAccountOf: null, data: gate }),
      ]
    );
    permSpy.mockImplementation(async () => ({}));
    const executor = proposalExecRegistry.resolveExact("focus_session/update")!;
    await executor.execute({
      proposal: {
        id: proposalId,
        targetId: sessionId,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        data: { data: gate },
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        notify: async () => undefined,
      },
    } as never);

    const row = await readRow(sessionId);
    expect(row.playbook_id).toBe(playbookId);
    expect(row.current_stage).toBe("build");
    expect((await runsOf(playbookId)).map((r) => r.status)).toEqual([
      "running",
    ]);
  });
});

// Decision a93a7086 Q4 (founder, 8 Dec 2026): E3 holds on the follow path,
// and a param's owed slot retires when its value arrives (finding 08c8dd19).
describe("params on the follow path (E3, decision a93a7086 Q4)", () => {
  const AUDIENCE = {
    name: "audience",
    label: "Audience",
    type: "text",
    required: true,
  };
  const slotTransitionsOf = async (id: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int as n from lifecycle_transition_outbox where transition->>'subjectId' like $1`,
        [`${id}/%`]
      )
    ).rows[0]!.n;
  const paramSlotsOf = async (id: string) =>
    (
      (await readRow(id)).expected_outputs as Array<Record<string, unknown>>
    ).filter((o) => o.kind === "playbook_param");

  it("an AGENT's follow missing a required param is REFUSED: nothing attached, no card", async () => {
    const sessionId = await seedSession({ outputs: [] });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.follow).toBeUndefined();
    expect(res.followRefusal).toBe(
      '"Billing launch" needs "audience" (text). Nothing was changed: pass it in params with followPlaybookId and follow again.'
    );
    const row = await readRow(sessionId);
    expect(row.playbook_id).toBeNull();
    expect(await paramSlotsOf(sessionId)).toEqual([]);
    expect(await runsOf(playbookId)).toEqual([]);
  });

  it("an AGENT's follow whose goal still reads {audience} is REFUSED naming it: nothing attached", async () => {
    const sessionId = await seedSession({ outputs: [] });
    await q(`update focus_sessions set goal = $2 where id = $1`, [
      sessionId,
      "Prospects for {audience}",
    ]);
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
      params: { audience: "founders" },
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.follow).toBeUndefined();
    expect(res.followRefusal).toMatch(/goal still reads \{audience\}/);
    expect((await readRow(sessionId)).playbook_id).toBeNull();
    expect(await runsOf(playbookId)).toEqual([]);
  });

  it("CONTROL — a PERSON's follow with the same goal attaches (the refusal is for an agent)", async () => {
    const sessionId = await seedSession({ outputs: [] });
    await q(`update focus_sessions set goal = $2 where id = $1`, [
      sessionId,
      "Prospects for {audience}",
    ]);
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
      params: { audience: "founders" },
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.followRefusal).toBeUndefined();
    expect((await readRow(sessionId)).playbook_id).toBe(playbookId);
  });

  it("an AGENT's follow that passes the param attaches and owes nothing", async () => {
    const sessionId = await seedSession({ outputs: [] });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
      params: { audience: "founders" },
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.followRefusal).toBeUndefined();
    const row = await readRow(sessionId);
    expect(row.playbook_id).toBe(playbookId);
    expect(row.metadata.params).toEqual({ audience: "founders" });
    expect(await paramSlotsOf(sessionId)).toEqual([]);
  });

  it("a value the session already carries is an answer: an agent's follow attaches, no card", async () => {
    const sessionId = await seedSession({
      outputs: [],
      metadata: { params: { audience: "agencies" } },
    });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.followRefusal).toBeUndefined();
    expect((await readRow(sessionId)).playbook_id).toBe(playbookId);
    expect(await paramSlotsOf(sessionId)).toEqual([]);
  });

  it("a PERSON's follow missing it still owes it to the person (unchanged)", async () => {
    const sessionId = await seedSession({ outputs: [] });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    if (res.status !== "updated") throw new Error(res.status);
    expect(res.followRefusal).toBeUndefined();
    expect((await readRow(sessionId)).playbook_id).toBe(playbookId);
    const slots = await paramSlotsOf(sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      owner: "human",
      paramName: "audience",
      label: "Answer: Audience",
    });
    expect(slots[0]!.retiredAt).toBeUndefined();
  });

  // Plan aad5dabc S7: inferred first, asked once.
  const PLATFORM = {
    name: "platform",
    label: "Platform",
    type: "text",
    required: true,
    from: "subject.platform",
  };
  const BUDGET = {
    name: "budget",
    label: "Budget",
    type: "number",
    required: true,
  };
  const about = async (sessionId: string) => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties)
       values ($1, $2, 'post', 'Video 01', '{"platform":"Instagram"}'::jsonb)`,
      [id, USER]
    );
    await q(`update focus_sessions set subject_entity_id = $2 where id = $1`, [
      sessionId,
      id,
    ]);
  };
  const follow = (sessionId: string, followPlaybookId: string) =>
    followPlaybook({ sessionId, userId: USER, followPlaybookId });

  it("a person's follow missing several asks ONE form, pre-filled; again asks nothing more", async () => {
    const sessionId = await seedSession({ outputs: [] });
    await about(sessionId);
    const playbookId = await seedPlaybook({
      params: [AUDIENCE, BUDGET, PLATFORM],
    });
    await follow(sessionId, playbookId);
    await follow(sessionId, playbookId);
    const slots = await paramSlotsOf(sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      label: "Inputs for Billing launch",
      ask: {
        mode: "form",
        form: {
          fields: [
            { key: "audience" },
            { key: "budget" },
            { key: "platform", initial: "Instagram" },
          ],
        },
      },
    });
    expect((await readRow(sessionId)).metadata.params).toEqual({
      platform: "Instagram",
    });
  });

  it("a follow whose subject answers every param asks nothing", async () => {
    const sessionId = await seedSession({ outputs: [] });
    await about(sessionId);
    await follow(sessionId, await seedPlaybook({ params: [PLATFORM] }));
    expect(await paramSlotsOf(sessionId)).toEqual([]);
  });

  it("an ENDED session asks nothing", async () => {
    const sessionId = await seedSession({ outputs: [] });
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      sessionId,
    ]);
    const res = await follow(
      sessionId,
      await seedPlaybook({ params: [AUDIENCE] })
    );
    // It did follow: the silence is the rule, not a refusal.
    expect(res.status).toBe("ok");
    expect(await paramSlotsOf(sessionId)).toEqual([]);
  });

  it("finding 08c8dd19: the param given on a RE-FOLLOW retires the card still asking for it", async () => {
    const sessionId = await seedSession({ outputs: [] });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(await paramSlotsOf(sessionId)).toHaveLength(1);
    // A slot that only appeared owes no transition.
    expect(await slotTransitionsOf(sessionId)).toBe(0);

    const again = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      followPlaybookId: playbookId,
      params: { audience: "founders" },
    });
    if (again.status !== "updated") throw new Error(again.status);
    expect(again.followRefusal).toBeUndefined();
    const row = await readRow(sessionId);
    expect(row.metadata.params).toEqual({ audience: "founders" });
    const slots = await paramSlotsOf(sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      paramName: "audience",
      retiredReason: "param_supplied",
    });
    expect(typeof slots[0]!.retiredAt).toBe("string");
    // The retirement is a slot move: it owes its transition (status first).
    expect(await slotTransitionsOf(sessionId)).toBe(1);
  });

  it("an agent's PROPOSED follow missing it is refused at approval: nothing attached, no card", async () => {
    const sessionId = await seedSession({ outputs: [] });
    const playbookId = await seedPlaybook({ params: [AUDIENCE] });
    permSpy.mockImplementation(async (args) =>
      args.subjectType === "focus_session" && args.action === "update"
        ? { proposalId: randomUUID(), proposalType: "update" }
        : {}
    );
    // The agent asks to follow AND rename: the rename is what files the
    // proposal; the follow rides it (E3 cannot refuse before the membrane
    // here, so it must refuse at approval).
    const proposed = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      title: "Billing, renamed",
      followPlaybookId: playbookId,
    });
    expect(proposed.status).toBe("proposed");
    const gate = permSpy.mock.calls.find(
      ([a]) => a.subjectType === "focus_session" && a.action === "update"
    )![0].data as Record<string, unknown>;
    expect(gate).toMatchObject({ followPlaybookId: playbookId });
    permSpy.mockImplementation(async () => ({}));
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
       values ($1, 'pending', 'update', 'focus_session', $2, $3::jsonb, now(), now())`,
      [
        proposalId,
        sessionId,
        JSON.stringify({ actsWithAccountOf: null, data: gate }),
      ]
    );
    const executor = proposalExecRegistry.resolveExact("focus_session/update")!;
    await executor.execute({
      proposal: {
        id: proposalId,
        targetId: sessionId,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        agentUserId: AGENT,
        data: { data: gate },
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        notify: async () => undefined,
      },
    } as never);
    const row = await readRow(sessionId);
    // The rest of the approved patch landed; the follow did not.
    expect(row.title).toBe("Billing, renamed");
    expect(row.playbook_id).toBeNull();
    expect(await paramSlotsOf(sessionId)).toEqual([]);
  });
});

// Findings ff3e5706, 466ea662 (lane R1, 1 Dec 2026): "Ship a change" brings
// 12 criteria, which used to fill a session's 12 and leave a lane none of its
// own — the update door refused a 13th, and a 13th that got stored anyway was
// cut by every reader, the PLAYBOOK's last criteria first. A session now
// stores its playbook's criteria AND its own (`MAX_STORED_SESSION_CRITERIA`).
describe("criteria room: a playbook's criteria leave the session room for its own", () => {
  const criterion = (key: string, check = { kind: "judge" }) => ({
    key,
    statement: `Criterion ${key}`,
    check,
  });
  /** A playbook whose stages carry 12 criteria, as "Ship a change" does. */
  const shipLikeStages = ["shape", "build", "pr", "checks"].map((key, s) => ({
    key,
    name: key,
    criteria: [0, 1, 2].map((i) => criterion(`${key}-c${s * 3 + i}`)),
  }));

  it("a session following a 12-criteria playbook takes its own criteria on top", async () => {
    const sessionId = await seedSession({ criteria: [] });
    const playbookId = await seedPlaybook({
      stages: shipLikeStages,
      criteria: [],
    });
    const followed = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(followed.status).toBe("updated");
    const stored = (await readRow(sessionId)).criteria as { key: string }[];
    expect(stored).toHaveLength(12);

    // The lane's own two, sent as the whole list (the doors' upsert does the
    // same: stored + new, validated whole).
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      criteria: [
        ...(stored as never[]),
        criterion("lane-own-a", { kind: "human" }),
        criterion("lane-own-b", { kind: "human" }),
      ] as never,
    });
    expect(res.status).toBe("updated");
    const after = (await readRow(sessionId)).criteria as { key: string }[];
    expect(after.map((c) => c.key)).toEqual([
      ...stored.map((c) => c.key),
      "lane-own-a",
      "lane-own-b",
    ]);
  });

  it("following keeps EVERY criterion of the playbook after the session's own (none cut)", async () => {
    const own = [0, 1, 2].map((i) => criterion(`own-${i}`, { kind: "human" }));
    const sessionId = await seedSession({ criteria: own });
    const playbookId = await seedPlaybook({
      stages: shipLikeStages,
      criteria: [],
    });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(res.status === "updated" && res.followRefusal).toBeFalsy();
    const { readCriteria } = await import("@synap/playbooks");
    const read = readCriteria((await readRow(sessionId)).criteria);
    expect(read).toHaveLength(15);
    // The playbook's LAST stage criterion is what a 12 cap dropped.
    expect(read.map((c) => c.key)).toContain("checks-c11");
  });

  it("refuses to follow when the merged list passes what a session stores, and changes nothing", async () => {
    const own = Array.from({ length: 13 }, (_, i) =>
      criterion(`own-${i}`, { kind: "human" })
    );
    const sessionId = await seedSession({ criteria: own });
    const playbookId = await seedPlaybook({
      stages: shipLikeStages,
      criteria: [],
    });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      followPlaybookId: playbookId,
    });
    expect(res.status === "updated" && res.followRefusal).toMatch(
      /at most 24 criteria: its playbook brings 12 and it declares 13/
    );
    const after = await readRow(sessionId);
    expect(after.playbook_id).toBeNull();
    expect((after.criteria as unknown[]).length).toBe(13);
  });
});
