/**
 * What was SAID reaches Synap's own renderers alone, through EVERY read a
 * cell may make (frame read door rule 14, `frame-said.ts`).
 *
 * One session is seeded whose room, answered question, relayed answer and
 * request each hold a marked word. Then every op that is not Synap-only is
 * asked, by a third-party pack's cell that declares it, through the REAL Hub
 * route, the REAL door and the REAL procedures on PGlite. No answer may hold
 * a marked word.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the list of asks equals the list of ops, derived from the table: a new
 *    op with no ask fails here (rules out "the next read is not looked at");
 *  - an op that could not answer here is named with its status, so a read
 *    that failed is never taken for a clean one;
 *  - Synap's own cell gets the words (rules out "the seed holds none", and
 *    "the room of Synap's own cells went empty").
 *
 * Not seen here: the ops of `NOT_ANSWERED` (each needs a service this test
 * has not got, or a person signed in), and words a read shows as a TITLE (a
 * session's, a request's) or as the question itself (its `why`, its options,
 * on a Home's needs-you rows): what waits is told by its name.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  CELL_BRIDGE_READ_OP_NAMES,
  isCellBridgeSynapOnlyReadOp,
} from "@synap-core/types/cell-bridge";
import { OpenAPIHono } from "@hono/zod-openapi";
import { buildStoredConstraints } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { FRAME_READS_WITH_WORDS } from "../../../services/surfaces/frame-said.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const COLLEAGUE = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const KIND = randomUUID();
const TASK = randomUUID();
const SESSION = randomUUID();
const ROOM = randomUUID();
const PROJECT = randomUUID();
const PLAYBOOK = randomUUID();
const AUTOMATION = randomUUID();
const RUN = randomUUID();
const DOC = randomUUID();
const VIEW = randomUUID();
const STATUS = randomUUID();
const CAPABILITY = randomUUID();

/** Every marked word holds this. */
const MARK = "zqwordz";
/** A search asks for this: its answer repeats the question, never the mark. */
const QUERY = "launch";

/** One ask per op a cell that is not Synap's own may make. */
const ASKS: Record<string, Record<string, string | number | boolean>> = {
  "entities.list": { profileSlug: "task" },
  "entities.count": { profileSlug: "task" },
  "entities.aggregate": { profileSlug: "task", fn: "count" },
  "entities.get": { id: TASK },
  "entities.recent": {},
  "entities.window": {
    from: "2026-01-01T00:00:00Z",
    to: "2026-01-08T00:00:00Z",
  },
  "views.list": {},
  "views.get": { id: VIEW },
  "views.execute": { id: VIEW },
  "profiles.list": {},
  "profiles.get": { identifier: "task" },
  "propertyDefs.list": {},
  "lifecycle.board": { profileSlug: "task" },
  "lifecycle.throughput": { profileSlug: "task" },
  "lifecycle.home": {},
  "lifecycle.moving": {},
  "lifecycle.get": { profileSlug: "task" },
  "flow.of": { profileSlug: "task" },
  "attention.needsYou": { profileSlug: "task" },
  "attention.count": { profileSlug: "task" },
  "attention.needsYouCount": {},
  "sessions.list": { status: "all", kind: "all" },
  "sessions.get": { id: SESSION },
  "sessions.ask": { id: SESSION, slot: "name" },
  "lens.page": {},
  "documents.get": { documentId: DOC },
  "documents.picture": { documentId: DOC },
  "playbook.process": { playbookId: PLAYBOOK },
  "playbook.scorecard": { playbookId: PLAYBOOK },
  "playbooks.list": {},
  "playbooks.get": { id: PLAYBOOK },
  "project.pillars": { id: PROJECT },
  "graph.of": { id: TASK },
  "graph.skeleton": {},
  "relations.from": { sourceIds: TASK },
  "relations.types": {},
  "relations.members": { id: TASK },
  "automations.list": {},
  "automations.runs": { automationId: AUTOMATION },
  "automations.get": { id: AUTOMATION },
  "automations.run": { id: RUN },
  "surfaces.of": { kind: "entity", id: TASK },
  "connections.list": {},
  "capabilities.list": {},
  "capabilities.get": { id: CAPABILITY },
  "space.health": {},
  "pod.forecasts": {},
  "pod.health": {},
  "kinds.map": {},
  "data.map": {},
  "engine.map": {},
  "data.kinds": {},
  "data.spaces": {},
  "work.graph": {},
  "find.things": { query: QUERY },
  "search.records": { query: QUERY },
  "palette.search": { query: QUERY },
  "palette.route": { query: QUERY },
  "commands.list": {},
  "query.understand": { query: QUERY },
  "intelligence.commands": {},
  "ask.answer": { query: QUERY },
  "events.window": { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" },
  "source.live": { provider: "p", kind: "k" },
  "source.image": { provider: "p", kind: "k", id: "i" },
};

/** The ops that answer nothing in this test, and the status each gives. */
const NOT_ANSWERED: Record<string, number> = {
  // A pod admin's.
  "pod.forecasts": 403,
  "pod.health": 403,
  // A signed-in person's, never a key's.
  "source.live": 403,
  "source.image": 403,
  // The search service. It refuses the `messages` collection by its input.
  "search.records": 500,
  // The raw SQL client. Its answer is an allowlist with no text.
  "events.window": 500,
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const keyOf = (pack: string, op: string) => `cell:${pack}:${op}`;

async function read(pack: string, op: string, params = ASKS[op]) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  const res = await app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surface: { kind: "cell", typeKey: keyOf(pack, op) },
      op,
      params,
      workspaceId: WS,
    }),
  });
  return { status: res.status, text: await res.text() };
}

