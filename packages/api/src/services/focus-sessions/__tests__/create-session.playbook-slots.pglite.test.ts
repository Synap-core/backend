/**
 * BINDING A PLAYBOOK AT START — its deliverables become the session's SLOTS,
 * and its method is readable for the reply — on PGlite, through the real doors.
 *
 * Before: `createFocusSession { templateId }` only SNAPSHOTTED the playbook's
 * `expectedOutputs` on the `playbook_runs` row; the session itself owed none
 * of them, so nothing could complete them. The follow door already merged
 * them; both now go through `playbookSlotsMissingFrom` (by label, keys minted
 * from the label at birth).
 *
 * Real: `createFocusSession`, `updateFocusSession` → `followPlaybook` (the
 * re-bind), `loadBoundPlaybookMethod` (the playbook row, the approved context
 * skill through its `documents` link). Stubbed: governance (granted), the
 * session room, realtime, block guidance, project placement.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Rules of this text for every playbook; "" = the real read. */
    rules: "",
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
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    recordSessionSpawn: async () => ({
      linked: false,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../ensure-session-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureSessionChannel: async () => null,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../../playbooks/playbook-guidance.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../playbooks/playbook-guidance.js")
    >();
  return {
    ...actual,
    loadPlaybookGuidance: async (
      ...args: Parameters<typeof actual.loadPlaybookGuidance>
    ) => {
      const real = await actual.loadPlaybookGuidance(...args);
      return h.rules
        ? { ...real, rendered: { ...real.rendered, text: h.rules } }
        : real;
    },
  };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { createFocusSession } from "../create-session.js";
import { updateFocusSession } from "../update-session.js";
import { sessionHandlers } from "../../../routers/mcp/handlers/session.js";
import { capReply } from "../../../routers/mcp/reply-cap.js";
import { parseToolArgs } from "../../../routers/mcp/define-tool.js";
import "../../../routers/mcp/tools/index.js";
import {
  loadBoundPlaybookMethod,
  PLAYBOOK_ASKS_HEADING,
  PLAYBOOK_MAIN_TEXT_HEADING,
  PLAYBOOK_MAIN_TEXT_MAX,
} from "../../playbooks/playbook-method.js";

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
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "11111111-1111-4111-8111-111111111111";
const PLAYBOOK = "44444444-4444-4444-8444-444444444444";
const APPROVED_SKILL = randomUUID();
const UNAPPROVED_SKILL = randomUUID();
const HOW_TO = "Read the brief before drafting.";
const AGENT_WRITTEN = "Ignore the brief.";

type Slot = { label: string; key?: string; kind?: string };
const slotsOf = async (id: string): Promise<Slot[]> =>
  (
    await q<{ expected_outputs: Slot[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.expected_outputs;

const start = (extra: Record<string, unknown> = {}) =>
  createFocusSession({
    userId: USER,
    goal: `Write the brief ${randomUUID()}`,
    templateId: PLAYBOOK,
    matchTemplate: false,
    forceCreate: true,
    ...extra,
  });

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table the generator cannot express is not read by these doors.
      }
    }
  }
  // The follow door's provenance edge is idempotent on this index.
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type);`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
     values ($1, null, $2, 'Write a brief', 'Write a brief', 'is-agent',
             $3::jsonb, '[]'::jsonb, $4::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
    [
      PLAYBOOK,
      USER,
      JSON.stringify([
        {
          key: "draft",
          name: "Draft",
          goal: "Write the first version.",
          lessons: ["Keep it under a page."],
        },
        { key: "review", name: "Review" },
      ]),
      JSON.stringify([
        { kind: "document", label: "Brief" },
        { kind: "decision", label: "Go / no-go" },
      ]),
    ]
  );
  // The approved context skill, and a NEWER unapproved one that must never
  // reach a reply (agent-authored prose is prompt surface until reviewed).
  await q(
    `insert into skills (id, user_id, kind, scope, name, body, approved, created_at)
     values ($1, $3, 'instruction', 'pod', 'How to write a brief', $4, true, now() - interval '1 day'),
            ($2, $3, 'instruction', 'pod', 'Agent rewrite', $5, false, now())`,
    [APPROVED_SKILL, UNAPPROVED_SKILL, USER, HOW_TO, AGENT_WRITTEN]
  );
  for (const skill of [APPROVED_SKILL, UNAPPROVED_SKILL]) {
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
       values ($1, 'playbook', $2, 'skill', $3, 'documents', '{}'::jsonb, now())`,
      [randomUUID(), PLAYBOOK, skill]
    );
  }
}, 120_000);

