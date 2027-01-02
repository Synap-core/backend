/**
 * A tap inside a trusted app that lands a SIMPLE IMPORT, on PGlite (founder,
 * 31 Dec 2026). The rule is `ordinary-import.ts`, asked by
 * `ordinaryApprovalVerdict`; the door is `approveOrdinaryInApp`.
 *
 * Real: PGlite with every table, both halves of the rule, the kinds and their
 * fields, the relation types, the person's write floor, the grant, and for the
 * admitted case the whole landing (`applyProposalApproval` ->
 * `materializeCompositeGraph` -> `entities.create` / `relations.create`) and
 * the pod's undo planner on what it recorded.
 *
 * Seams replaced: the app's trust and the review ladder (as in
 * `ordinary-approval.pglite.test.ts`), delivery side effects (as in
 * `import-placement-explicit-only.pglite.test.ts`).
 *
 * Every refusal is the admitted import with ONE thing changed.
 *
 * NOT covered: running the undo; a record with a body (it needs file storage).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** What the pod admin lets people approve inside the app. */
  decides: ["changes", "followups", "imports"],
  db: undefined as unknown,
  app: null as null | Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => h.db,
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: randomUUID() }) }
    ),
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: () => ({
    findFirst: async (table: unknown, o: { where: unknown }) =>
      (await (h.db as any).select().from(table).where(o.where).limit(1))[0] ??
      null,
  }),
}));
vi.mock("../../routers/oauth/app-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPersonTokenApp: async () => h.app,
  podAppTrustNow: async () => ({ documentSha256: "aaa", decides: h.decides }),
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => ({ allowed: true, reason: "owner" }),
  })
);
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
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
import { runWithGrant, type KeyGrant } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { planProposalRevert } from "../../routers/proposals/revert.js";
import {
  ordinaryApprovalVerdict,
  type OrdinaryProposalRow,
} from "./ordinary-approval.js";
import { isOrdinaryImportShape } from "./ordinary-import.js";

let client: PGlite;
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params);

const W = randomUUID(); // the space the connection was granted
const W2 = randomUUID(); // another space of the person's
const PERSON = randomUUID();
const COLLEAGUE = randomUUID();
const APP = `app_${randomUUID()}`;

type InAppDoor =
  typeof import("../../routers/proposals/approve-in-app.js").approveOrdinaryInApp;
/** Loaded in `beforeAll`: its cold import is the whole approval graph. */
let approveOrdinaryInApp: InAppDoor;

/** Column-only unique indexes: the approval's upserts name them. */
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

const ALL = [
  "proposal.approve_ordinary",
  "entity.*.create",
  "entity.*.read",
  "relation.create",
];
const grantOf = (permissions = ALL): KeyGrant => ({
  clientId: APP,
  scopes: [{ permissions, workspaceIds: [W] }],
});

/** The same connection, that may also read records kept in no space. */
const readsPodWide = (): KeyGrant => ({
  clientId: APP,
  scopes: [...grantOf().scopes, { permissions: ["entity.*.read"] }],
});

async function kind(
  slug: string,
  over: {
    entityScope?: string;
    profileKind?: string;
    fields?: Record<string, string>;
  } = {}
) {
  const id = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,$2,$3,$4,'system',$5,null,true,'{}'::jsonb)`,
    [
      id,
      slug,
      slug,
      over.profileKind ?? "kind",
      over.entityScope ?? "workspace",
    ]
  );
  for (const [field, valueType] of Object.entries(over.fields ?? {})) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, workspace_id, value_type, constraints, ui_hints)
       values ($1,$2,null,$3,'{}'::jsonb,'{}'::jsonb)`,
      [def, field, valueType]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle)
       values ($1,$2,false,0,false)`,
      [id, def]
    );
  }
}

async function record(
  workspaceId: string | null,
  o: { owner?: string; deleted?: boolean } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, created_at, updated_at, deleted_at)
     values ($1,$2,$3,'chantier',$4,'{}'::jsonb,now(),now(),$5)`,
    [
      id,
      o.owner ?? PERSON,
      workspaceId,
      `Existing ${id}`,
      o.deleted ? new Date().toISOString() : null,
    ]
  );
  return id;
}

