/**
 * A capture APPLIES WHAT IT CAN, and offers a fix for what it cannot
 * (founder, 3 Dec 2026).
 *
 * Live 2026-10-22 (proposal e8fc00d6) a graph stopped at its first member
 * whose kind was missing in the space: what came after was "not tried". Live
 * 3 Dec 2026 a capture of five read "1 of 5 items filed · 1 could not be
 * filed · 3 not tried", then "Couldn't approve this request. Nothing
 * changed." The founder: apply every member that can be applied, and for
 * the one that cannot, a button that fixes it.
 *
 * Driven through the REAL `materializeAgentGraphUnderReceipt` (the auto-apply
 * door's own materializer), the REAL `materializeCompositeGraph`, the REAL
 * `entities.create` (profile resolution, the kind-missing lookup), the REAL
 * `runMaterializationUnderReceipt` writer, the REAL `proposals.repairOptions`
 * / `proposals.repair` procedures (the member fix through the kind's own
 * door) and the REAL `applyProposalApproval`, on PGlite with every table.
 * Stubbed, as in the other `entities.create` PGlite suites: governance
 * (allow), audit, the read-only guard, side effects and the presence gate.
 *
 * The graph: p1, p2 (a kind of THIS space), t (a kind only Ecosystem has),
 * p3, the relation p1→p2, and the relation p1→t. Rows that each rule out a
 * wrong outcome:
 *  - p1, p2, p3 and p1→p2 LAND (rules out stopping at t: p3 and p1→p2 were
 *    "not tried" before);
 *  - t is the failed member, class `kind_missing`, naming Ecosystem (rules
 *    out `target_missing`, and a lookup naming no other space); Hidden, a
 *    space holding `trend` the user cannot read, is never named;
 *  - p1→t WAITS (rules out dropping it, and reporting it as failed);
 *  - the request offers "make Trend usable in Foundation" and "file it in
 *    Ecosystem";
 *  - pressing the first grants Foundation through the kind's door, and
 *    approving the request then files t and p1→t, links p1, p2, p3 without
 *    creating them twice, and the request ends approved.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/permission-check.js")>()),
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
  // Durable events: a door owes its fact in its write; not under test here.
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "x",
    duplicate: false,
  }),
  dispatchOwed: async () => 1,
}));
vi.mock("../presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../presence/gate.js")>()),
  assertPresenceForApproval: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import {
  materializeAgentGraphUnderReceipt,
  readCapturePartial,
} from "./submit-capture-graph.js";
import { captureStatusForReceiptState } from "./capture-receipt-state.js";
import { describeProposalRepair } from "../proposals/repair-options.js";
import { proposalsRouter } from "../../routers/proposals.js";
import { applyProposalApproval } from "../../routers/proposals/apply-approval.js";

const USER = randomUUID();
const OTHER = randomUUID();
const FOUNDATION = randomUUID();
const ECOSYSTEM = randomUUID();
const HIDDEN = randomUUID();
const RECEIPT = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
/** `create unique index` for each unique index made only of plain columns. */
function uniqueIndexDdl(table: PgTable): string[] {
  const cfg = getTableConfig(table);
  const out: string[] = [];
  for (const idx of cfg.indexes) {
    const c = idx.config as {
      name?: string;
      unique?: boolean;
      where?: unknown;
      columns: Array<{ name?: unknown }>;
    };
    if (!c.unique || c.where || !c.name) continue;
    const names = c.columns.map((col) => col.name);
    if (!names.every((n): n is string => typeof n === "string")) continue;
    out.push(
      `create unique index if not exists "${c.name}" on "${cfg.name}" (${names
        .map((n) => `"${n}"`)
        .join(", ")});`
    );
  }
  return out;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OPERATIONS = [
  {
    op: "create_entity",
    ref: "p1",
    profileSlug: "pain-point",
    title: "Agent memory keeps contradictory old facts",
    targetWorkspaceId: FOUNDATION,
  },
  {
    op: "create_entity",
    ref: "p2",
    profileSlug: "pain-point",
    title: "Deleting AI memory leaves the raw messages",
    targetWorkspaceId: FOUNDATION,
  },
  {
    op: "create_entity",
    ref: "t",
    profileSlug: "trend",
    title: "Agent-memory users now demand deletion",
  },
  {
    op: "create_entity",
    ref: "p3",
    profileSlug: "pain-point",
    title: "No portable standard to move AI memory",
    targetWorkspaceId: FOUNDATION,
  },
  {
    op: "create_relation",
    type: "relates_to",
    sourceRef: "p1",
    targetRef: "p2",
  },
  {
    op: "create_relation",
    type: "relates_to",
    sourceRef: "p1",
    targetRef: "t",
  },
] as const;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // The schema's plain-column UNIQUE indexes too: writers' ON CONFLICT targets
  // need them (entity_external_links' (provider, external_id,
  // nango_connection_id) is hit by every entity the graph creates).
  for (const t of byName.values()) {
    for (const sql of uniqueIndexDdl(t)) await h.client!.exec(sql);
  }

  await q(
    `insert into users (id, email) values ($1,'me@x.test'),($2,'them@x.test')`,
    [USER, OTHER]
  );
  for (const [ws, name, owner] of [
    [FOUNDATION, "Foundation", USER],
    [ECOSYSTEM, "Ecosystem", USER],
    [HIDDEN, "Hidden", OTHER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,$2,$3,'team','{}'::jsonb)`,
      [ws, name, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, origin)
     values (gen_random_uuid(),'pain-point','Pain point','kind','workspace','workspace',$1,true,'{}'::jsonb,'authored'),
            (gen_random_uuid(),'trend','Trend','kind','workspace','workspace',$2,true,'{}'::jsonb,'authored'),
            (gen_random_uuid(),'trend','Trend','kind','workspace','workspace',$3,true,'{}'::jsonb,'authored')`,
    [FOUNDATION, ECOSYSTEM, HIDDEN]
  );
  // The edges' type (a pod-wide relation def the user owns).
  await q(
    `insert into relation_defs (id, slug, display_name, user_id) values (gen_random_uuid(),'relates_to','Relates to',$1)`,
    [USER]
  );
  // The receipt, inserted BEFORE materialization with the honest empty set —
  // exactly as `submitCaptureGraph`'s auto-apply path writes it.
  await q(
    `insert into proposals (id, created_by, status, proposal_type, target_type, target_id, workspace_id, data)
     values ($1,$2,'auto_approved','capture.graph','entity',$3,$4,$5::jsonb)`,
    [
      RECEIPT,
      USER,
      randomUUID(),
      FOUNDATION,
      JSON.stringify({
        operations: OPERATIONS,
        graphSource: "capture",
        materialized: { entityIds: [] },
      }),
    ]
  );
}, 120_000);

