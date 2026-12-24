/**
 * Two concurrent identical captures file ONE set of entities (findings
 * 3cbfd0fa, 71358e8e; durable write receipts, 6e63ad4a).
 *
 * THE BUG, as a person sees it: `synap_capture` answers 503 or times out
 * after it wrote; the agent sends the same capture again and the pod files the
 * entities a second time. The capture door's own guards are a LOOKUP, not a
 * claim: `findPriorCaptureGraphProposal` reads the prior receipt, and
 * `entity-link-idempotency` reads the per-ref link before the create, so a
 * twin that arrives while the first is still writing can miss both.
 *
 * Driven through the REAL MCP dispatcher (`executeMCPToolViaHubProtocol`) into
 * the REAL `synap_capture` handler with a structured `entities[]` payload (two
 * people: the graph lane, no AI), the REAL `submitCaptureGraph`, the REAL
 * `materializeCompositeGraph`, the REAL `entities.create` and the REAL
 * external-link idempotency store, on PGlite with every table and its plain
 * unique indexes (`write_receipts_claim_uq` included).
 *
 * THE HOLD (the narrowest seam): `createAutoApprovedProposal`, the FIRST
 * call's only. It runs after the write receipt is claimed and after the
 * capture's prior-proposal lookup, before the auto-approved receipt row and
 * any entity is committed. The test lowers only the twin's in-flight poll
 * (a wrapper on `claimWriteReceipt` passing `inFlightWaitMs: 200`); production
 * keeps 10 s.
 *
 * Stubbed, and why (what PGlite or this seam cannot do): the session resolver
 * and the hub caller factory (as `write-receipt.pglite.test.ts`), the agent's
 * focus and run receipt room, the intake recorder and the start-work offers
 * (rooms and reads around the write, not the write), the agent-governance
 * verdict (`execute`, so the graph auto-applies as a whitelisted agent's
 * does), the two proposal writers (a plain insert of the same row), the event
 * spine, audit, realtime and side-effect bus (as
 * `composite-twin-approval.pglite.test.ts`).
 *
 * Since plan 7684aee5 A, capture is a guarded write (`write-requests.ts`):
 * the twin is held by the running marker (`operationId`), and a capture whose
 * answer was delivered is a new call (step 4).
 *
 * EXPECTED RED on `negctl/fix/durable-write-receipts` (adapter and middleware
 * at main, so no receipt is claimed): the twin is not held, runs the capture
 * itself and answers `applied` (or `duplicate`), never
 * `outcome: "in_progress"`: step 2 fails. Had it passed, step 4 fails too: the
 * third call is answered by the capture door, not replayed with
 * `writeAck: "duplicate-ignored"`.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The first auto-apply waits here until the test releases it. */
    held: false,
    started: () => {},
    gate: Promise.resolve() as Promise<void>,
    async insertProposal(
      status: string,
      input: Record<string, unknown>
    ): Promise<Record<string, unknown>> {
      const id = (input.id as string | undefined) ?? crypto.randomUUID();
      await state.client!.query(
        `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, session_id, data, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, now(), now())`,
        [
          id,
          status,
          input.proposalType,
          input.targetType,
          input.targetId,
          input.workspaceId ?? null,
          input.agentUserId ?? null,
          input.userId,
          input.sessionId ?? null,
          JSON.stringify(input.data ?? {}),
        ]
      );
      return {
        id,
        data: input.data,
        workspaceId: input.workspaceId ?? null,
        projectId: input.projectId ?? null,
        sessionId: input.sessionId ?? null,
      };
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    registerIdentitySignals: async () => undefined,
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: crypto.randomUUID() }) }
    ),
    resolveGraphWorkspaceFromSlugs: async () => ({
      workspaceId: null,
      rung: 6,
      reason: "pod-wide",
      confidence: 1,
      candidates: [],
      ask: false,
    }),
  };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/agent-governance")
  >()),
  resolveAgentGovernanceDecision: async () => ({ decision: "execute" }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  getBoss: () => ({ send: async () => null }),
}));

// ── The seam: the first auto-apply is held before anything is committed ──
vi.mock("../../../utils/event-backed-proposal.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/event-backed-proposal.js")
  >()),
  createEventBackedProposal: async (input: Record<string, unknown>) => ({
    proposal: await h.insertProposal("pending", input),
    requestedEvent: null,
    correlationId: "c",
  }),
  createAutoApprovedProposal: async (input: Record<string, unknown>) => {
    if (!h.held) {
      h.held = true;
      h.started();
      await h.gate;
    }
    return {
      proposal: await h.insertProposal("auto_approved", input),
      requestedEvent: null,
      completedEvent: null,
      correlationId: "c",
    };
  },
}));
// Only the twin's poll budget is lowered; the production default stays 10 s.
vi.mock(
  "../../../services/write-receipts/write-receipts.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/write-receipts/write-receipts.js")
      >();
    return {
      ...actual,
      claimWriteReceipt: (
        k: Parameters<typeof actual.claimWriteReceipt>[0],
        o: Parameters<typeof actual.claimWriteReceipt>[1] = {}
      ) => actual.claimWriteReceipt(k, { ...o, inFlightWaitMs: 200 }),
    };
  }
);