type Op = Record<string, unknown>;
const create = (ref: string, over: Op = {}): Op => ({
  op: "create_entity",
  ref,
  profileSlug: "chantier",
  title: `New ${ref} ${randomUUID()}`,
  properties: { address: "12 rue du Port" },
  ...over,
});
const link = (sourceRef: string, targetRef: string, type = "about"): Op => ({
  op: "create_relation",
  sourceRef,
  targetRef,
  type,
});
const PLAIN = (): Op[] => [create("a"), create("b"), link("a", "b")];

/** Where the records go, as the graph door writes it. */
const homesIn = (byWorkspace: Record<string, number>, byProject = {}) => ({
  podWide: 0,
  byProject,
  byWorkspace,
  multiHome: false,
});

const rowOf = (
  operations: Op[],
  envelope: Record<string, unknown> = {},
  over: Partial<OrdinaryProposalRow> = {}
): OrdinaryProposalRow => ({
  id: randomUUID(),
  status: "pending",
  workspaceId: W,
  targetType: "entity",
  targetId: randomUUID(),
  proposalType: "import.graph",
  data: {
    operations,
    source: "agent",
    graphSource: "capture",
    bindings: [],
    homes: homesIn({ [W]: 2 }),
    idempotencyKey: randomUUID(),
    summary: "Import 2 records",
    correlationId: randomUUID(),
    ...envelope,
  },
  sessionId: null,
  projectId: null,
  ...over,
});

const verdict = (row: OrdinaryProposalRow, grant: KeyGrant = grantOf()) =>
  runWithGrant(grant, () =>
    ordinaryApprovalVerdict({
      proposal: row,
      userId: PERSON,
      ctx: { agentUserId: null },
      roster: false,
    })
  );

const admitted = (row: OrdinaryProposalRow, grant?: KeyGrant) =>
  expect(verdict(row, grant)).resolves.toMatchObject({
    ok: true,
    kind: "imports",
  });
const refused = (row: OrdinaryProposalRow, why: string, grant?: KeyGrant) =>
  expect(verdict(row, grant)).resolves.toEqual({ ok: false, why });

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) {
    for (const ddl of uniqueIndexesFor(t)) await client.exec(ddl);
  }
  h.db = drizzle(client, { schema });
  for (const id of [PERSON, COLLEAGUE]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  }
  for (const id of [W, W2]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1,$2,$3,'{}'::jsonb,now(),now())`,
      [id, `Space ${id}`, PERSON]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(),$1,$2,'owner')`,
      [id, PERSON]
    );
  }
  await q(
    `insert into apps (id, owner_user_id, public_id, name, metadata) values ($1,$2,$3,'Menteo','{}'::jsonb)`,
    [randomUUID(), PERSON, APP]
  );
  await kind("chantier", {
    fields: { address: "string", site: "entity_id", code: "secret" },
  });
  await kind("contact_card", {
    fields: { email: "string", address: "string" },
  });
  await kind("everywhere", {
    entityScope: "pod",
    fields: { address: "string" },
  });
  await kind("hat", { profileKind: "role", fields: { address: "string" } });
  for (const slug of ["about", "visible_to", "blocks"]) {
    await q(
      `insert into relation_defs (id, slug, display_name, user_id, ui_hints, is_directional)
       values ($1,$2,$3,$4,'{}'::jsonb,true)`,
      [randomUUID(), slug, slug, PERSON]
    );
  }
  ({ approveOrdinaryInApp } =
    await import("../../routers/proposals/approve-in-app.js"));
}, 120_000);

beforeEach(() => {
  h.decides = ["changes", "followups", "imports"];
  h.app = {
    publicId: APP,
    name: "Menteo",
    mode: "oauth",
    oauthClientId: "https://menteo.example/client.json",
    ownerUserId: PERSON,
  };
});