const said = (what: string) => `${MARK} ${what}`;

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, name, user_type) values
       ($1,'me@x.test','Me','human'), ($2,$4,'A colleague','human'), ($3,'agent@x.test','An agent','agent')`,
    [ME, COLLEAGUE, AGENT, `${MARK}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [WS, ME]
  );
  for (const [who, role] of [
    [ME, "owner"],
    [COLLEAGUE, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,$3)`,
      [WS, who, role]
    );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Project')`,
    [PROJECT, ME, WS]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'task','Task','kind','system','workspace',true,'{}'::jsonb,null)`,
    [KIND]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1,'status','string',$2::jsonb)`,
    [
      STATUS,
      JSON.stringify(
        buildStoredConstraints({
          enumOptions: [
            { key: "open", category: "open" },
            { key: "closed", category: "done" },
          ],
        })
      ),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1,$2,true)`,
    [KIND, STATUS]
  );
  await q(
    `insert into capabilities (id, workspace_id, created_by, name) values ($1,$2,$3,'A capability')`,
    [CAPABILITY, WS, ME]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,$4,'task','A task','{"status":"open"}'::jsonb,'{}'::jsonb)`,
    [TASK, ME, WS, KIND]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$2,$3,'A document','text','','',0,'text/markdown','{}'::jsonb)`,
    [DOC, ME, WS]
  );
  await q(
    `insert into views (id, workspace_id, user_id, type, category, name, scope_profile_ids) values ($1,$2,$3,'table','structured','A view',$4)`,
    [VIEW, WS, ME, [KIND]]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,'A playbook','Do it','active','is-agent')`,
    [PLAYBOOK, WS, ME]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, status, trigger_type, trigger_config, flow_definition)
     values ($1,$2,$3,'An automation','active','manual','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb)`,
    [AUTOMATION, WS, ME]
  );
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, status, started_at) values ($1,$2,$3,'completed',now())`,
    [RUN, AUTOMATION, WS]
  );

  // The session: an answered question, one whose answer an agent relayed and
  // that is still owed; its room; a request it waits on.
  const now = new Date().toISOString();
  const answer = {
    text: said("the answer"),
    question: "Which name?",
    messageId: null,
    answeredBy: ME,
    answeredAt: now,
  };
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, title, created_at, updated_at)
     values ($1,$2,$3,'group','focus_session',$4,'A room',now(),now())`,
    [ROOM, ME, WS, SESSION]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, subject_entity_id, playbook_id, goal, title, status, expected_outputs, metadata, channel_id, criteria, stages, verification_report, created_at, updated_at, started_at)
     values ($1,$2,$3,$4,$5,$6,'Launch it','A session','active',$7::jsonb,$8::jsonb,$9,$10::jsonb,$11::jsonb,$12::jsonb,now(),now(),now())`,
    [
      SESSION,
      ME,
      WS,
      PROJECT,
      TASK,
      PLAYBOOK,
      JSON.stringify([
        {
          key: "name",
          kind: "decision",
          label: "The name",
          owner: "agent",
          status: "done",
          answer,
          answerHistory: [answer],
          why: "It goes on the page",
          returnedReason: said("why it came back"),
          clearedBy: { note: said("what cleared it") },
          ask: {
            mode: "provide",
            did: said("what the agent did"),
            show: [{ text: said("what it shows") }],
            lookedAt: [{ kind: "entity", id: TASK, note: said("a look") }],
          },
        },
        {
          key: "price",
          kind: "decision",
          label: "The price",
          owner: "human",
          owedSince: now,
          blockedReason: "decision",
          askedBy: AGENT,
          why: "It sets the budget",
          ask: { mode: "choose", options: [{ label: "Ten" }] },
          pendingRelay: {
            text: said("the relayed answer"),
            relayedBy: AGENT,
            relayedAt: now,
          },
        },
      ]),
      JSON.stringify({ prompt: said("the prompt") }),
      ROOM,
      JSON.stringify([
        {
          key: "good",
          statement: "It reads well",
          check: {
            kind: "judge",
            hint: said("a hint to the judge"),
            params: { note: said("a judge's argument") },
          },
        },
      ]),
      JSON.stringify([
        {
          key: "write",
          name: "Write",
          lessons: [said("a lesson")],
          suggestedTasks: [said("a task")],
          expectedOutputs: [{ key: "x", kind: "note", label: "X", answer }],
        },
      ]),
      JSON.stringify({ summary: said("the report") }),
    ]
  );
  // Its last run ended, with a verdict and the line it wrote about why; its
  // criterion was graded, with the reason and what was looked at.
  await q(
    `insert into session_runners (session_id, client_key, user_id, harness, conversation_id, process_key, state, state_since, verdict, verdict_reason, exit_code, first_seen_at, last_seen_at, run_epoch, agent_user_id)
     values ($1,'key:1',$2,'claude-code','','host:1','ended',now() - interval '1 minute',$3,$4,'0',now() - interval '1 hour',now() - interval '1 minute',1,$5)`,
    [SESSION, ME, said("a verdict"), said("why the run ended"), AGENT]
  );
  await q(
    `insert into session_evaluations (id, session_id, user_id, criterion_key, verdict, evaluator_kind, rationale, evidence, attempt, created_at)
     values (gen_random_uuid(),$1,$2,'good','pass','human',$3,$4::jsonb,1,now())`,
    [
      SESSION,
      ME,
      said("why it passes"),
      JSON.stringify({ note: said("the evidence") }),
    ]
  );
  for (const [member, kind] of [
    [ME, "human"],
    [COLLEAGUE, "human"],
    [AGENT, "ai_agent"],
  ])
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(),$1,$2,$3,'member')`,
      [ROOM, member, kind]
    );
  for (const [role, author, content, metadata] of [
    ["user", "human", said("a colleague wrote"), {}],
    [
      "assistant",
      "ai_agent",
      said("an agent asked"),
      { roomPost: { kind: "question" } },
    ],
  ] as const)
    await q(
      `insert into messages (id, channel_id, role, author_type, content, metadata, user_id, "timestamp", hash)
       values (gen_random_uuid(),$1,$2,$3,$4,$5::jsonb,$6,now(),'h')`,
      [ROOM, role, author, content, JSON.stringify(metadata), COLLEAGUE]
    );
  await q(
    `insert into proposals (id, workspace_id, proposal_type, target_type, target_id, status, session_id, created_by, data, created_at, updated_at)
     values (gen_random_uuid(),$1,'update','entity',$2,'pending',$3,$4,$5::jsonb,now(),now())`,
    [
      WS,
      TASK,
      SESSION,
      AGENT,
      JSON.stringify({ reasoning: said("why it asks"), sourceId: ME }),
    ]
  );

  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1), ('acme-pack','2.0.0','b','19','acme',$1)`,
    [ME]
  );
  for (const pack of ["synap-renderers", "acme-pack"])
    for (const op of Object.keys(ASKS))
      await q(
        `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads, trust_level)
         values ($1, null, 'Cell', 'frame', 'export default () => null', true, $2::jsonb, 'installed')`,
        [keyOf(pack, op), JSON.stringify([{ op }])]
      );
}, 120_000);

describe("what was said reaches Synap's own renderers alone", () => {
  it("asks every read that is not Synap-only", () => {
    expect(Object.keys(ASKS).sort()).toEqual(
      CELL_BRIDGE_READ_OP_NAMES.filter(
        (op) => !isCellBridgeSynapOnlyReadOp(op)
      ).sort()
    );
  });

  it("a third-party cell gets no word of it, from any of them", async () => {
    const told: string[] = [];
    const notAnswered: Record<string, number> = {};
    const why: string[] = [];
    for (const op of Object.keys(ASKS)) {
      const { status, text } = await read("acme-pack", op);
      if (status !== 200) {
        notAnswered[op] = status;
        why.push(`${op}: ${text.slice(0, 160)}`);
      }
      if (text.includes(MARK)) told.push(op);
    }
    expect(told).toEqual([]);
    expect(notAnswered, why.join("\n")).toEqual(NOT_ANSWERED);
  }, 120_000);

  it("Synap's own cell gets it, from each read that is trimmed for others", async () => {
    const silent: string[] = [];
    for (const op of FRAME_READS_WITH_WORDS)
      if (!(await read("synap-renderers", op)).text.includes(MARK))
        silent.push(op);
    expect(silent).toEqual([]);
  }, 60_000);

  it("a third-party cell still reads where the session stands and how much it waits on", async () => {
    const { continuation, outcomes } = JSON.parse(
      (await read("acme-pack", "sessions.get")).text
    ) as {
      continuation: {
        session: { status: string };
        userMustDecide: { owedSlots: { total: number; items: unknown[] } };
        room: { status: string };
        live: { state: string; ended: Record<string, unknown> | null };
      };
      outcomes: {
        outcomes: Array<{ key: string; met: boolean }>;
        inputs: object[];
      };
    };
    expect(continuation.session.status).toBe("active");
    expect(continuation.userMustDecide.owedSlots).toMatchObject({
      total: 1,
      items: [],
    });
    expect(continuation.room.status).toBe("unavailable");
    expect(continuation.live.state).toBe("ended");
    expect(Object.keys(continuation.live.ended!).sort()).toEqual([
      "at",
      "exitCode",
      "labelKey",
      "result",
    ]);
    expect(outcomes.outcomes.find((o) => o.key === "name")?.met).toBe(true);
    expect(outcomes.inputs.length).toBeGreaterThan(0);
    for (const input of outcomes.inputs)
      expect(input).not.toHaveProperty("why");
  });
});

describe("`palette.acts` through the door", () => {
  it("is Synap's alone, and what was typed is not kept, even as a hash", async () => {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads, trust_level)
       values ($1, null, 'Cell', 'frame', 'export default () => null', true, $2::jsonb, 'installed')`,
      [
        keyOf("acme-pack", "palette.acts"),
        JSON.stringify([{ op: "palette.acts" }]),
      ]
    );
    for (const text of ["one.example", "someone@other.example"]) {
      const { status, text: answer } = await read("acme-pack", "palette.acts", {
        text,
      });
      expect([status, JSON.parse(answer).code]).toEqual([
        403,
        "FRAME_READ_SYNAP_ONLY",
      ]);
    }
    const { rows } = await q<{ params_hash: string }>(
      `select params_hash from frame_read_log where op = 'palette.acts'`
    );
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.params_hash)).size).toBe(1);
  });
});