// ── Around the write, not the write ──
vi.mock("../handlers/shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../handlers/shared.js")>()),
  resolveSessionHandle: async () => undefined,
  createHubProtocolCaller: async () => ({}),
}));
vi.mock("../../hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hub-protocol/utils.js")>()),
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock(
  "../../../services/agent-identity-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/agent-identity-service.js")
    >()),
    getAgentFocusWorkspaceId: async () => undefined,
    getAgentFocusProjectId: async () => null,
  })
);
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/permission-check.js")
  >()),
  resolveAgentRunReceipt: async () => null,
}));
vi.mock(
  "../../../services/intake/ensure-intake-session.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/intake/ensure-intake-session.js")
    >()),
    ensureIntakeSession: async () => ({
      status: "failed",
      sessionId: null,
      error: "stubbed: no intake room in this test",
      requestedSessionId: null,
      requestedSessionIgnored: false,
    }),
  })
);
vi.mock(
  "../../../services/intake/record-structure-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/intake/record-structure-intake.js")
    >()),
    recordStructureIntake: async () => null,
  })
);
vi.mock(
  "../../../services/routing/start-work-offers.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/routing/start-work-offers.js")
    >()),
    loadStartWorkOffers: async () => ({
      status: "none",
      reason: "nothing_landed",
    }),
  })
);
vi.mock(
  "../../../services/proposals/proposal-updates-digest.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/proposals/proposal-updates-digest.js")
    >()),
    takeProposalUpdates: async () => [],
  })
);
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => undefined,
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  }),
}));

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  allSchemaTables,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";

const USER = randomUUID();
const AGENT = randomUUID();
const PERSON_PROFILE = randomUUID();
const TITLES = ["Twin Capture Alma Reyes", "Twin Capture Bruno Okafor"];

/**
 * The table's plain (column-only, non-partial) unique indexes: the receipt
 * claim and the link store's upsert conflict on them, and a table with none
 * would let every insert win (as `composite-twin-approval.pglite.test.ts`).
 */
function uniqueIndexesFor(table: PgTable): string[] {
  const cfg = getTableConfig(table);
  return cfg.indexes
    .map((i) => i.config)
    .filter(
      (c) =>
        c.unique && !c.where && c.columns.every((col) => !(col instanceof SQL))
    )
    .map((c) => {
      const cols = c.columns.map(
        (col) => `"${(col as { name: string }).name}"`
      );
      return `create unique index if not exists "${c.name}" on "${cfg.name}" (${cols.join(", ")});`;
    });
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const entityIdsByTitle = async (): Promise<string[]> =>
  (
    await q<{ id: string }>(
      `select id from entities where title = any($1::text[]) and deleted_at is null order by id`,
      [TITLES]
    )
  ).rows.map((r) => r.id);

let executeMCPToolViaHubProtocol: (typeof import("../adapter.js"))["executeMCPToolViaHubProtocol"];

beforeAll(async () => {
  // The PGlite client is made by the `@synap/database` mock factory, which
  // runs only on the module's first import: import it before using it.
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  for (const t of allSchemaTables()) {
    for (const ddl of uniqueIndexesFor(t)) await h.client!.exec(ddl);
  }
  await q(
    `insert into users (id, email, user_type) values ($1,'owner@x.test','human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@x.test','agent',$2)`,
    [AGENT, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,'person','Person','kind','system','pod',null,true,'{}'::jsonb)`,
    [PERSON_PROFILE]
  );
  // Cold import of the whole dispatcher graph, under the setup's budget.
  ({ executeMCPToolViaHubProtocol } = await import("../adapter.js"));
}, 120_000);

const ARGS = {
  entities: TITLES.map((title) => ({ profileSlug: "person", title })),
};

async function capture() {
  const result = await executeMCPToolViaHubProtocol(
    "synap_capture",
    structuredClone(ARGS),
    USER,
    ["mcp.write"],
    undefined,
    AGENT
  );
  const text = (result.content as Array<{ type: string; text: string }>)[0]
    .text;
  return { result, payload: JSON.parse(text) as Record<string, unknown> };
}

const landedIds = (payload: Record<string, unknown>): string[] =>
  [
    ...((payload.writeReceipt as { entityIds?: string[] } | undefined)
      ?.entityIds ?? []),
  ].sort();

describe("synap_capture: a twin sent while the first still writes", () => {
  it("is told in_progress and creates nothing; one set lands; a retry replays the first ids", async () => {
    const started = new Promise<void>((r) => (h.started = r));
    let release!: () => void;
    h.gate = new Promise<void>((r) => (release = r));

    // 1. The first call, held inside its auto-apply.
    const firstP = capture();
    await Promise.race([
      started,
      firstP.then((r) => {
        throw new Error(
          `the first capture finished without reaching the held seam: ${JSON.stringify(r.payload).slice(0, 400)}`
        );
      }),
    ]);
    expect(await entityIdsByTitle()).toEqual([]);

    // 2. The identical twin, while the first is held.
    const twin = await capture();
    expect(twin.result.isError).toBeFalsy();
    expect(twin.payload.outcome).toBe("in_progress");
    // A guarded write (write-requests.ts): the twin is told which operation.
    expect(typeof twin.payload.operationId).toBe("string");
    expect(await entityIdsByTitle()).toEqual([]);

    // 3. Release the first: exactly ONE set of entities.
    release();
    const first = await firstP;
    expect(first.result.isError).toBeFalsy();
    const ids = await entityIdsByTitle();
    expect(ids).toHaveLength(TITLES.length);
    expect(landedIds(first.payload)).toEqual([...ids].sort());

    // 4. The first answer was delivered: the same capture again is a new
    // call ("no answer delivered means not done yet", plan 7684aee5 A), and
    // the graph's prior-proposal lookup (shared with the callers no wrapper
    // covers: webhooks, imports, backfills) still files nothing new.
    const retry = await capture();
    expect(retry.result.isError).toBeFalsy();
    expect(retry.payload.writeAck).not.toBe("duplicate-ignored");
    expect(await entityIdsByTitle()).toEqual(ids);
  }, 60_000);
});
