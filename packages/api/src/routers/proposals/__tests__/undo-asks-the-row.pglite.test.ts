/**
 * A request says what is asked for; what its approval did is the pod's to
 * write. And an undo takes back a thing only when the thing's own row names
 * the request, or the person undoing may change it.
 *
 * Real: `proposals.revise`, `approve` and `revert`, the materializer, the undo
 * engine and every table, on PGlite. Stood in for: the review ladder (who may
 * decide has its own suites), the answer that an agent's capture waits, and the
 * delivery of events.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => holder.db,
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: randomUUID() }) }
    ),
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock(
  "../../../services/capture-agent/capture-graph-governance.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    captureGraphMemberVerdict: async () => ({
      proposes: true,
      reasonCode: null,
    }),
  })
);
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const USER = randomUUID();
const AGENT = randomUUID();
const PERSON_PROFILE = randomUUID();
const OTHER = randomUUID();
const THEIRS = randomUUID();
let client: PGlite;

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

/**
 * The table's plain (non-partial, column-only) unique indexes. The approval's
 * upserts name them as ON CONFLICT targets (`entity_external_links`'
 * provider + external id + connection), and Postgres refuses an ON CONFLICT
 * with no matching unique index.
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
      return `create unique index "${c.name}" on "${cfg.name}" (${cols.join(", ")});`;
    });
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params);

/** A capture of USER's agent that waits, in no space. */
async function waitingCapture(
  title: string,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, revision_history, created_by, agent_user_id, subject_user_id)
     values ($1,'pending','capture.graph','entity',$2,$3::jsonb,'[]'::jsonb,$4,$4,$5)`,
    [
      id,
      randomUUID(),
      JSON.stringify({
        operations: [
          {
            op: "create_entity",
            ref: "p1",
            profileSlug: "person",
            properties: {},
            title,
          },
        ],
        source: "intelligence",
        ...extra,
      }),
      AGENT,
      USER,
    ]
  );
  return id;
}

const BODY = "The words everybody's agents read.";
const RULE = "Ask before you write to a client.";
const KINDS = [
  "skill",
  "rule",
  "automation",
  "view",
  "playbook",
  "project",
  "link",
  "relation",
  "record",
] as const;
type Things = Record<(typeof KINDS)[number], string>;

/** One of each, `owner`'s, in `space`. None names a request as its source. */
async function thingsOf(owner: string, space: string | null): Promise<Things> {
  const t = Object.fromEntries(KINDS.map((k) => [k, randomUUID()])) as Things;
  await q(
    `insert into skills (id, user_id, workspace_id, name, kind, scope, category, body, status, approved)
     values ($1,$3,null,'Tone','instruction','pod','general',$5,'active',true),
            ($2,$3,$4,'Ask first','instruction',$7,'rule',$6,'active',true)`,
    [t.skill, t.rule, owner, space, BODY, RULE, space ? "workspace" : "user"]
  );
  await q(
    `insert into automations (id, created_by, workspace_id, name, status) values ($1,$2,$3,'Weekly','draft')`,
    [t.automation, owner, space]
  );
  await q(
    `insert into views (id, user_id, workspace_id, name, type) values ($1,$2,$3,'Clients','list')`,
    [t.view, owner, space]
  );
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, goal_template, status) values ($1,$2,$3,'Welcome','Welcome them','draft')`,
    [t.playbook, owner, space]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'Launch','active')`,
    [t.project, owner, space]
  );
  await q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, created_by, state)
     values ($1,$2,'playbook',$3,'skill',$4,'uses',$5,'active')`,
    [t.link, space, randomUUID(), randomUUID(), owner]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, state) values ($1,$2,$3,$4,$5,'knows','active')`,
    [t.relation, owner, space, randomUUID(), randomUUID()]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1,$2,$3,'person',$4,'Kept','{}'::jsonb)`,
    [t.record, owner, space, PERSON_PROFILE]
  );
  return t;
}