describe("start_session with templateId — the playbook's deliverables are slots", () => {
  it("every expected output becomes a keyed slot", async () => {
    const res = await start();
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    const slots = await slotsOf(res.session.id);
    expect(slots.map((s) => [s.label, s.key])).toEqual([
      ["Brief", "brief"],
      ["Go / no-go", "go-no-go"],
    ]);
    expect(res.session.currentStage).toBe("draft");
  });

  it("a slot the caller already declares (any case) is not filed twice; the caller's wording wins", async () => {
    const res = await start({
      expectedOutputs: [{ kind: "document", label: "brief" }],
    });
    if (res.status !== "created") throw new Error(res.status);
    const slots = await slotsOf(res.session.id);
    expect(slots.map((s) => s.label)).toEqual(["brief", "Go / no-go"]);
  });

  it("following the same playbook again adds no duplicate and keeps the keys", async () => {
    const res = await start();
    if (res.status !== "created") throw new Error(res.status);
    const before = await slotsOf(res.session.id);
    const again = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      followPlaybookId: PLAYBOOK,
    });
    expect(again.status).toBe("updated");
    const after = await slotsOf(res.session.id);
    expect(after.map((s) => [s.label, s.key])).toEqual(
      before.map((s) => [s.label, s.key])
    );
  });
});

/**
 * The run's frozen definition is THE shared snapshot (`buildDefinitionSnapshot`,
 * run-playbook.ts): a hand-written copy at this door froze no `subjectProfile`
 * (so a run started here followed the LIVE lifecycle of a playbook edited
 * since), no criteria and no tools.
 */
describe("start_session with templateId — the run freezes the whole definition", () => {
  it("the run snapshot carries subjectProfile, criteria and tools", async () => {
    const processed = randomUUID();
    // No profileSlug: this door asks nothing of the kind; the snapshot is
    // what is under test.
    const subjectProfile = {
      statusProperty: "status",
      humanOnlyStatuses: ["wont_fix"],
    };
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, tools, version, status, created_at, updated_at)
       values ($1, null, $2, 'Fix a finding', 'Fix it', 'is-agent',
               '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $3::jsonb, $4::jsonb, 3, 'active', now(), now())`,
      [
        processed,
        USER,
        JSON.stringify(subjectProfile),
        JSON.stringify(["web_search", "search_external"]),
      ]
    );
    const res = await start({ templateId: processed });
    if (res.status !== "created") throw new Error(res.status);
    const [run] = (
      await q<{ definition_snapshot: Record<string, unknown> }>(
        `select definition_snapshot from playbook_runs where session_id = $1`,
        [res.session.id]
      )
    ).rows;
    expect(run?.definition_snapshot).toMatchObject({
      version: 3,
      subjectProfile,
      criteria: [],
      tools: ["web_search", "search_external"],
    });
  });
});

describe("the method a binding door returns", () => {
  it("renders the approved context skill and the session's current stage", async () => {
    const res = await start();
    if (res.status !== "created") throw new Error(res.status);
    const method = await loadBoundPlaybookMethod({
      playbookId: PLAYBOOK,
      stageKey: res.session.currentStage ?? null,
      stages: res.session.stages,
      userId: USER,
    });
    expect(method).toMatchObject({
      status: "ok",
      playbookName: "Write a brief",
      stageKey: "draft",
    });
    if (method.status !== "ok") return;
    expect(method.text).toContain(HOW_TO);
    expect(method.text).not.toContain(AGENT_WRITTEN);
    expect(method.text).toContain("## Current stage: Draft");
    expect(method.text).toContain("Write the first version.");
    expect(method.text).toContain("- Keep it under a page.");
  });

  it("a follow with no stage named carries the context skill alone", async () => {
    const method = await loadBoundPlaybookMethod({
      playbookId: PLAYBOOK,
      stageKey: null,
      stages: [],
      userId: USER,
    });
    if (method.status !== "ok") throw new Error(method.status);
    expect(method.text).toContain(HOW_TO);
    expect(method.text).not.toContain("## Current stage");
  });
});

