/**
 * BIND ON FACTS through the real doors, on PGlite (founder decisions d01–d03,
 * 2026-11-05): `createFocusSession { bindOnFacts }` binds the playbook a FACT
 * names, and `updateFocusSession` re-runs the facts ONCE when a subject first
 * arrives. Every bind goes through the real follow door (`followPlaybook`):
 * `playbookId`, a `playbook_runs` row, `metadata.boundBy`.
 *
 * Real: `createFocusSession`, `updateFocusSession`, `followPlaybook`,
 * `bindOnFacts`, the facts ladder. Stubbed: governance (granted), the session
 * room, realtime, block guidance, project placement, the spawn edge, and the
 * TEXT matcher (it returns one candidate, so a reply can be seen dropping it
 * when a fact binds).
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
    parents: new Map<string, string>(),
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
    recordSessionSpawn: async (p: {
      childSessionId: string;
      parentSessionId: string;
    }) => {
      h.parents.set(p.childSessionId, p.parentSessionId);
      return { linked: true, suspendedIntentRecorded: false };
    },
    getParentSessionId: async (id: string) => h.parents.get(id) ?? null,
    // The caller's explicit project is the placement (no lens inference here).
    resolveSessionProjectPlacement: async (
      _db: unknown,
      p: { explicitProjectId?: string | null }
    ) => ({ projectId: p.explicitProjectId ?? null }),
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
vi.mock("../match-session-template.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  matchSessionTemplate: async () => ({
    candidates: [
      {
        id: "99999999-9999-4999-8999-999999999999",
        name: "Words matched",
        score: 1,
        reason: "You mentioned “bug”",
        scope: "session",
        templateKind: "Process",
      },
    ],
    optOut: "pass templateId: null",
  }),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { createFocusSession } from "../create-session.js";
import { updateFocusSession } from "../update-session.js";
import { BINDING_LINE_MAX } from "../resolve-binding-rung.js";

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
const AGENT = "22222222-2222-4222-8222-222222222222";
const ISSUE_PROFILE = randomUUID();
const NOTE_PROFILE = randomUUID();
const FIX = randomUUID(); // active, runs on an issue
const DRAFT_FOR_TASK = randomUUID(); // draft, runs on a task
const TASK_PROFILE = randomUUID();
const OTHER = randomUUID(); // active, no subject
const GRANT_PROFILE = randomUUID();
const GRANTING = randomUUID(); // active, runs on a grant-kind, GRANTS a tool
// A space the user is an owner-member of, a project whose home is that space,
// and a project with no home space (pod-personal).
const SPACE = randomUUID();
const HOMED_PROJECT = randomUUID();
const HOMELESS_PROJECT = randomUUID();
const IN_SPACE = randomUUID(); // active, no subject, lives in SPACE
const MAIN_RED = randomUUID(); // active, no subject, lives in SPACE
// Required params (E3: a server bind answers them from facts or offers).
const WAVE = randomUUID(); // active, no subject, requires `waveName`
const CHORE_PROFILE = randomUUID();
const CHORE = randomUUID(); // active, runs on a chore-kind, requires text `chore`
const BUG_PROFILE = randomUUID();
const BUG = randomUUID(); // active, runs on a bug-kind, requires entity `bug`
// A kind with a declared path: draft, sent, paid (done).
const INVOICE_PROFILE = randomUUID();
const INVOICE_STATUS = randomUUID();
const BILL = randomUUID(); // active, runs on an invoice; one stage is "paid"
const RELEASE = randomUUID(); // active, no subject, requires choice `channel`

async function insertPlaybook(
  id: string,
  name: string,
  status: string,
  subjectProfile: unknown,
  workspaceId: string | null = null,
  stages: unknown[] = [],
  params: unknown[] = []
) {
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, version, status, scope, created_at, updated_at)
     values ($1, $7, $2, $3, $3, 'external-agent', $8::jsonb,
             $4::jsonb, '[]'::jsonb, $9::jsonb, $5::jsonb, 1, $6, 'session', now(), now())`,
    [
      id,
      USER,
      name,
      JSON.stringify([
        {
          key: `${name.toLowerCase().replace(/\W+/g, "-")}-done`,
          statement: `${name} done`,
          check: { kind: "human" },
        },
      ]),
      subjectProfile === null ? null : JSON.stringify(subjectProfile),
      status,
      workspaceId,
      JSON.stringify(stages),
      JSON.stringify(params),
    ]
  );
}

async function entityOf(profileId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, created_at, updated_at)
     values ($1, $2, null, $3, 'x', 'A thing', '{}'::jsonb, now(), now())`,
    [id, USER, profileId]
  );
  return id;
}

type Row = {
  playbook_id: string | null;
  current_stage: string | null;
  metadata: Record<string, unknown>;
};
const rowOf = async (id: string): Promise<Row> =>
  (
    await q<Row>(
      `select playbook_id, current_stage, metadata from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!;
/** The param questions a session owes a person (`paramOwedSlots`). */
const paramSlotsOf = async (id: string) =>
  (
    await q<{ expected_outputs: Array<Record<string, unknown>> | null }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.expected_outputs?.filter((o) => o.kind === "playbook_param") ?? [];
const runsOf = async (id: string) =>
  (
    await q<{ playbook_id: string }>(
      `select playbook_id from playbook_runs where session_id = $1`,
      [id]
    )
  ).rows;

const start = async (extra: Record<string, unknown> = {}) => {
  const res = await createFocusSession({
    userId: USER,
    goal: `Fix the bug ${randomUUID()}`,
    matchTemplate: true,
    bindOnFacts: true,
    forceCreate: true,
    ...extra,
  });
  if (res.status !== "created") throw new Error(res.status);
  return res;
};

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
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type);`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'agent@x.test', 'Agent', 'agent')`,
    [AGENT]
  );
  for (const [id, slug] of [
    [ISSUE_PROFILE, "issue"],
    [NOTE_PROFILE, "note"],
    [TASK_PROFILE, "task"],
    [GRANT_PROFILE, "grant-kind"],
    [CHORE_PROFILE, "chore-kind"],
    [BUG_PROFILE, "bug-kind"],
    [INVOICE_PROFILE, "invoice"],
  ] as const) {
    await q(
      `insert into profiles (id, slug, display_name, scope, created_at, updated_at) values ($1, $2, $2, 'system', now(), now())`,
      [id, slug]
    );
  }
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at) values ($1, 'status', 'enum', $2::jsonb, now(), now())`,
    [
      INVOICE_STATUS,
      JSON.stringify({
        enumOptions: [
          { key: "draft", label: "Draft", category: "open" },
          { key: "sent", label: "Sent", category: "active" },
          { key: "paid", label: "Paid", category: "done" },
        ],
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [INVOICE_PROFILE, INVOICE_STATUS]
  );
  await insertPlaybook(
    BILL,
    "Bill a client",
    "active",
    { profileSlug: "invoice" },
    null,
    [
      { key: "prepare", name: "Prepare", subjectStatus: "draft" },
      { key: "send", name: "Send", onApproved: "sent" },
      { key: "paid", name: "Paid", subjectStatus: "paid" },
    ]
  );
  await insertPlaybook(FIX, "Fix a bug", "active", { profileSlug: "issue" });
  await insertPlaybook(DRAFT_FOR_TASK, "Do a task", "draft", {
    profileSlug: "task",
  });
  await insertPlaybook(OTHER, "Something else", "active", null);
  await insertPlaybook(GRANTING, "Grants a tool", "active", {
    profileSlug: "grant-kind",
  });
  await q(
    `insert into workspaces (id, name, owner_id, created_at, updated_at) values ($1, 'Builder', $2, now(), now())`,
    [SPACE, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), SPACE, USER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, created_at, updated_at) values ($1, $3, $2, 'Homed', now(), now()), ($4, $3, null, 'Homeless', now(), now())`,
    [HOMED_PROJECT, SPACE, USER, HOMELESS_PROJECT]
  );
  await insertPlaybook(IN_SPACE, "Run a wave", "active", null, SPACE);
  await insertPlaybook(MAIN_RED, "Fix main red", "active", null, SPACE, [
    { key: "claim", name: "Claim" },
    { key: "fix", name: "Fix" },
  ]);
  await insertPlaybook(
    WAVE,
    "Run a wave",
    "active",
    null,
    null,
    [],
    [
      {
        name: "waveName",
        label: "What the wave ships, in a few words",
        type: "text",
        required: true,
      },
      { name: "branch", type: "text" },
    ]
  );
  await insertPlaybook(
    CHORE,
    "Maintain",
    "active",
    { profileSlug: "chore-kind" },
    null,
    [],
    [{ name: "chore", type: "text", required: true }]
  );
  await insertPlaybook(
    BUG,
    "Fix a bug kind",
    "active",
    { profileSlug: "bug-kind" },
    null,
    [],
    [{ name: "bug", type: "entity", required: true }]
  );
  await insertPlaybook(
    RELEASE,
    "Release",
    "active",
    null,
    null,
    [],
    [
      {
        name: "channel",
        type: "choice",
        options: ["fast", "stable"],
        required: true,
      },
    ]
  );
  await q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at)
     values ($1, null, 'playbook', $2, 'tool', 'some-tool', 'grants', '{}'::jsonb, $3, now())`,
    [randomUUID(), GRANTING, USER]
  );
}, 120_000);

describe("at start: a fact binds through the follow door", () => {
  it("the subject's kind binds its one active playbook, recorded on boundBy, said in ONE line", async () => {
    const res = await start({ subjectEntityId: await entityOf(ISSUE_PROFILE) });
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBe(FIX);
    expect(row.metadata.boundBy).toMatchObject({
      rung: "subject",
      playbookId: FIX,
      phase: "start",
    });
    expect(row.metadata.bindOffered).toBeUndefined();
    expect(row.metadata.followedVia).toBe("attach");
    expect(await runsOf(res.session.id)).toEqual([{ playbook_id: FIX }]);
    expect(res.session.playbookId).toBe(FIX);
    expect(res.binding).toContain(FIX);
    expect(res.binding!.length).toBeLessThanOrEqual(BINDING_LINE_MAX);
    // The words were never going to bind; the ranked block is dropped.
    expect(res.playbooks).toBeUndefined();
  });

  it("a FINISHED subject binds nothing, though a stage carries its status; an open one beside it binds", async () => {
    const invoice = async (status: string) => {
      const id = await entityOf(INVOICE_PROFILE);
      await q(
        `update entities set status = $2, properties = $3::jsonb where id = $1`,
        [id, status, JSON.stringify({ status })]
      );
      return id;
    };
    const paid = await start({ subjectEntityId: await invoice("paid") });
    expect((await rowOf(paid.session.id)).playbook_id).toBeNull();
    expect((await rowOf(paid.session.id)).metadata.boundBy).toBeUndefined();
    expect(paid.binding).toBeUndefined();
    expect(await runsOf(paid.session.id)).toEqual([]);

    const sent = await start({ subjectEntityId: await invoice("sent") });
    const row = await rowOf(sent.session.id);
    expect(row.playbook_id).toBe(BILL);
    expect(row.metadata.boundBy).toMatchObject({ rung: "subject" });
  });

  it("a DRAFT playbook for the subject's kind binds nothing: the start is as before", async () => {
    const res = await start({ subjectEntityId: await entityOf(TASK_PROFILE) });
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
    expect(res.binding).toBeUndefined();
    expect(await runsOf(res.session.id)).toEqual([]);
    // The text suggestions ride as before.
    expect(res.playbooks?.candidates).toHaveLength(1);
  });

  it("a door that does not ask (a person's start) binds nothing", async () => {
    const res = await start({
      subjectEntityId: await entityOf(ISSUE_PROFILE),
      bindOnFacts: undefined,
    });
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
    expect(res.binding).toBeUndefined();
  });

  it("templateId: null skips the suggestions and the parent's playbook, not the subject's", async () => {
    const res = await start({
      subjectEntityId: await entityOf(ISSUE_PROFILE),
      templateId: null,
    });
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBe(FIX);
    expect(row.metadata.boundBy).toMatchObject({ rung: "subject" });
    expect(row.metadata.parentPlaybookDeclinedAt).toBeTruthy();
    expect(res.playbooks).toBeUndefined();
  });

  it("an explicit templateId wins and is recorded as rung explicit", async () => {
    const res = await start({
      subjectEntityId: await entityOf(ISSUE_PROFILE),
      templateId: OTHER,
    });
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBe(OTHER);
    expect(row.metadata.boundBy).toMatchObject({
      rung: "explicit",
      playbookId: OTHER,
    });
    expect(res.binding).toBeUndefined();
  });

  it("a lane inherits the playbook its parent follows", async () => {
    const parent = await start({ templateId: OTHER });
    const child = await start({ parentSessionId: parent.session.id });
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBe(OTHER);
    expect(row.metadata.boundBy).toMatchObject({ rung: "parent" });
    expect(row.metadata.parentPlaybookDeclinedAt).toBeUndefined();
  });

  it("a lane started with templateId: null does not inherit: no run, no merged criteria (finding 42e4af30)", async () => {
    const parent = await start({ templateId: OTHER });
    expect((await rowOf(parent.session.id)).playbook_id).toBe(OTHER);
    const child = await start({
      parentSessionId: parent.session.id,
      templateId: null,
    });
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBeNull();
    expect(row.metadata.boundBy).toBeUndefined();
    expect(await runsOf(child.session.id)).toEqual([]);
    expect(child.binding).toBeUndefined();
    const { criteria } = (
      await q<{ criteria: Array<{ key: string }> }>(
        `select criteria from focus_sessions where id = $1`,
        [child.session.id]
      )
    ).rows[0]!;
    expect(criteria.map((c) => c.key)).not.toContain("something-else-done");
  });
});

describe("binding reads the space the session space ladder placed (W3)", () => {
  it("a lane in a project sits in its parent's space and inherits its space playbook", async () => {
    const parent = await start({
      projectId: HOMED_PROJECT,
      templateId: IN_SPACE,
    });
    expect(parent.session.workspaceId).toBe(SPACE);
    expect((await rowOf(parent.session.id)).playbook_id).toBe(IN_SPACE);
    const child = await start({
      projectId: HOMED_PROJECT,
      parentSessionId: parent.session.id,
    });
    expect(child.session.workspaceId).toBe(SPACE);
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBe(IN_SPACE);
    expect(row.metadata.boundBy).toMatchObject({ rung: "parent" });
  });

  it("a `main red:` title in a project binds the space's main-red playbook", async () => {
    const res = await start({
      projectId: HOMED_PROJECT,
      title: "main red: backend Full suite @abcdef12",
    });
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBe(MAIN_RED);
    expect(row.metadata.boundBy).toMatchObject({ rung: "main-red" });
    // A bind at the start is a birth: the session is in the first stage, so
    // its stage-gated criteria can be graded as the work moves.
    expect(row.current_stage).toBe("claim");
  });

  it("a session the ladder leaves in no space never binds a space's playbook", async () => {
    const res = await start({
      projectId: HOMELESS_PROJECT,
      title: "main red: backend Full suite @abcdef12",
    });
    expect(res.session.workspaceId ?? null).toBeNull();
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
  });
});

describe("later: the first subject re-runs the facts, once", () => {
  it("binds when a subject first arrives on an unbound session", async () => {
    const res = await start();
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
    const up = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(ISSUE_PROFILE),
    });
    if (up.status !== "updated") throw new Error(up.status);
    expect(up.session.playbookId).toBe(FIX);
    expect(up.binding).toContain(FIX);
    expect((await rowOf(res.session.id)).metadata.boundBy).toMatchObject({
      rung: "subject",
      phase: "update",
    });
  });

  it("runs ONCE: a later subject does not re-run it", async () => {
    const res = await start();
    // First arrival: a note, which no playbook runs on.
    const first = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(NOTE_PROFILE),
    });
    if (first.status !== "updated") throw new Error(first.status);
    expect(first.binding).toBeUndefined();
    expect((await rowOf(res.session.id)).metadata.bindRecheckedAt).toBeTruthy();
    await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: null,
    });
    const again = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(ISSUE_PROFILE),
    });
    if (again.status !== "updated") throw new Error(again.status);
    expect(again.binding).toBeUndefined();
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
  });

  it("a released playbook is never re-bound by the server", async () => {
    // Bound by the caller (not by the start), so this row does not lean on
    // the start wiring the cases above prove.
    const res = await start();
    await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      followPlaybookId: FIX,
    });
    expect((await rowOf(res.session.id)).playbook_id).toBe(FIX);
    await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      followPlaybookId: null,
    });
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
    const back = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(ISSUE_PROFILE),
    });
    if (back.status !== "updated") throw new Error(back.status);
    expect(back.binding).toBeUndefined();
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
  });

  it("a lane started with templateId: null does not inherit later either, when its first subject arrives", async () => {
    // The parent follows nothing when the lane starts, so nothing binds
    // there: this case proves the LATE re-resolve honours the decline.
    const parent = await start();
    const res = await start({
      parentSessionId: parent.session.id,
      templateId: null,
    });
    expect((await rowOf(res.session.id)).playbook_id).toBeNull();
    await updateFocusSession({
      sessionId: parent.session.id,
      userId: USER,
      followPlaybookId: OTHER,
    });
    expect((await rowOf(parent.session.id)).playbook_id).toBe(OTHER);
    // A note: no playbook runs on it, so only the parent rung could bind.
    const up = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(NOTE_PROFILE),
    });
    if (up.status !== "updated") throw new Error(up.status);
    expect(up.binding).toBeUndefined();
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBeNull();
    expect(row.metadata.boundBy).toBeUndefined();
    expect(await runsOf(res.session.id)).toEqual([]);
  });

  it("the caller's own follow in the same patch wins over the facts", async () => {
    const res = await start();
    const up = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(ISSUE_PROFILE),
      followPlaybookId: OTHER,
    });
    if (up.status !== "updated") throw new Error(up.status);
    expect(up.session.playbookId).toBe(OTHER);
    expect(up.binding).toBeUndefined();
    expect((await rowOf(res.session.id)).metadata.boundBy).toBeUndefined();
  });
});

describe("a server bind never puts a param in a person's Needs you (E3)", () => {
  it("a lane of a wave whose parent has no waveName is OFFERED the wave, binds nothing and owes nothing", async () => {
    const parent = await start({ templateId: WAVE });
    const child = await start({ parentSessionId: parent.session.id });
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBeNull();
    expect(row.metadata.boundBy).toBeUndefined();
    expect(await runsOf(child.session.id)).toEqual([]);
    expect(await paramSlotsOf(child.session.id)).toEqual([]);
    expect(child.binding).toContain(WAVE);
    expect(child.binding).toContain("with params waveName");
    // The offer leaves a trace an operator can read (why is this lane unbound).
    expect(row.metadata.bindOffered).toMatchObject({
      rung: "parent",
      playbookIds: [WAVE],
      needs: ["waveName"],
      phase: "start",
    });
  });

  it("an offer at the start, then a later bind: boundBy is stamped after the offer, which stays as what was said then", async () => {
    const parent = await start({ templateId: WAVE });
    const child = await start({ parentSessionId: parent.session.id });
    const offered = (await rowOf(child.session.id)).metadata.bindOffered as {
      at: string;
    };
    expect(offered).toMatchObject({ phase: "start", needs: ["waveName"] });
    const up = await updateFocusSession({
      sessionId: child.session.id,
      userId: USER,
      subjectEntityId: await entityOf(ISSUE_PROFILE),
    });
    if (up.status !== "updated") throw new Error(up.status);
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBe(FIX);
    const boundBy = row.metadata.boundBy as { at: string; phase: string };
    expect(boundBy).toMatchObject({ rung: "subject", phase: "update" });
    expect(row.metadata.bindOffered).toEqual(offered);
    expect(Date.parse(boundBy.at)).toBeGreaterThanOrEqual(
      Date.parse(offered.at)
    );
  });

  it("the parent's stored waveName answers it: the lane binds the wave with the value, no slot, never the parent's optional branch", async () => {
    const parent = await start({
      templateId: WAVE,
      params: { waveName: "loop and typing", branch: "feat/parent" },
    });
    expect((await rowOf(parent.session.id)).metadata.params).toMatchObject({
      branch: "feat/parent",
    });
    const child = await start({ parentSessionId: parent.session.id });
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBe(WAVE);
    expect(row.metadata.boundBy).toMatchObject({ rung: "parent" });
    expect(row.metadata.params).toMatchObject({ waveName: "loop and typing" });
    expect(row.metadata.params).not.toHaveProperty("branch");
    expect(await paramSlotsOf(child.session.id)).toEqual([]);
    expect(row.metadata.bindOffered).toBeUndefined();
  });

  it("a parent's stored value the param refuses (a choice outside its options) is no answer: the lane is OFFERED the playbook, never a bind the follow door refuses", async () => {
    const parent = await start({
      templateId: RELEASE,
      params: { channel: "fast" },
    });
    expect((await rowOf(parent.session.id)).playbook_id).toBe(RELEASE);
    // The stored answer no longer fits (the options changed since).
    await q(
      `update focus_sessions set metadata = jsonb_set(metadata, '{params,channel}', '"nightly"') where id = $1`,
      [parent.session.id]
    );
    const child = await start({ parentSessionId: parent.session.id });
    const row = await rowOf(child.session.id);
    expect(row.playbook_id).toBeNull();
    expect(await paramSlotsOf(child.session.id)).toEqual([]);
    expect(child.binding).toMatch(/^No playbook bound/);
    expect(child.binding).toContain(`${RELEASE} (Release) with params channel`);
    expect(row.metadata.bindOffered).toMatchObject({
      rung: "parent",
      playbookIds: [RELEASE],
      needs: ["channel"],
    });
  });

  it("an AGENT's explicit templateId with the param missing is refused, nothing created (E3, unchanged)", async () => {
    const goal = `Agent start ${randomUUID()}`;
    await expect(
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal,
        bindOnFacts: true,
        forceCreate: true,
        templateId: WAVE,
      })
    ).rejects.toThrow(/needs "waveName"/);
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from focus_sessions where goal = $1`,
      [goal]
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("a PERSON's explicit templateId with the param missing still owes it to the person (unchanged)", async () => {
    const res = await start({ templateId: WAVE });
    expect((await rowOf(res.session.id)).playbook_id).toBe(WAVE);
    const slots = await paramSlotsOf(res.session.id);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      owner: "human",
      paramName: "waveName",
      label: "Answer: What the wave ships, in a few words",
    });
  });

  it("the late re-resolve follows the same rule: an unanswerable param offers, owes nothing", async () => {
    const res = await start();
    const up = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: await entityOf(CHORE_PROFILE),
    });
    if (up.status !== "updated") throw new Error(up.status);
    expect(up.session.playbookId ?? null).toBeNull();
    expect(up.binding).toContain(CHORE);
    expect(up.binding).toContain("with params chore");
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBeNull();
    expect(row.metadata.bindOffered).toMatchObject({
      rung: "subject",
      playbookIds: [CHORE],
      needs: ["chore"],
      phase: "update",
    });
    expect(await paramSlotsOf(res.session.id)).toEqual([]);
  });

  it("the late re-resolve fills an entity param from the subject and binds, owing nothing", async () => {
    const res = await start();
    const bug = await entityOf(BUG_PROFILE);
    const up = await updateFocusSession({
      sessionId: res.session.id,
      userId: USER,
      subjectEntityId: bug,
    });
    if (up.status !== "updated") throw new Error(up.status);
    expect(up.session.playbookId).toBe(BUG);
    const row = await rowOf(res.session.id);
    expect(row.metadata.params).toMatchObject({ bug });
    expect(await paramSlotsOf(res.session.id)).toEqual([]);
  });
});

describe("the capability-grant floor", () => {
  it("a fact never binds a playbook that GRANTS capabilities: it says so and attaches nothing", async () => {
    const res = await start({ subjectEntityId: await entityOf(GRANT_PROFILE) });
    const row = await rowOf(res.session.id);
    expect(row.playbook_id).toBeNull();
    expect(row.metadata.boundBy).toBeUndefined();
    expect(await runsOf(res.session.id)).toEqual([]);
    expect(res.binding).toMatch(/grants 1 capability/);
    expect(res.binding).toContain(GRANTING);
  });

  it("the same playbook still binds when the CALLER names it (a widening they asked for)", async () => {
    const res = await start({
      subjectEntityId: await entityOf(GRANT_PROFILE),
      templateId: GRANTING,
    });
    expect((await rowOf(res.session.id)).playbook_id).toBe(GRANTING);
  });
});