describe("one simple import: it lands with a tap, and the pod can undo it", () => {
  it("new records of the space, and the link between them", async () => {
    const row = rowOf(PLAIN());
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, subject_user_id, created_at, updated_at)
       values ($1,'pending','import.graph','entity',$2,$3::jsonb,'[]'::jsonb,'[]'::jsonb,$4,$5,now(),now())`,
      [row.id, row.targetId, JSON.stringify(row.data), W, PERSON]
    );
    const result = await runWithGrant(grantOf(), () =>
      approveOrdinaryInApp({
        ctx: {
          db: h.db,
          authenticated: true,
          userId: PERSON,
          agentUserId: null,
        } as never,
        userId: PERSON,
        proposalId: row.id,
        expectedRevision: 0,
        roster: false,
      })
    );
    expect(result).toMatchObject({ success: true, created: 2 });
    expect(result).not.toHaveProperty("relationsFailed");
    const { rows } = await q<{ status: string; data: Op }>(
      `select status, data from proposals where id=$1`,
      [row.id]
    );
    expect(rows[0]!.status).toBe("approved");
    const landed = await q<{ id: string; workspace_id: string }>(
      `select id, workspace_id from entities where title like 'New %'`
    );
    expect(landed.rows.map((r) => r.workspace_id)).toEqual([W, W]);
    // What it recorded is exactly what the undo removes.
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: row.targetId!,
      proposalType: "import.graph",
      data: rows[0]!.data,
    });
    expect(plan.kind).toBe("delete-creations");
    if (plan.kind !== "delete-creations") return;
    expect([...plan.entityIds].sort()).toEqual(
      landed.rows.map((r) => r.id).sort()
    );
    expect(plan.relationIds).toHaveLength(1);
    expect(plan.propertyDiffs).toEqual([]);
  });

  it("a link to a record that was already there, the person's to write", async () => {
    await admitted(rowOf([create("a"), link("a", await record(W))]));
    await admitted(
      rowOf([create("a"), link("a", await record(null))]),
      readsPodWide()
    );
    await admitted(
      rowOf([create("a", { properties: { site: await record(W) } })])
    );
  });

  it("not where imports are turned off for the app", async () => {
    h.decides = ["changes", "followups"];
    await refused(rowOf(PLAIN()), "turned_off_here");
    h.decides = ["imports"];
    await admitted(rowOf(PLAIN()));
  });

  it("up to the size of one tap", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => create(`r${i}`));
    await admitted(rowOf(many(25)));
    await refused(rowOf(many(26)), "not_ordinary");
  });

  it("under a session with no project, or when it says it files into none", async () => {
    const loose = randomUUID();
    const filed = randomUUID();
    const project = randomUUID();
    await q(`insert into projects (id, user_id, name) values ($1,$2,'P')`, [
      project,
      PERSON,
    ]);
    for (const [id, projectId] of [
      [loose, null],
      [filed, project],
    ]) {
      await q(
        `insert into focus_sessions (id, user_id, title, goal, project_id) values ($1,$2,'s','g',$3)`,
        [id, PERSON, projectId]
      );
    }
    await admitted(rowOf(PLAIN(), {}, { sessionId: loose }));
    await admitted(
      rowOf(PLAIN(), { projectPlacement: "explicit" }, { sessionId: filed })
    );
    await refused(
      rowOf(PLAIN(), {}, { sessionId: filed }),
      "import_needs_the_sheet"
    );
    await refused(
      rowOf(PLAIN(), {}, { projectId: project }),
      "import_needs_the_sheet"
    );
  });
});

describe("the request: anything but new records and links from them", () => {
  const ID = randomUUID();
  const withContact = () => [
    create("a", {
      profileSlug: "contact_card",
      properties: { email: "ada@example.com" },
    }),
  ];
  it.each<[string, () => Op[]]>([
    ["nothing", () => []],
    ["links only", () => [link(ID, ID)]],
    ["an update", () => [create("a"), { op: "update_entity", entityId: ID }]],
    ["a new kind", () => [create("a"), { op: "define_kind", slug: "x" }]],
    ["a rule", () => [create("a"), { op: "create_rule", name: "x" }]],
    ["a session", () => [create("a"), { op: "create_session", goal: "x" }]],
    ["a record kept as is", () => [create("a", { existingEntityId: ID })]],
    ["another space", () => [create("a", { targetWorkspaceId: W2 })]],
    ["another home", () => [create("a", { homeWorkspaceId: W2 })]],
    ["a project", () => [create("a", { projectId: ID })]],
    ["a role", () => [create("a", { facets: [{ profileSlug: "hat" }] })]],
    ["a source to follow", () => [create("a", { externalLinks: [{}] })]],
    ["a strong identity", withContact],
    ["two records of one name", () => [create("a"), create("a")]],
    ["a name that is a record's id", () => [create(ID)]],
    ["a name that is a place in the list", () => [create("$op1"), create("b")]],
    ["a link from a record already there", () => [create("a"), link(ID, "a")]],
    ["a link to nothing", () => [create("a"), link("a", "zz")]],
    [
      "a link that shows it to others",
      () => [create("a"), link("a", ID, "visible_to")],
    ],
    [
      "a link that files it",
      () => [create("a"), link("a", ID, "belongs_to_project")],
    ],
    [
      "a link that makes work wait",
      () => [create("a"), create("b"), link("a", "b", "blocks")],
    ],
    [
      "a link that carries more",
      () => [
        create("a"),
        create("b"),
        { ...link("a", "b"), metadata: { x: 1 } },
      ],
    ],
  ])("%s", async (_what, ops) => {
    await refused(rowOf(ops()), "not_ordinary");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a file", { sourceFile: { documentId: ID } }],
    ["the documents of a file", { sourceDocumentIds: [ID] }],
    ["a channel bound to it", { bindings: [{ externalChannelId: "1" }] }],
    ["a sync to keep", { connectionSync: { keepSyncing: true } }],
    ["a project", { projectId: ID }],
    ["choices already made", { dispositions: { a: { status: "accept" } } }],
    ["part of it applied", { materialized: {} }],
    ["a twin found", { duplicateCheck: { status: "possible" } }],
    ["the deliverable it is, by its label", { expectedLabel: "The list" }],
    ["the deliverable it is, by its key", { expectedKey: "the-list" }],
    ["a home in another space", { homes: homesIn({ [randomUUID()]: 2 }) }],
    ["a home in a project", { homes: homesIn({ [W]: 2 }, { p: 2 }) }],
    ["a home it does not say", { homes: {} }],
    ["a key nobody knows", { frobnicate: true }],
  ])("around it: %s", async (_what, envelope) => {
    await refused(rowOf(PLAIN(), envelope), "not_ordinary");
  });

  it("a link that files, whatever it points at: the pod reads it as sharing", async () => {
    const project = randomUUID();
    await q(`insert into projects (id, user_id, name) values ($1,$2,'P')`, [
      project,
      PERSON,
    ]);
    const engagement = await record(W);
    const to = (target: string, type?: string) =>
      rowOf([create("a"), create("b"), link("a", target, type)]);
    // The same record, by a link that does not share, is a link like another.
    await admitted(to(engagement));
    for (const target of [engagement, "b", project, randomUUID()]) {
      await refused(to(target, "belongs_to_project"), "not_ordinary");
    }
  });

  it("only this door, and never for another space or pod-wide", async () => {
    const row = rowOf(PLAIN());
    expect(isOrdinaryImportShape(row)).toBe(true);
    for (const proposalType of ["capture.graph", "create"]) {
      expect(isOrdinaryImportShape({ ...row, proposalType })).toBe(false);
    }
    const there = { homes: homesIn({ [W2]: 2 }) };
    await refused(
      rowOf(PLAIN(), there, { workspaceId: W2 }),
      "not_granted_here"
    );
    await refused(
      rowOf(PLAIN(), { homes: homesIn({}) }, { workspaceId: null }),
      "not_granted_here"
    );
  });
});

describe("the pod as it is now", () => {
  const NO = "import_needs_the_sheet";

  it.each<[string, Op]>([
    ["a field the kind does not have", { properties: { colour: "red" } }],
    ["a field spelled another way", { properties: { Address: "x" } }],
    ["a secret", { properties: { code: "1234" } }],
    ["a kind nobody defined", { profileSlug: "nothing_yet" }],
    ["a role", { profileSlug: "hat" }],
    ["a kind kept outside the space", { profileSlug: "everywhere" }],
  ])("%s", async (_what, over) => {
    await refused(rowOf([create("a", over)]), NO);
  });

  it("a relation the space does not know", async () => {
    await refused(
      rowOf([create("a"), create("b"), link("a", "b", "nothing_yet")]),
      NO
    );
  });

  it("a record of another space, a colleague's own, a deleted one, or none", async () => {
    for (const id of [
      await record(W2),
      await record(null, { owner: COLLEAGUE }),
      await record(W, { deleted: true }),
      randomUUID(),
    ]) {
      await refused(rowOf([create("a"), link("a", id)]), NO, readsPodWide());
      await refused(
        rowOf([create("a", { properties: { site: id } })]),
        NO,
        readsPodWide()
      );
    }
  });

  it("a link of any type to a project, which is no record of the space", async () => {
    const project = randomUUID();
    await q(`insert into projects (id, user_id, name) values ($1,$2,'P')`, [
      project,
      PERSON,
    ]);
    await refused(rowOf([create("a"), link("a", project)]), NO, readsPodWide());
  });

  it("a record of the same name that came after it was filed: nothing is written", async () => {
    const ops = [create("a"), create("b")];
    const row = rowOf(ops);
    await admitted(row);
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, subject_user_id, created_at, updated_at)
       values ($1,'pending','import.graph','entity',$2,$3::jsonb,'[]'::jsonb,'[]'::jsonb,$4,$5,now(),now())`,
      [row.id, row.targetId, JSON.stringify(row.data), W, PERSON]
    );
    const twin = await record(W);
    await q(`update entities set title=$1 where id=$2`, [
      String(ops[1]!.title).toUpperCase(),
      twin,
    ]);
    await expect(
      runWithGrant(grantOf(), () =>
        approveOrdinaryInApp({
          ctx: {
            db: h.db,
            authenticated: true,
            userId: PERSON,
            agentUserId: null,
          } as never,
          userId: PERSON,
          proposalId: row.id,
          expectedRevision: 0,
          roster: false,
        })
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: expect.objectContaining({ reasonCode: "OPEN_THE_SHEET", why: NO }),
    });
    const { rows } = await q(`select id from entities where title=$1`, [
      ops[0]!.title,
    ]);
    expect(rows).toEqual([]);
  });

  it("a link the app could not see both ends of", async () => {
    await refused(
      rowOf(PLAIN()),
      NO,
      grantOf(ALL.filter((p) => p !== "entity.*.read"))
    );
    // Its own connection reads this space only.
    await refused(rowOf([create("a"), link("a", await record(null))]), NO);
  });

  it("a person who only reads the space", async () => {
    const seat = (role: string) =>
      q(`update workspace_members set role=$1 where workspace_id=$2`, [
        role,
        W,
      ]);
    await seat("viewer");
    try {
      await refused(rowOf(PLAIN()), NO);
    } finally {
      await seat("owner");
    }
  });

  it("a record or a link the app itself may not add", async () => {
    await refused(
      rowOf(PLAIN()),
      NO,
      grantOf(ALL.filter((p) => p !== "entity.*.create"))
    );
    await refused(
      rowOf(PLAIN()),
      NO,
      grantOf(ALL.filter((p) => p !== "relation.create"))
    );
    await admitted(
      rowOf([create("a")]),
      grantOf(["proposal.approve_ordinary", "entity.*.create"])
    );
  });
});