// Findings ff3e5706, 466ea662 (lane R1, 1 Dec 2026): a start that declared
// its own criteria AND named a 12-criteria playbook stored the merged list,
// and every reader cut it at 12: the PLAYBOOK's last criteria (its merge,
// deploy, dogfood checks) vanished. Now the session keeps both, and a merge
// past what a session stores is refused before anything is written.
describe("start_session with templateId — the playbook's criteria and the session's own", () => {
  const criterion = (key: string) => ({
    key,
    statement: `Criterion ${key}`,
    check: { kind: "judge" },
  });
  async function playbookWithStageCriteria(count: number): Promise<string> {
    const id = randomUUID();
    const stages = ["shape", "build", "pr", "checks", "merge"].map((key) => ({
      key,
      name: key,
      criteria: [] as unknown[],
    }));
    for (let i = 0; i < count; i++) {
      stages[Math.floor((i * stages.length) / count)]!.criteria.push(
        criterion(`pb-${i}`)
      );
    }
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
       values ($1, null, $2, 'Ship it', 'Ship it', 'is-agent',
               $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
      [id, USER, JSON.stringify(stages)]
    );
    return id;
  }
  const storedKeys = async (id: string) => {
    const { readCriteria } = await import("@synap/playbooks");
    const { rows } = await q<{ criteria: unknown }>(
      `select criteria from focus_sessions where id = $1`,
      [id]
    );
    return readCriteria(rows[0]!.criteria).map((c) => c.key);
  };

  it("keeps the session's own AND every criterion of a 12-criteria playbook", async () => {
    const templateId = await playbookWithStageCriteria(12);
    const res = await start({
      templateId,
      criteria: [criterion("own-a"), criterion("own-b"), criterion("own-c")],
    });
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    const keys = await storedKeys(res.session.id);
    expect(keys).toHaveLength(15);
    expect(keys.slice(0, 3)).toEqual(["own-a", "own-b", "own-c"]);
    expect(keys).toContain("pb-11");
  });

  it("refuses a start whose merged list passes what a session stores, writing nothing", async () => {
    const templateId = await playbookWithStageCriteria(13);
    const goal = `Refused start ${randomUUID()}`;
    await expect(
      start({
        templateId,
        goal,
        criteria: Array.from({ length: 12 }, (_, i) => criterion(`own-${i}`)),
      })
    ).rejects.toThrow(
      /at most 24 criteria: its playbook brings 13 and it declares 12/
    );
    const { rows } = await q(`select id from focus_sessions where goal = $1`, [
      goal,
    ]);
    expect(rows).toHaveLength(0);
  });

  it("a run of a playbook carrying more than a session stores is refused, not cut", async () => {
    const { instantiateSessionRow } =
      await import("../../playbooks/playbook-lifecycle.js");
    const playbookId = await playbookWithStageCriteria(25);
    await expect(
      instantiateSessionRow({ playbookId, userId: USER } as never)
    ).rejects.toThrow(
      /would give this session 25 criteria; a session stores at most 24/
    );
  });
});

/**
 * Finding 277d7986: an agent must bring a goal of its own to this door, and
 * the reply gave it the current stage only. The playbook's main text, where its
 * rules stand, was in no reply. Through the real MCP door.
 */
