/**
 * THE DOOR REPORT at the AI tools' seam, on PGlite: the REAL
 * `executeMCPToolViaHubProtocol` (and, for `synap_call_tool`, the real
 * tools/call handler) around a stand-in for the tools' own handlers, which
 * records filings in the request's ledger as the gate does. The counts are
 * read back from the `health_snapshots` row the report writes. Stubbed: the
 * session resolver (one session of the caller) and the Hub caller.
 *
 * Each claim has its control beside it: the same call with reporting on is
 * counted, so "nothing changed" is never "nothing ran".
 *
 * NOT COVERED: the HTTP door, the real gate behind a ruled tool, and
 * production Postgres.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Every statement the code under test sent (not the test's own). */
    queries: [] as string[],
    /** What the stand-in handler does. */
    handle: (async () => ({ content: [] })) as () => Promise<unknown>,
    sessionId: "",
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, {
          schema,
          logger: {
            logQuery: (sql: string) => {
              state.queries.push(sql);
            },
          },
        });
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../handlers/shared.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSessionHandle: async () => ({
    session: { sessionId: h.sessionId, attribution: "derived" },
    attribution: {
      session: "derived",
      via: "client",
      ambiguous: false,
      openCount: 1,
    },
  }),
  createHubProtocolCaller: async () => ({}),
}));
vi.mock("../../../services/proposals/proposal-updates-digest.js", () => ({
  takeProposalUpdates: async () => [],
}));
vi.mock("../handlers/entity.js", () => ({
  entityHandlers: {
    synap_update_document: () => h.handle(),
    synap_update_entity: () => h.handle(),
    // No rule: it creates a row no id names yet.
    synap_create_document: () => h.handle(),
  },
}));

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { recordFiledProposal, recordWriteSessionFiling } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  DOOR_REPORT_KEY,
  doorReport,
  forgetDoorReportSetting,
  reportDoor,
} from "../../../access/door-report.js";
import { executeMCPToolViaHubProtocol } from "../adapter.js";
import { toolDefinition } from "../define-tool.js";
import { createMCPServer } from "../index.js";
import { toolError } from "../tool-errors.js";
import { NO_UI_RENDERER } from "../ui-tools.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const VIEWER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const DOC = randomUUID();
const SESSION = randomUUID();
/** Two pending proposals of the agent in its session: a review set. */
const FILED = [randomUUID(), randomUUID()];
const TOOL = "synap_update_document";
const UNRULED = "synap_create_document";

const json = (body: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

const applies = async () => {
  recordWriteSessionFiling(SESSION, null);
  return json({ status: "updated", documentId: DOC });
};
const files = async () => {
  recordWriteSessionFiling(SESSION, null);
  recordFiledProposal(FILED[0]!, SESSION);
  return json({ status: "proposed", proposalId: FILED[0] });
};
const throws = (error: unknown) => async () => {
  throw error;
};
const NO = new TRPCError({
  code: "FORBIDDEN",
  message: "No, said the service",
});

/** One call of the viewer's agent. */
const call = (name = TOOL, args: Record<string, unknown> = {}) =>
  executeMCPToolViaHubProtocol(
    name,
    { documentId: DOC, ...args },
    VIEWER,
    ["mcp.read", "mcp.write"],
    undefined,
    AGENT
  );

async function turn(on: boolean) {
  await q(`delete from pod_settings`);
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify(on ? {} : { doorReport: { enabled: false } }),
  ]);
  forgetDoorReportSetting();
}

/** What was counted since the last look, read back from its stored row. */
async function counted(): Promise<Record<string, number>> {
  await doorReport.flushNow();
  const { rows } = await q<{ detail: { breakdown: Record<string, number> } }>(
    `select detail from health_snapshots where metric_key = $1`,
    [DOOR_REPORT_KEY]
  );
  await q(`delete from health_snapshots`);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0]?.detail.breakdown ?? {};
}

const once = (outcome: string) => ({
  [`ai tool|${TOOL}|refuse|may_not_act|agent|${outcome}`]: 1,
});

const env = { ...process.env };