const ctx = {
  db,
  authenticated: true,
  userId: USER,
  workspaceId: FOUNDATION,
  workspaceRole: "owner",
  sessionId: null,
  governanceProposalId: RECEIPT,
} as const;

async function receiptRow() {
  const row = await db.query.proposals.findFirst({
    where: (p, { eq }) => eq(p.id, RECEIPT),
  });
  return row as unknown as {
    status: string;
    rejectionReason: string;
    data: Record<string, any>;
  };
}

async function entitiesOf(title: string) {
  return (
    await q(
      `select id, workspace_id from entities where title = $1 and deleted_at is null`,
      [title]
    )
  ).rows as Array<{ id: string; workspace_id: string }>;
}

/** What the auto-apply threw, for the caller's answer (`readCapturePartial`). */
let stoppedErr: unknown = null;

describe("a capture applies what it can, and offers a fix for what it cannot", () => {
  it("files every member that does not depend on the failed one; the link to it waits", async () => {
    const receiptData = {
      operations: OPERATIONS,
      graphSource: "capture",
      materialized: { entityIds: [] as string[] },
    };
    stoppedErr = await materializeAgentGraphUnderReceipt(ctx as never, {
      receipt: { id: RECEIPT, data: receiptData },
      operations: OPERATIONS as never,
      agentUserId: null,
      source: "agent",
      idempotencyKey: "stopped-run-test",
    }).then(
      () => null,
      (err: unknown) => err
    );
    expect(String((stoppedErr as Error)?.message)).toContain(
      "Profile not found: trend"
    );

    const row = await receiptRow();
    // Still undecided: the failed member stays pending on the same request.
    expect(row.status).toBe("approval_failed");

    // p1, p2 AND p3 landed (p3 was "not tried" when the capture stopped).
    const created = (
      await q(`select id, title from entities where source_proposal_id = $1`, [
        RECEIPT,
      ])
    ).rows as Array<{ id: string; title: string }>;
    expect(created.map((e) => e.title).sort()).toEqual(
      [OPERATIONS[0].title, OPERATIONS[1].title, OPERATIONS[3].title].sort()
    );
    const idOf = (title: string) => created.find((e) => e.title === title)!.id;
    const m = row.data.materialized;
    expect(m.opCount).toBe(6);
    expect([...m.entityIds].sort()).toEqual(created.map((e) => e.id).sort());
    expect(m.byOp.p1).toMatchObject({
      op: "create_entity",
      entityId: idOf(OPERATIONS[0].title),
      linked: false,
    });
    expect(m.byOp.p3).toMatchObject({
      op: "create_entity",
      entityId: idOf(OPERATIONS[3].title),
    });
    // The independent link landed.
    expect(m.byOp["p1->p2:relates_to"]).toMatchObject({
      op: "create_relation",
    });
    expect(m.byOp["p1->t:relates_to"]).toBeUndefined();

    // t failed, for the true reason, naming where the kind exists.
    const failedOp = {
      key: "t",
      opIndex: 2,
      op: "create_entity",
      title: OPERATIONS[2].title,
      reason: row.rejectionReason,
      errorClass: "kind_missing",
    };
    expect(m.failedOp).toEqual(failedOp);
    const kindMissing = {
      profileSlug: "trend",
      kindName: "Trend",
      workspaceId: FOUNDATION,
      workspaceName: "Foundation",
      foundIn: [{ workspaceId: ECOSYSTEM, name: "Ecosystem" }],
    };
    expect(m.failedOps).toEqual([{ ...failedOp, kindMissing }]);
    expect(row.data.failure.errorClass).toBe("kind_missing");
    expect(row.data.failure.kindMissing).toEqual(kindMissing);
    expect(row.rejectionReason).toBe(
      `Couldn't file it — the kind "Trend" isn't available in Foundation. It exists in Ecosystem.`
    );
    // A space the user cannot read is never named.
    expect(JSON.stringify(row.data)).not.toContain("Hidden");

    // The link to t WAITS for it: not tried, not failed, not dropped.
    expect(m.waiting).toEqual([
      {
        key: "p1->t:relates_to",
        opIndex: 5,
        op: "create_relation",
        on: ["t"],
      },
    ]);
    expect(m.notRun).toEqual([]);
    expect(m.skipped).toEqual([]);
    // The existing reader's field is kept: its prefix, then where the kind
    // lives and the fix (83d494dd).
    expect(row.data.materializationError).toMatch(
      /^Profile not found: trend\. The kind "Trend" lives in another space .*change_kind_scope.* It exists in "Ecosystem"/
    );

    // The request offers the person a fix for t, and names what waits on it.
    const repair = await describeProposalRepair(row as never, USER);
    expect(repair.members).toEqual([
      expect.objectContaining({
        key: "t",
        errorClass: "kind_missing",
        fixes: [
          {
            kind: "share_kind",
            kindName: "Trend",
            profileSlug: "trend",
            spaceId: FOUNDATION,
            spaceName: "Foundation",
            fromSpaceId: ECOSYSTEM,
            fromSpaceName: "Ecosystem",
          },
          {
            kind: "file_elsewhere",
            kindName: "Trend",
            profileSlug: "trend",
            spaceId: ECOSYSTEM,
            spaceName: "Ecosystem",
          },
        ],
        waiting: [{ key: "p1->t:relates_to" }],
      }),
    ]);
  });

  it("the AI that captured it is told what landed, what failed with its fix, and what waits (status partial)", async () => {
    // The answer `submitCaptureGraph` (and so `synap_capture`) gives instead
    // of re-throwing the first member's error.
    const reply = await readCapturePartial(RECEIPT, stoppedErr);
    expect(reply).not.toBeNull();
    expect(reply!.partial).toMatchObject({
      total: 6,
      filed: 4,
      waiting: 1,
      needsYou: [
        {
          key: "t",
          errorClass: "kind_missing",
          fix: { kind: "share_kind", kindName: "Trend" },
        },
      ],
      failed: [
        {
          key: "t",
          errorClass: "kind_missing",
          reason: `Couldn't file it — the kind "Trend" isn't available in Foundation. It exists in Ecosystem.`,
        },
      ],
    });
    // What landed: the three records and the independent link.
    const landed = (
      await q(`select id from entities where source_proposal_id = $1`, [
        RECEIPT,
      ])
    ).rows as Array<{ id: string }>;
    expect([...reply!.entityIds].sort()).toEqual(
      landed.map((e) => e.id).sort()
    );
    expect(reply!.relationCount).toBe(1);
    // The MCP reply's `status` reads off the receipt state it carries.
    expect(captureStatusForReceiptState("partial")).toBe("partial");
    // CONTROL: a throw that is not a partial apply is re-thrown, as before.
    expect(
      await readCapturePartial(RECEIPT, new Error("db exploded"))
    ).toBeNull();
  });

  it("the fix makes the kind usable through its own door; approving files t and its link, creating nothing twice", async () => {
    const caller = proposalsRouter.createCaller({
      db,
      authenticated: true,
      userId: USER,
    } as never);
    const fixed = await caller.repair({
      proposalId: RECEIPT,
      expectedRevision: 0,
      set: {},
      member: { key: "t", fix: "share_kind" },
    });
    expect(fixed).toEqual({
      revision: 0,
      member: { key: "t", fixed: "done" },
    });
    // The ONE grant: `trend` (home Ecosystem) is shared, Foundation granted.
    const { rows: grants } = await q(
      `select sa.workspace_id, p.scope from space_access sa join profiles p on p.id = sa.object_id
        where sa.object_type = 'profile' and p.slug = 'trend' and p.workspace_id = $1`,
      [ECOSYSTEM]
    );
    expect(grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspace_id: FOUNDATION, scope: "shared" }),
      ])
    );

    // The card approves again: the waiting member and its link land.
    const answer = await applyProposalApproval({
      proposal: (await receiptRow()) as never,
      userId: USER,
      input: { proposalId: RECEIPT },
      ctx: {
        db,
        authenticated: true,
        userId: USER,
        workspaceId: FOUNDATION,
      } as never,
    });
    expect(answer.success).toBe(true);

    const t = await entitiesOf(OPERATIONS[2].title);
    expect(t).toHaveLength(1);
    expect(t[0]!.workspace_id).toBe(FOUNDATION);
    // What landed the first time was linked, never created again.
    for (const i of [0, 1, 3] as const) {
      expect(await entitiesOf(OPERATIONS[i].title)).toHaveLength(1);
    }
    const [p1] = await entitiesOf(OPERATIONS[0].title);
    const { rows: edges } = await q(
      `select id from relations where source_entity_id = $1 and target_entity_id = $2`,
      [p1!.id, t[0]!.id]
    );
    expect(edges).toHaveLength(1);
    const [p2] = await entitiesOf(OPERATIONS[1].title);
    const { rows: firstEdge } = await q(
      `select id from relations where source_entity_id = $1 and target_entity_id = $2`,
      [p1!.id, p2!.id]
    );
    expect(firstEdge).toHaveLength(1);

    const row = await receiptRow();
    expect(row.status).toBe("approved");
    // The run completed: nothing reads "could not be filed" any more.
    expect(row.data.materialized.failedOps).toBeUndefined();
    expect(row.data.materialized.waiting).toBeUndefined();
    expect(row.data.materialized.opCount).toBeUndefined();
  });

  it("derives the fix for a kind that exists nowhere, and for a missing connection", async () => {
    const base = {
      id: randomUUID(),
      status: "approval_failed",
      targetType: "entity",
      targetId: randomUUID(),
      proposalType: "capture.graph",
      workspaceId: FOUNDATION,
    };
    const member = (extra: Record<string, unknown>) => ({
      ...base,
      data: {
        materialized: {
          opCount: 2,
          byOp: {},
          failedOps: [
            {
              key: "x",
              opIndex: 0,
              op: "create_entity",
              title: "X",
              reason: "r",
              ...extra,
            },
          ],
        },
      },
    });
    const nowhere = await describeProposalRepair(
      member({
        errorClass: "kind_missing",
        kindMissing: {
          profileSlug: "podcast",
          workspaceId: FOUNDATION,
          workspaceName: "Foundation",
          foundIn: [],
        },
      }) as never,
      USER
    );
    expect(nowhere.members?.[0]?.fixes).toEqual([
      {
        kind: "create_kind",
        kindName: "podcast",
        profileSlug: "podcast",
        spaceId: FOUNDATION,
        spaceName: "Foundation",
      },
    ]);
    const connect = await describeProposalRepair(
      member({ errorClass: "not_connected", providerRef: "gmail" }) as never,
      USER
    );
    expect(connect.members?.[0]?.fixes).toEqual([
      { kind: "connect", provider: "gmail" },
    ]);
    // A class no person fixes in one press offers no button.
    const none = await describeProposalRepair(
      member({ errorClass: "unknown" }) as never,
      USER
    );
    expect(none.members?.[0]?.fixes).toEqual([]);
  });
});