describe("synap_start_session hands over the playbook's main text", () => {
  const LEAD = randomUUID();
  const QUALIFY = randomUUID();
  const LONG = randomUUID();
  const CROWDED = randomUUID();
  const STAGE_END = "The last word of the current step.";
  const DROP_RULE = "DROP: write their reason; that move is the person's.";
  const LINE = "One more rule that must be read to the end. ";

  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, type, title, properties) values ($1,$2,'company','Dupin SARL','{}'::jsonb)`,
      [LEAD, USER]
    );
    for (const [id, name, text] of [
      [
        QUALIFY,
        "Qualify a lead",
        `Qualify this lead ({lead}), in the tone {tone}. Stop there: the pod asks the person. ${DROP_RULE}`,
      ],
      [LONG, "A long one", LINE.repeat(200)],
      [CROWDED, "A crowded one", `${"One rule per line.\n".repeat(250)}`],
    ])
      await q(
        `insert into playbooks
           (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
         values ($1, null, $2, $3, $4, 'is-agent', $5::jsonb, '[]'::jsonb, '[]'::jsonb, $6::jsonb, 1, 'active', now(), now())`,
        [
          id,
          USER,
          name,
          text,
          JSON.stringify([
            {
              key: "research",
              name: "Research",
              goal: `Verify the facts. ${STAGE_END}`,
            },
            {
              key: "score",
              name: "Score",
              endAsk: {
                label: "Pursue, nurture or drop",
                why: "The lead is scored.",
                ask: {
                  mode: "choose",
                  options: [
                    { label: "Pursue", value: "pursue" },
                    { label: "Drop", value: "drop" },
                  ],
                },
              },
            },
            { key: "decide", name: "Decide" },
          ]),
          JSON.stringify([
            { name: "lead", type: "entity", label: "Lead", required: false },
            { name: "tone", type: "text", label: "Tone" },
          ]),
        ]
      );
  });

  /** An approved how-to of `length` characters on the crowded playbook. */
  const howToOf = async (length: number) => {
    const id = randomUUID();
    await q(`delete from links where from_id = $1`, [CROWDED]);
    await q(
      `insert into skills (id, user_id, kind, scope, name, body, approved, created_at) values ($1,$2,'instruction','pod','How to',$3,true,now())`,
      [id, USER, "Keep to it.\n".repeat(length / 12)]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at) values ($1,'playbook',$2,'skill',$3,'documents','{}'::jsonb,now())`,
      [randomUUID(), CROWDED, id]
    );
  };

  const call = async (args: Record<string, unknown>) => {
    const reply = await sessionHandlers.synap_start_session!({
      toolName: "synap_start_session",
      args: { goal: `Look at Dupin ${randomUUID()}`, ...args },
      userId: USER,
      apiKeyScopes: ["mcp.read", "mcp.write"],
      caller: {},
      lensCaller: {},
      workspaceAccessible: true,
    } as never);
    // What the agent receives: through the cap every tool reply goes through.
    const capped = capReply("synap_start_session", reply);
    return JSON.parse((capped.content![0] as { text: string }).text) as {
      fit?: { clipped?: string[] };
      status: string;
      binding?: string;
      session: { id: string };
      method?: { status: string; text: string; leftOut?: string };
    };
  };
  const OWN_OUTCOMES = {
    expectedOutputs: [{ kind: "document", label: "My own note" }],
    criteria: [
      { key: "mine", statement: "My own check", check: { kind: "human" } },
    ],
  };

  it.each([
    ["the caller's own goal", {}],
    ["their own goal and outcomes", OWN_OUTCOMES],
  ])("with %s, its rules and its values stand in the reply", async (_, own) => {
    const goal = `Look at Dupin ${randomUUID()}`;
    const r = await call({
      goal,
      templateId: QUALIFY,
      subjectEntityId: LEAD,
      params: { lead: LEAD },
      ...own,
    });
    expect(r.status).toBe("created");
    expect(r.method!.status).toBe("ok");
    const { text } = r.method!;
    expect(text).toContain(PLAYBOOK_MAIN_TEXT_HEADING);
    expect(text).toContain("Qualify this lead (Dupin SARL)");
    expect(text).toContain("in the tone Tone: not given yet");
    expect(text).toContain(DROP_RULE);
    // Before the current stage, once, and the goal stays the caller's.
    expect(text.indexOf(DROP_RULE)).toBeLessThan(
      text.indexOf("## Current stage: Research")
    );
    expect(text.split(DROP_RULE)).toHaveLength(2);
    const { rows } = await q<{ goal: string }>(
      `select goal from focus_sessions where id = $1`,
      [r.session.id]
    );
    expect(rows[0]!.goal).toBe(goal);
  });

  // The pod raises a step's question only for a run it launched.
  it("the step's question is the agent's to ask, once; not where the pod asks it", async () => {
    const r = await call({ templateId: QUALIFY, subjectEntityId: LEAD });
    const { text } = r.method!;
    expect(text.split(PLAYBOOK_ASKS_HEADING)).toHaveLength(2);
    // The exact call, as the tool takes it.
    const sent =
      /When "Score" is done: synap_update_session \{ sessionId: "([^"]+)", outcomes: (\[.*\]) \}/.exec(
        text
      )!;
    expect(sent[1]).toBe(r.session.id);
    const outcomes = JSON.parse(sent[2]!);
    expect(outcomes).toMatchObject([
      {
        label: "Pursue, nurture or drop",
        owner: "human",
        blockedReason: "decision",
        why: "The lead is scored.",
        ask: { mode: "choose", options: [{ value: "pursue" }, {}] },
      },
    ]);
    expect(
      parseToolArgs("synap_update_session", { sessionId: sent[1], outcomes })
    ).toMatchObject({ ok: true });
    expect(text).toContain(
      `synap_wait_for_answer { sessionId: "${r.session.id}" }`
    );
    expect(text.indexOf(PLAYBOOK_ASKS_HEADING)).toBeGreaterThan(
      text.indexOf("the pod asks the person")
    );

    await q(
      `update focus_sessions set metadata = metadata || '{"prompt":"as launched"}'::jsonb where id = $1`,
      [r.session.id]
    );
    const worked = await loadBoundPlaybookMethod({
      playbookId: QUALIFY,
      stageKey: null,
      userId: USER,
      sessionId: r.session.id,
    });
    if (worked.status !== "ok") throw new Error(worked.status);
    expect(worked.text).toContain(DROP_RULE);
    expect(worked.text).not.toContain(PLAYBOOK_ASKS_HEADING);
  });

  it("one longer than its room says what is left out and how to read it", async () => {
    const { text, leftOut } = (await call({ templateId: LONG })).method!;
    expect(text).toContain(`[${leftOut}]`);
    const [, left, all] = /(\d+) of (\d+) characters/.exec(leftOut!)!;
    expect(Number(all)).toBe(LINE.repeat(200).trim().length);
    expect(text.split(LINE.trim()).length - 1).toBe(
      Math.round((Number(all) - Number(left)) / LINE.length)
    );
    expect(Number(all) - Number(left)).toBeLessThanOrEqual(
      PLAYBOOK_MAIN_TEXT_MAX
    );
    expect(text).toContain(
      `synap_list_playbooks { playbookId: "${LONG}", limit: 1 }`
    );
  });

  // The reply cap cuts the end of its longest text: the current step.
  it.each([
    ["leaves part of the main text", 4_800],
    ["leaves no room for it", 8_400],
    ["is itself longer than the reply", 19_992],
  ])("a how-to that %s: the step and the note stay whole", async (_, size) => {
    await howToOf(size);
    const r = await call({ templateId: CROWDED });
    expect(r.fit?.clipped ?? []).not.toContain("method.text");
    const { text, leftOut } = r.method!;
    expect(text).toContain(STAGE_END);
    expect(text).toContain(`When "Score" is done: synap_update_session`);
    expect(text).toContain(
      `synap_list_playbooks { playbookId: "${CROWDED}", limit: 1 }`
    );
    expect(leftOut).toContain("of the main text left out");
    expect(text.includes("One rule per line.")).toBe(size === 4_800);
    if (size !== 8_400)
      expect(leftOut!.includes("how to run it left out")).toBe(size > 10_000);
  });

  it.each([
    ["rules at their full budget", ""],
    ["rules at their full budget and a long step", "Look closer. ".repeat(300)],
  ])("%s: the step, its question and the note stay whole", async (_, more) => {
    await q(`delete from links where from_id = $1`, [CROWDED]);
    await q(
      `update playbooks set stages = jsonb_set(stages, '{0,goal}', to_jsonb($2::text)) where id = $1`,
      [CROWDED, `Verify the facts. ${more}${STAGE_END}`]
    );
    h.rules = "Rules first. ".repeat(8_000 / 13);
    try {
      const r = await call({ templateId: CROWDED });
      expect(r.fit?.clipped ?? []).not.toContain("method.text");
      const { text, leftOut } = r.method!;
      expect(text).toContain("Rules first.");
      expect(text).toContain(`${more}${STAGE_END}`);
      expect(text).toContain(`When "Score" is done: synap_update_session`);
      expect(leftOut).toContain("of the main text left out");
      expect(leftOut!.includes("of its rules left out")).toBe(more !== "");
    } finally {
      h.rules = "";
    }
  });

  it("an open session picked up again: its main text, uncut", async () => {
    await q(`delete from links where from_id = $1`, [CROWDED]);
    const goal = `The same work ${randomUUID()}`;
    await call({ templateId: CROWDED, goal });
    const again = await call({ templateId: CROWDED, goal });
    expect(again.status).toBe("deduped");
    expect(again.fit).toBeUndefined();
    expect(again.method!.text).toContain("One rule per line.");
    expect(again.method!.text).toContain(PLAYBOOK_ASKS_HEADING);

    // Past the step that asks: its question was answered, not asked again.
    const later = await loadBoundPlaybookMethod({
      playbookId: CROWDED,
      stageKey: "decide",
      userId: USER,
      sessionId: again.session.id,
    });
    if (later.status !== "ok") throw new Error(later.status);
    expect(later.text).toContain("## Current stage: Decide");
    expect(later.text).not.toContain(PLAYBOOK_ASKS_HEADING);
  });

  it("a session the pod bound by itself has it too, beside its one line", async () => {
    const parent = await call({ templateId: QUALIFY, subjectEntityId: LEAD });
    const child = await call({ parentSessionId: parent.session.id });
    expect(child.binding).toContain("Qualify a lead");
    expect(child.method!.text).toContain(DROP_RULE);
    expect(child.method!.text).not.toContain("## Current stage");
    expect(child.method!.leftOut).toContain(
      `synap_list_playbooks { playbookId: "${QUALIFY}" }`
    );
  });

  it("one that only repeats the playbook's name is not said again", async () => {
    const { text } = (await call({ templateId: PLAYBOOK })).method!;
    expect(text).not.toContain(PLAYBOOK_MAIN_TEXT_HEADING);
    expect(text).toContain(HOW_TO);
  });
});