/** What a record of an approval says of them. */
const recordOf = (t: Things) => ({
  entityIds: [t.record],
  skillIds: [t.skill],
  ruleIds: [t.rule],
  automationIds: [t.automation],
  viewIds: [t.view],
  playbookIds: [t.playbook],
  projectIds: [t.project],
  linkIds: [t.link],
  relationIds: [t.relation],
});
const rewrites = (t: Things) => [
  {
    kind: "skill",
    id: t.skill,
    before: { body: "Other words." },
    after: { body: BODY },
  },
  {
    kind: "rule",
    id: t.rule,
    before: { body: "Other words." },
    after: { body: RULE },
  },
];

/** Each thing as it stands: in use, or taken back (null: gone). */
async function standing(t: Things) {
  const one = async (sql: string, id: string) =>
    (await q<{ v: string | null }>(sql, [id])).rows[0]?.v ?? null;
  const status = (table: string, id: string) =>
    one(`select status as v from ${table} where id = $1`, id);
  return {
    skill: await status("skills", t.skill),
    skillWords: await one(
      `select body as v from skills where id = $1`,
      t.skill
    ),
    rule: await status("skills", t.rule),
    ruleWords: await one(`select body as v from skills where id = $1`, t.rule),
    automation: await status("automations", t.automation),
    view: await one(`select name as v from views where id = $1`, t.view),
    playbook: await status("playbooks", t.playbook),
    project: await status("projects", t.project),
    link: await one(`select link_type as v from links where id = $1`, t.link),
    relation: await one(
      `select type as v from relations where id = $1`,
      t.relation
    ),
    record: await one(
      `select title as v from entities where id = $1 and deleted_at is null`,
      t.record
    ),
  };
}
const IN_USE = {
  skill: "active",
  skillWords: BODY,
  rule: "active",
  ruleWords: RULE,
  automation: "draft",
  view: "Clients",
  playbook: "draft",
  project: "active",
  link: "uses",
  relation: "knows",
  record: "Kept",
};

const live = async (title: string) =>
  (
    await q(`select id from entities where title = $1 and deleted_at is null`, [
      title,
    ])
  ).rows.length;
const dataOf = async (id: string) =>
  (
    await q<{ data: Record<string, unknown> }>(
      `select data from proposals where id = $1`,
      [id]
    )
  ).rows[0]!.data;

/** Loaded in `beforeAll`: its cold import is the whole approval graph. */
let proposalsRouter: (typeof import("../../proposals.js"))["proposalsRouter"];
const door = () =>
  proposalsRouter.createCaller({
    db: holder.db,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  } as never);
const revise = (proposalId: string, data: Record<string, unknown>) =>
  door().revise({ proposalId, data });
const approve = (proposalId: string, extra: Record<string, unknown> = {}) =>
  door().approve({ proposalId, ...extra } as never);
const undo = (proposalId: string, extra: Record<string, unknown> = {}) =>
  door().revert({ proposalId, ...extra } as never) as Promise<{
    success: boolean;
    skipped?: Array<{ id: string; reason: string }>;
  }>;