beforeAll(async () => {
  process.env.PUBLIC_URL = "https://pod.acme.synap.live";
  delete process.env.POD_ADMIN_URL;
  h.sessionId = SESSION;
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type] of [
    [OWNER, "human"],
    [VIEWER, "human"],
    [AGENT, "agent"],
  ])
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@t`,
      type,
    ]);
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'space', '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [SPACE, user, role]
    );
  await q(
    `insert into documents (id, user_id, workspace_id, title) values ($1, $2, $3, 'doc')`,
    [DOC, OWNER, SPACE]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status) values ($1, $2, 'Work', 'g', 'active')`,
    [SESSION, VIEWER]
  );
  for (const id of FILED)
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id)
       values ($1, 'pending', 'update', 'document', $2, '{}'::jsonb, $3, $3, $4, $5)`,
      [id, randomUUID(), AGENT, VIEWER, SESSION]
    );
}, 120_000);

beforeEach(async () => {
  h.handle = applies;
  await turn(true);
  await counted();
});

afterAll(() => {
  doorReport.stop();
  process.env = { ...env };
});

it("the two tools the cases rest on: one with a rule, one without", () => {
  expect(toolDefinition(TOOL)?.door).toMatchObject({
    target: { table: "documents", field: "documentId" },
  });
  expect(toolDefinition(UNRULED)?.door).toBeUndefined();
});

describe("what really happened is counted once, beside the verdict", () => {
  const cases: Array<[string, () => Promise<unknown>, string]> = [
    ["applied", applies, "went through"],
    ["filed a request", files, "became a request"],
    ["thrown with a code", throws(NO), "refused"],
    [
      "answered with a code",
      async () => json({ status: "refused", code: "FORBIDDEN", error: "no" }),
      "refused",
    ],
    [
      "the gate's own word",
      async () => json({ status: "denied", reason: "no" }),
      "refused",
    ],
    [
      "thrown, not found",
      throws(new TRPCError({ code: "NOT_FOUND", message: "gone" })),
      "not found",
    ],
    [
      "a service's own coded error",
      throws(Object.assign(new Error("gone"), { code: "NOT_FOUND" })),
      "not found",
    ],
    // A sentence that reads like a refusal is not one.
    [
      "an error with no code",
      async () => toolError("Forbidden: you may not"),
      "failed",
    ],
    [
      "refused for another reason than access",
      async () => json({ status: "refused", code: "CONFLICT", error: "x" }),
      "failed",
    ],
  ];
  it.each(cases)("%s", async (_name, handle, outcome) => {
    h.handle = handle;
    await call().catch(() => undefined);
    expect(await counted()).toEqual(once(outcome));
  });

  it("a dry run is not an act", async () => {
    await call(TOOL, { dryRun: true });
    expect(await counted()).toEqual({});
  });
});

describe("the reply", () => {
  it("is the same with reporting on and off, attribution and review set included", async () => {
    const both = async () => {
      h.handle = applies;
      const applied = await call();
      h.handle = files;
      return [applied, await call()] as const;
    };
    const on = await both();
    expect(Object.keys(await counted())).toHaveLength(2);
    await turn(false);
    const off = await both();
    expect(await counted()).toEqual({});
    expect(JSON.stringify(off)).toBe(JSON.stringify(on));

    // Not vacuous: each reply carries what the adapter's own ledger gives.
    const [applied, filed] = on.map(
      (r) =>
        JSON.parse((r.content[0] as { text: string }).text) as {
          attribution: { filed: unknown };
          reviewSetUrl?: string;
        }
    );
    for (const body of [applied!, filed!])
      expect(body.attribution.filed).toMatchObject({
        status: "ok",
        filedIn: [{ sessionId: SESSION }],
      });
    expect(applied).not.toHaveProperty("reviewSetUrl");
    for (const id of FILED) expect(filed!.reviewSetUrl).toContain(id);
  });

  it("a thrown error is the handler's own, reporting on or off", async () => {
    h.handle = throws(NO);
    const thrown = () =>
      call().then(
        () => null,
        (e: unknown) => e
      );
    expect(await thrown()).toBe(NO);
    expect(await counted()).toEqual(once("refused"));
    await turn(false);
    expect(await thrown()).toBe(NO);
  });
});

describe("counted once, as the outermost door", () => {
  it("a tool called inside another", async () => {
    const inner = () => call("synap_update_entity", { entityId: DOC });
    h.handle = () => {
      h.handle = applies;
      return inner();
    };
    await call();
    expect(await counted()).toEqual(once("went through"));
    // Control: the inner tool, called alone, is counted.
    await inner();
    expect(Object.keys(await counted())).toEqual([
      expect.stringContaining("ai tool|synap_update_entity|"),
    ]);
  });

  it("a tool called inside a Hub route with a rule", async () => {
    await reportDoor(
      {
        kind: "hub route",
        name: "POST /x/{documentId}",
        rule: toolDefinition(TOOL)!.door!,
      },
      { userId: VIEWER, agentUserId: AGENT },
      async () => ({ documentId: DOC }),
      () => call(),
      () => "went through"
    );
    expect(await counted()).toEqual({
      "hub route|POST /x/{documentId}|refuse|may_not_act|agent|went through": 1,
    });
  });

  it("a tool called through synap_call_tool, under its own name", async () => {
    type Handler = (req: unknown, extra: unknown) => Promise<unknown>;
    const server = createMCPServer(
      undefined,
      VIEWER,
      undefined,
      undefined,
      AGENT,
      ["mcp.read", "mcp.write"],
      "hub_inbound",
      null,
      undefined,
      "full",
      NO_UI_RENDERER,
      {
        keyType: "hub_inbound",
        linkedUserId: VIEWER,
        isAgent: true,
        grant: null,
      }
    ) as unknown as { _requestHandlers: Map<string, Handler> };
    const result = (await server._requestHandlers.get("tools/call")!(
      {
        method: "tools/call",
        params: {
          name: "synap_call_tool",
          arguments: {
            tool: TOOL,
            arguments: {
              documentId: DOC,
              ops: [{ op: "replace_text", find: "a", replace: "b" }],
            },
          },
        },
      },
      { signal: new AbortController().signal, sendNotification: vi.fn() }
    )) as CallToolResult;
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(await counted()).toEqual(once("went through"));
  });
});

it("a tool with no rule reads nothing for the report", async () => {
  const readsOf = async (tool: string) => {
    h.queries.length = 0;
    await call(tool);
    return [...h.queries];
  };
  // What the process reads once and keeps.
  await readsOf(UNRULED);
  const on = await readsOf(UNRULED);
  await turn(false);
  expect(await readsOf(UNRULED)).toEqual(on);
  expect(on.join()).not.toContain("pod_settings");
  expect(await counted()).toEqual({});
  // Control: a rule is read for.
  await turn(true);
  expect((await readsOf(TOOL)).join()).toContain("pod_settings");
});