beforeAll(async () => {
  client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await client.exec(ddlFor(t));
  for (const t of byName.values()) {
    for (const ddl of uniqueIndexesFor(t)) await client.exec(ddl);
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
    `insert into users (id, email, user_type) values ($1,'other@x.test','human')`,
    [OTHER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Theirs',$2,'{}'::jsonb)`,
    [THEIRS, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
    [THEIRS, OTHER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,'person','Person','kind','system','pod',null,true,'{}'::jsonb)`,
    [PERSON_PROFILE]
  );
  holder.db = drizzle(client, { schema });
  // Import the router here, under the setup's budget: inside the first test
  // its cold module graph alone ran past the 30 s test timeout on a loaded box.
  ({ proposalsRouter } = await import("../../proposals.js"));
}, 120_000);

describe("a revision changes what is asked for, never what the pod writes about it", () => {
  it.each([
    ["materialized", { skillIds: [randomUUID()], rowPatches: [] }],
    ["dispositions", { p1: { status: "edit", edits: { title: "Other" } } }],
    ["outcomes", { p1: { status: "applied" } }],
    ["previousData", { title: "Other" }],
    ["previousWinnerSnapshot", { title: "Other" }],
    ["appliedMove", { from: "a", to: "b" }],
    ["failure", { errorClass: "other" }],
    ["landed", { count: 1 }],
    ["filedBecause", "other"],
    ["aKeyOfTomorrow", true],
  ])("%s: refused, and the request is as it was", async (key, value) => {
    const id = await waitingCapture(`Kept ${key}`);
    const before = await dataOf(id);
    await expect(revise(id, { [key]: value })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(key),
    });
    expect(await dataOf(id)).toEqual(before);
  });

  it("its steps and its words are its author's to change", async () => {
    const id = await waitingCapture("First words");
    const [step] = (await dataOf(id)).operations as [Record<string, unknown>];
    await revise(id, {
      operations: [{ ...step, title: "Better words" }],
      _summary: "One person",
    });
    await approve(id);
    expect(await live("Better words")).toBe(1);
    expect(await live("First words")).toBe(0);
  });
});

describe("an edit of a step is the approver's own", () => {
  const edit = (title: string) => ({
    p1: { status: "edit", edits: { title } },
  });

  it("one stored on the request is not applied: the text shown is the text written", async () => {
    const id = await waitingCapture("Shown", { dispositions: edit("Unshown") });
    await approve(id);
    expect(await live("Shown")).toBe(1);
    expect(await live("Unshown")).toBe(0);
  });

  it("one sent with the approval is", async () => {
    const id = await waitingCapture("Proposed");
    await approve(id, { dispositions: edit("Corrected") });
    expect(await live("Corrected")).toBe(1);
    expect(await live("Proposed")).toBe(0);
  });
});

describe("a step that landed before is linked by its record's own word", () => {
  const landed = (id: string) => ({
    materialized: {
      opCount: 1,
      byOp: { p1: { op: "create_entity", entityId: id } },
    },
  });
  const stepOf = async (id: string) =>
    (
      (await dataOf(id)).materialized as {
        byOp: Record<string, { entityId?: string; linked?: boolean }>;
      }
    ).byOp.p1!;

  it("somebody else's record is not linked: the step makes the one it shows", async () => {
    for (const [title, space] of [
      ["Shown in no space", null],
      ["Shown in theirs", THEIRS],
    ] as const) {
      const theirs = await thingsOf(OTHER, space);
      const id = await waitingCapture(title, landed(theirs.record));
      await approve(id);
      expect(await live(title), title).toBe(1);
      expect((await stepOf(id)).entityId).not.toBe(theirs.record);
      expect((await standing(theirs)).record).toBe("Kept");
    }
  });

  it("one the approver may write, or one this request made, is linked: nothing is made twice", async () => {
    const mine = await thingsOf(USER, null);
    const first = await waitingCapture("Mine again", landed(mine.record));
    await approve(first);
    expect(await live("Mine again")).toBe(0);
    expect((await stepOf(first)).entityId).toBe(mine.record);

    const made = await thingsOf(OTHER, null);
    const second = await waitingCapture("Made again", landed(made.record));
    await q(`update entities set source_proposal_id = $1 where id = $2`, [
      second,
      made.record,
    ]);
    await approve(second);
    expect(await live("Made again")).toBe(0);
    expect((await stepOf(second)).entityId).toBe(made.record);
  });
});

describe("an undo asks each thing whose it is", () => {
  it.each([
    ["no space", null],
    ["their space", THEIRS],
  ])(
    "somebody else's stay as they are, kept in %s; what the request made goes",
    async (where, space) => {
      const title = `Made beside ${where}`;
      const theirs = await thingsOf(OTHER, space);
      // On the row as it waits.
      const id = await waitingCapture(title, {
        materialized: { ...recordOf(theirs), rowPatches: rewrites(theirs) },
      });
      await approve(id);
      expect(await live(title)).toBe(1);

      const done = await undo(id);
      expect(await standing(theirs)).toEqual(IN_USE);
      expect(await live(title)).toBe(0);
      // Something was undone: what was left is named, not a failure.
      expect(done.success).toBe(true);
      expect(
        new Set((done.skipped ?? []).map((s) => s.reason)),
        JSON.stringify(done.skipped)
      ).toEqual(new Set(["not_owned"]));
      expect(new Set((done.skipped ?? []).map((s) => s.id))).toEqual(
        new Set(Object.values(theirs))
      );
    }
  );

  it("the same for one step on its own", async () => {
    const theirs = await thingsOf(OTHER, null);
    const id = await waitingCapture("One step", {
      materialized: {
        skillIds: [theirs.skill],
        byOp: { s1: { op: "create_skill", skillId: theirs.skill } },
      },
    });
    await approve(id);
    await undo(id, { opKey: "s1" });
    expect(await standing(theirs)).toEqual(IN_USE);
  });

  it("one's own are taken back, though no row names the request", async () => {
    const mine = await thingsOf(USER, null);
    const id = await waitingCapture("Mine", { materialized: recordOf(mine) });
    await approve(id);
    const done = await undo(id);
    expect(done.success, JSON.stringify(done)).toBe(true);
    expect(await standing(mine)).toEqual({
      ...IN_USE,
      skill: "inactive",
      rule: "inactive",
      automation: "archived",
      view: null,
      playbook: "archived",
      project: "archived",
      link: null,
      relation: null,
      record: null,
    });
  });

  it("so are the ones one's own agent made", async () => {
    const mine = await thingsOf(AGENT, null);
    const id = await waitingCapture("My agent's", {
      materialized: { skillIds: [mine.skill], projectIds: [mine.project] },
    });
    await approve(id);
    await undo(id);
    expect(await standing(mine)).toEqual({
      ...IN_USE,
      skill: "inactive",
      project: "archived",
    });
  });

  it("words the request changed on one's own rule and skill go back", async () => {
    const mine = await thingsOf(USER, null);
    const id = await waitingCapture("Rewritten", {
      materialized: { rowPatches: rewrites(mine) },
    });
    await approve(id);
    await undo(id);
    expect(await standing(mine)).toEqual({
      ...IN_USE,
      skillWords: "Other words.",
      ruleWords: "Other words.",
    });
  });

  it("a record that names the request goes, whoever it was made for", async () => {
    const theirs = await thingsOf(OTHER, null);
    const id = await waitingCapture("Named", {
      materialized: { entityIds: [theirs.record] },
    });
    await q(`update entities set source_proposal_id = $1 where id = $2`, [
      id,
      theirs.record,
    ]);
    await approve(id);
    await undo(id);
    expect((await standing(theirs)).record).toBeNull();
  });
});

describe("a body is put back by somebody who may attach it", () => {
  async function documentOf(owner: string, space: string | null) {
    const id = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Notes','markdown')`,
      [id, owner, space]
    );
    return id;
  }
  /** A request whose record says it replaced `before` by `now`. */
  async function undoneBody(before: string) {
    const mine = await thingsOf(USER, null);
    const now = await documentOf(USER, null);
    await q(`update entities set document_id = $1 where id = $2`, [
      now,
      mine.record,
    ]);
    const id = await waitingCapture(`Body ${before}`, {
      materialized: {
        propertyDiffs: [
          {
            entityId: mine.record,
            before: {},
            after: {},
            absentBefore: [],
            bodyDocumentId: now,
            bodyDocumentIdBefore: before,
          },
        ],
      },
    });
    await approve(id);
    const done = await undo(id);
    const [row] = (
      await q<{ body: string }>(
        `select document_id as body from entities where id = $1`,
        [mine.record]
      )
    ).rows;
    return { done, now, body: row!.body };
  }

  it.each([
    ["no space", null],
    ["their space", THEIRS],
  ])(
    "not somebody else's document, kept in %s: the body stays",
    async (_where, space) => {
      const { done, now, body } = await undoneBody(
        await documentOf(OTHER, space)
      );
      expect(body).toBe(now);
      expect((done.skipped ?? []).map((s) => s.reason)).toEqual(["not_owned"]);
    }
  );

  it("one's own goes back", async () => {
    const before = await documentOf(USER, null);
    expect((await undoneBody(before)).body).toBe(before);
  });
});

describe("the steps of a plan that the capture door filed", () => {
  /** Filed by `capture.execute`, for USER's agent: it waits for USER. */
  async function filedByCapture(title: string): Promise<string> {
    const { captureRouter } = await import("../../capture.js");
    await captureRouter
      .createCaller({
        db: holder.db,
        authenticated: true,
        userId: USER,
        agentUserId: AGENT,
        workspaceId: null,
        sessionId: null,
      } as never)
      .execute({
        entities: [
          { tempId: "one", profileSlug: "person", title, properties: {} },
        ],
        relations: [],
      } as never);
    const { rows } = await q<{ id: string }>(
      `select id from proposals where status = 'pending' and data->'operations'->0->>'title' = $1`,
      [title]
    );
    expect(rows).toHaveLength(1);
    return rows[0]!.id;
  }
  type Steps = Array<Record<string, unknown>>;

  it.each([
    [
      "on top, from the app",
      (id: string, operations: Steps) => revise(id, { operations }),
    ],
    [
      "with the whole change, from the app",
      async (id: string, operations: Steps) => {
        const { data } = (await dataOf(id)) as {
          data: Record<string, unknown>;
        };
        return revise(id, { data: { ...data, operations } });
      },
    ],
    [
      "as the change's own field, as a repair and an agent do",
      async (id: string, operations: Steps) => {
        const { mergeProposalRevision } =
          await import("../../../services/proposals/proposals-service.js");
        return mergeProposalRevision({
          proposalId: id,
          actorId: USER,
          patch: { kind: "inner", fields: { operations } },
        });
      },
    ],
  ])("revised %s: what is approved is what they say", async (how, change) => {
    const id = await filedByCapture(`First ${how}`);
    const filed = (await dataOf(id)) as {
      operations: Steps;
      data: { operations: Steps };
    };
    // The plan is there twice: the approval reads the one on top.
    expect(filed.data.operations).toEqual(filed.operations);

    await change(id, [{ ...filed.operations[0]!, title: `Better ${how}` }]);
    const revised = (await dataOf(id)) as typeof filed;
    expect(revised.operations[0]!.title).toBe(`Better ${how}`);
    expect(revised.data.operations).toEqual(revised.operations);

    await approve(id);
    expect(await live(`Better ${how}`)).toBe(1);
    expect(await live(`First ${how}`)).toBe(0);
  });

  it("are not taken away, and nothing of the pod's record comes with them", async () => {
    const id = await filedByCapture("Kept steps");
    const before = await dataOf(id);
    for (const change of [
      { operations: [] },
      { operations: before.operations, materialized: { skillIds: [] } },
    ])
      await expect(revise(id, change)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(await dataOf(id)).toEqual(before);
  });
});

describe("a field of a record in a space goes back by whoever edits there", () => {
  it("not by somebody with no seat in it", async () => {
    const theirs = await thingsOf(OTHER, THEIRS);
    const id = await waitingCapture("Fields", {
      materialized: {
        propertyDiffs: [
          {
            entityId: theirs.record,
            before: {},
            after: {},
            absentBefore: [],
            fields: { before: { title: "Other" }, after: { title: "Kept" } },
          },
        ],
      },
    });
    await approve(id);
    await expect(undo(id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await standing(theirs)).record).toBe("Kept");
  });
});
