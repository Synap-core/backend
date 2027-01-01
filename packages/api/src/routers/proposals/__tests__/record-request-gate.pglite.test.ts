/**
 * A REQUEST ABOUT A RECORD (`services/proposals/record-gate.ts`): nobody sees
 * what it says, nor decides it, unless they may read the record; the record's
 * owner may decide it when the request's space does not hold the record and
 * they could make the change themselves.
 *
 * Cast. W is a space whose policy lets every editor decide.
 *   KEEPER  owns the record COMPANY, kept by them alone; no seat in W
 *   EDITOR  owner of W; may not read COMPANY
 *   ADMIN   a pod admin with no seat in W; may not read COMPANY
 *   LEFT    owned the record ORPHAN, and is no longer on the pod
 *
 * Real: PGlite, the proposals router, the ladder, the executors and the record
 * doors they replay, the permission gate. Stubbed: the event and realtime
 * fan-out.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    queries: 0,
    gateOff: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, {
          schema: schema as never,
          logger: { logQuery: () => void state.queries++ },
        });
        // PGlite is one connection: a transaction body runs on the same handle.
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
        // The event log appends through the raw client.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// The database package's own helpers (the gate's duplicate lookup, the insert)
// use its client module, not the barrel: the same connection there.
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());

// The queue as it was before the record rule: nothing withheld, no owner's
// right. Only the "before and after" test turns it on.
vi.mock("../../../services/proposals/record-gate.js", async (original) => {
  const actual =
    await original<
      typeof import("../../../services/proposals/record-gate.js")
    >();
  const { drizzleSql } = await import("@synap/database");
  const none = drizzleSql`false`;
  return {
    ...actual,
    recordGate: (...args: Parameters<typeof actual.recordGate>) =>
      h.gateOff
        ? Promise.resolve({
            withheld: new Set(),
            undecidable: new Set(),
            notShown: new Set(),
            partly: new Map(),
          })
        : actual.recordGate(...args),
    recordOwnerDecidesWhere: (userId: string) =>
      h.gateOff ? none : actual.recordOwnerDecidesWhere(userId),
    waitsWithNoOwnerForAdminWhere: (userId: string) =>
      h.gateOff ? none : actual.waitsWithNoOwnerForAdminWhere(userId),
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    registerIdentitySignals: async () => undefined,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
// The sign-in proof's mode, from the env: `enforce` only where a test says so.
vi.mock("../../../services/presence/mode.js", async () =>
  (
    await import("../../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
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
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncRelationToPropertyOnDelete: vi.fn(async () => undefined),
  syncPropertyToRelations: vi.fn(async () => undefined),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { proposalsRouter } from "../../proposals.js";
import { renderProposalForPrompt } from "../render-for-prompt.js";
import { eq, proposals } from "@synap/database";
import {
  leaveUnreadableRequestsUnnamed,
  listedRecordIdsSql,
  recordGate,
  recordIdsListedIn,
} from "../../../services/proposals/record-gate.js";
import { UPDATE_PACK_SCHEMA } from "@synap-core/types/proposals/item-pack";
import { partsNotShown } from "../../../services/proposals/record-references.js";
import { createEventBackedProposal } from "../../../utils/event-backed-proposal.js";
import { buildImportGraphProposalData } from "../../../services/import/structuring.js";
import { submitSyncGraphToImport } from "../../../services/connector-import-bridge.js";
import { submitCaptureGraph } from "../../../services/capture-agent/submit-capture-graph.js";
import { mergeProposalRevision } from "../../../services/proposals/proposals-service.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const [KEEPER, EDITOR, ADMIN, LEFT, AGENT, HELPER] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];
const W = randomUUID();
const POD_ADMIN_SPACE = randomUUID();
const KIND = randomUUID();
const SHARED_ROLE = randomUUID();
const ROLE_OF_W = randomUUID();
const SECRET = "Quillfeather Holdings";
const ASKED = "Quillfeather asked value";

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  proposalsRouter.createCaller({
    authenticated: true,
    userId,
    ...extra,
  } as never);

async function record(
  owner: string,
  over: { space?: string | null; home?: string | null } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, type, profile_id, title, properties, version, created_at, updated_at)
     values ($1, $2, $3, $4, 'company', $5, $6, '{}'::jsonb, 1, now(), now())`,
    [id, owner, over.space ?? null, over.home ?? null, KIND, SECRET]
  );
  return id;
}

async function request(
  kind: string,
  targetId: string,
  data: Record<string, unknown>,
  over: { space?: string | null; agent?: string } = {}
): Promise<string> {
  const [targetType, proposalType] = kind.split("/") as [string, string];
  const id = randomUUID();
  const agent = over.agent ?? AGENT;
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, agent_user_id, data, revision_history, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5, $6, $7, $8::jsonb, '[]'::jsonb, now(), now())`,
    [
      id,
      proposalType,
      targetType,
      targetId,
      over.space === undefined ? W : over.space,
      agent,
      agent,
      JSON.stringify({
        targetType,
        targetId,
        changeType: proposalType,
        sourceId: agent,
        source: "agent",
        targetName: SECRET,
        summary: `Change ${SECRET}`,
        reasoning: `Because ${SECRET} asked`,
        data,
      }),
    ]
  );
  return id;
}

/** Which of `ids` a name-only list leaves unnamed for `userId`. */
const requestsNotNamedTo = async (ids: string[], userId: string) =>
  new Set(
    (
      await leaveUnreadableRequestsUnnamed(
        ids.map((id) => ({ id, summary: SECRET })),
        { userId }
      )
    )
      .filter((r) => r.summary !== SECRET)
      .map((r) => r.id)
  );

const keepersAgent = async () => {
  const id = randomUUID();
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [id, `${id}@example.test`, KEEPER]
  );
  return id;
};
const update = (id: string) =>
  request("entity/update", id, { id, description: ASKED });
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  ).rows[0]!.status;
const listed = async (userId: string, workspaceId?: string) =>
  (
    await as(userId).list({
      status: "pending",
      limit: 100,
      ...(workspaceId ? { workspaceId } : {}),
    } as never)
  ).items as Array<Record<string, unknown> & { id: string }>;

/**
 * The unique indexes, as the baseline declares them: the tables are made from
 * their columns alone, and what an approval writes says ON CONFLICT.
 */
const UNIQUE_INDEXES = readFileSync(
  new URL(
    "../../../../../database/migrations/0000_baseline_schema.sql",
    import.meta.url
  ),
  "utf8"
).match(/CREATE UNIQUE INDEX[^;]*;/g)!;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const refused: string[] = [];
  for (const statement of UNIQUE_INDEXES) {
    await h.client!.exec(statement).catch((e: Error) => {
      refused.push(e.message);
    });
  }
  // A few name a table or a function this database does not have.
  expect(UNIQUE_INDEXES.length - refused.length).toBeGreaterThan(80);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'h@example.test', 'agent', $2)`,
    [HELPER, EDITOR]
  );
  for (const u of [KEEPER, EDITOR, ADMIN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@example.test`]
    );
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'member')`,
      [u]
    );
  }
  await q(
    `insert into users (id, email, user_type) values ($1, 'a@example.test', 'agent')`,
    [AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings, system_slug) values
       ($1, 'W', $3, $4::jsonb, null), ($2, 'Pod Admin', $5, '{}'::jsonb, 'pod-admin')`,
    [
      W,
      POD_ADMIN_SPACE,
      EDITOR,
      JSON.stringify({
        aiGovernance: { proposalApprovalPolicy: "any_editor" },
      }),
      ADMIN,
    ]
  );
  for (const [space, user] of [
    [W, EDITOR],
    [POD_ADMIN_SPACE, ADMIN],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, user]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, scope, workspace_id, applicable_kinds, is_active) values
       ($1, 'company', 'Company', 'kind', 'pod', 'system', null, null, true),
       ($2, 'supplier', 'Supplier', 'role', 'pod', 'system', null, '{company}', true),
       ($3, 'w-only', 'W only', 'role', 'pod', 'workspace', $4, '{company}', true),
       (gen_random_uuid(), 'w-seat', 'W seat', 'role', 'pod', 'shared', $4, '{company}', true),
       ($5, 'bookmark', 'Bookmark', 'kind', 'pod', 'system', null, null, true),
       ($6, 'note', 'Note', 'kind', 'pod', 'system', null, null, true)`,
    [KIND, SHARED_ROLE, ROLE_OF_W, W, randomUUID(), randomUUID()]
  );
  await q(
    `update profiles set role_category = 'workspace-membership' where slug = 'w-seat'`
  );
  await q(
    `insert into relation_defs (slug, display_name, workspace_id, user_id) values ('related_to', 'Related to', null, $1)`,
    [EDITOR]
  );
}, 180_000);

const updatePack = (ids: string[]) =>
  request("entity/update_pack", randomUUID(), {
    schema: 1,
    batchId: randomUUID(),
    items: ids.map((id) => ({
      ref: id,
      id,
      subject: { kind: "company", name: SECRET },
      patch: { description: ASKED },
      before: { description: null },
    })),
  });
const deletePack = (ids: string[]) =>
  request("entity/delete_pack", randomUUID(), {
    schema: "delete_pack/1",
    batchId: randomUUID(),
    filedAt: new Date().toISOString(),
    total: ids.length,
    kinds: [],
    items: ids.map((id) => ({ ref: id, name: ASKED, kind: "company" })),
  });
/** A clean-up pack keeps its items at the top of its payload. */
async function cleanupPack(recordId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, agent_user_id, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'cleanup_pack', 'pod_hygiene', $2, $3, $4, $4, $5::jsonb, '[]'::jsonb, now(), now())`,
    [
      id,
      randomUUID(),
      W,
      AGENT,
      JSON.stringify({
        summary: `Tidy ${SECRET}`,
        items: [
          {
            ref: `merge_entities:${recordId}`,
            action: "merge_entities",
            subject: { kind: "entity", id: recordId, name: ASKED },
            params: { winnerId: randomUUID(), winnerName: ASKED },
          },
        ],
      }),
    ]
  );
  return id;
}
/** A set of operations, stored as the gate stores one: on the row and under `data`. */
async function plan(operations: Record<string, unknown>[]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, agent_user_id, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'create', 'entity', $2, $3, $4, $4, $5::jsonb, '[]'::jsonb, now(), now())`,
    [
      id,
      randomUUID(),
      W,
      AGENT,
      JSON.stringify({
        source: "capture",
        summary: `Plan ${SECRET}`,
        operations,
        data: { source: "capture", operations },
      }),
    ]
  );
  return id;
}

describe("somebody who may not read the record", () => {
  it("sees that a request waits, in neutral words, and no way to decide", async () => {
    const id = await update(await record(KEEPER));
    const row = (await listed(EDITOR, W)).find((r) => r.id === id)!;
    const got = await as(EDITOR).get({ proposalId: id });
    for (const seen of [row, got] as Array<Record<string, unknown>>) {
      expect(JSON.stringify(seen)).not.toContain("Quillfeather");
      expect(JSON.stringify(seen)).toContain("a record you cannot open");
      expect(seen.viewerCanReview).toBe(false);
      expect(seen.viewerCanReviewReason).toBe("record-only");
    }
    const groups = await as(EDITOR).groups({
      status: "pending",
      workspaceId: W,
    } as never);
    expect(JSON.stringify(groups)).not.toContain("Quillfeather");
  });

  it("cannot decide it by any door, and the rest of a set goes through", async () => {
    const kept = await update(await record(KEEPER));
    const open = await update(await record(EDITOR, { space: W }));
    await expect(
      as(EDITOR).approve({ proposalId: kept })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("a record you cannot open"),
    });
    for (const attempt of [
      () => as(EDITOR).reject({ proposalId: kept }),
      () => as(ADMIN).approve({ proposalId: kept }),
      () => as(ADMIN).reject({ proposalId: kept }),
      () => as(EDITOR, { isHubProtocol: true }).reject({ proposalId: kept }),
      () => as(EDITOR).batchReject({ proposalIds: [kept] }),
      () =>
        mergeProposalRevision({
          proposalId: kept,
          actorId: EDITOR,
          summary: "rewritten",
        }),
    ]) {
      await expect(attempt()).rejects.toThrow();
    }
    const { results } = await as(EDITOR).batchApprove({
      proposalIds: [kept, open],
    });
    expect(results.map((r) => [r.proposalId, r.success])).toEqual([
      [kept, false],
      [open, true],
    ]);
    expect(await statusOf(kept)).toBe("pending");
    expect(await statusOf(open)).toBe("approved");
  });

  // A project asked for on the strength of records it only points at: the
  // request is shown and decided; nothing of a record the reader cannot open,
  // nor what the agent said around it.
  it("a project request whose evidence they cannot open is shown, can be decided, and says nothing of that record", async () => {
    const theirs = await record(KEEPER);
    for (const proposalType of ["create", "project.create"]) {
      const id = await request(
        `project/${proposalType}`,
        randomUUID(),
        { name: "Harbour works", evidenceEntityIds: [theirs] },
        { space: W }
      );
      const row = (await listed(EDITOR)).find((r) => r.id === id)!;
      expect(row.viewerCanReview, proposalType).toBe(true);
      const page = await as(EDITOR).get({ proposalId: id });
      const [line] = await leaveUnreadableRequestsUnnamed(
        [{ id, summary: `Change ${SECRET}`, data: { reasoning: SECRET } }],
        { userId: EDITOR }
      );
      for (const seen of [row, page])
        expect(JSON.stringify(seen), proposalType).toContain("Harbour works");
      for (const seen of [row, page, line])
        expect(JSON.stringify(seen), proposalType).not.toContain(
          "Quillfeather"
        );
    }
  });

  it("a project bound to a record they cannot open is not theirs to decide", async () => {
    const id = await request(
      "project/create",
      randomUUID(),
      { name: "Harbour works", subjectEntityId: await record(KEEPER) },
      { space: W }
    );
    const row = (await listed(EDITOR)).find((r) => r.id === id)!;
    expect(row.viewerCanReview).toBe(false);
    await expect(as(EDITOR).approve({ proposalId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  // What a create made is its own record: the request is about it.
  it("a short list says nothing of a record a decided create made where they cannot read", async () => {
    const made = await record(KEEPER);
    const id = await request("entity/create", made, {
      title: SECRET,
      properties: { sector: ASKED },
    });
    await q(`update proposals set status = 'approved' where id = $1`, [id]);
    const [line] = await leaveUnreadableRequestsUnnamed(
      [{ id, summary: `Made ${SECRET}`, data: { title: SECRET } }],
      { userId: EDITOR }
    );
    expect(line).toEqual({ id, summary: null, data: {} });
    const told = await renderProposalForPrompt(id, { readerUserId: EDITOR });
    expect(JSON.stringify(told)).not.toMatch(/Quillfeather/);
  });

  it("a request of any other kind that names the record is withheld too", async () => {
    const company = await record(KEEPER);
    const id = await request("relation/create", randomUUID(), {
      sourceEntityId: randomUUID(),
      targetEntityId: company,
      targetTitle: SECRET,
    });
    const pointsOnly = await request("entity/create", randomUUID(), {
      title: "A task",
      properties: { company },
    });
    const rows = await listed(EDITOR, W);
    expect(JSON.stringify(rows.find((r) => r.id === id))).not.toContain(
      "Quillfeather"
    );
    // A field that points at the record holds its id and copies nothing.
    expect(rows.find((r) => r.id === pointsOnly)!.viewerCanReview).toBe(true);
    // The name-only lists read the ids in the database: the same verdict.
    expect(await requestsNotNamedTo([id, pointsOnly], EDITOR)).toEqual(
      new Set([id])
    );
    expect(await requestsNotNamedTo([id, pointsOnly], KEEPER)).toEqual(
      new Set()
    );
  });

  it("an import that links to it keeps everything else, and can be decided", async () => {
    const company = await record(KEEPER);
    const links = Array.from({ length: 21 }, (_, i) => ({
      op: "create_entity",
      ref: `l${i}`,
      profileSlug: "bookmark",
      title: `Link number ${i}`,
      properties: { url: `https://example.test/${i}` },
    }));
    const file = async (existing: Record<string, unknown>) => {
      const id = await request("entity/import.graph", randomUUID(), {});
      await q(`update proposals set data = data || $2::jsonb where id = $1`, [
        id,
        JSON.stringify({
          targetName: "21 links",
          summary: `21 links, one about ${SECRET}`,
          reasoning: "From the browser",
          operations: [
            ...links,
            {
              op: "create_entity",
              ref: "c1",
              profileSlug: "company",
              existingEntityId: company,
              title: "An older name",
              ...existing,
            },
            {
              op: "create_relation",
              type: "related_to",
              sourceRef: "l0",
              targetRef: "c1",
            },
          ],
        }),
      ]);
      return id;
    };
    const points = await file({});
    await q(`update proposals set comments = $2::jsonb where id = $1`, [
      points,
      JSON.stringify([
        {
          kind: "approval",
          text: "They owe us 40k",
          by: KEEPER,
          at: "2026-12-25T07:00:00.000Z",
        },
      ]),
    ]);
    const seen = await as(EDITOR).get({ proposalId: points });
    const text = JSON.stringify(seen);
    for (const link of links) expect(text).toContain(link.title);
    expect(text).toContain("https://example.test/20");
    expect(text).toContain("It also names a record you cannot open.");
    expect(text).not.toContain("From the browser");
    expect(text).not.toContain("40k");
    expect(text).toContain("There is a note here.");
    expect(text).not.toContain("Quillfeather");
    expect(text).not.toContain("An older name");
    expect(seen.viewerCanReview).toBe(true);
    const row = (await listed(EDITOR, W)).find((r) => r.id === points)!;
    expect(row.viewerCanReview).toBe(true);
    expect(JSON.stringify(row)).not.toContain("Quillfeather");
    // A list of names: the same words, from the ids alone.
    const [named] = await leaveUnreadableRequestsUnnamed(
      [{ id: points, summary: `21 links, one about ${SECRET}` }],
      { userId: EDITOR }
    );
    expect(named!.summary).toBe("It also names a record you cannot open.");
    // Whoever may read the record reads it whole.
    const [whole] = await leaveUnreadableRequestsUnnamed(
      [{ id: points, summary: SECRET }],
      { userId: KEEPER }
    );
    expect(whole!.summary).toBe(SECRET);

    // The yes, for real. The 21 are made; the one link to the record is not
    // (its writer wants both ends readable), and the request says so. Nothing
    // is made twice by a second yes.
    const made = async () =>
      (
        await q<{ n: number }>(
          `select count(*)::int as n from entities where title like 'Link number%'`
        )
      ).rows[0]!.n;
    const answer = await as(EDITOR).approve({ proposalId: points });
    expect(await statusOf(points)).toBe("approved");
    expect(await made()).toBe(21);
    expect(answer).toMatchObject({
      relationsFailed: [{ sourceRef: "l0", targetRef: "c1" }],
    });
    const after = JSON.stringify(
      ((await as(EDITOR).get({ proposalId: points })) as { data: unknown }).data
    );
    expect(after).toContain("This part was not made.");
    expect(after).not.toContain("Quillfeather");
    await as(EDITOR).approve({ proposalId: points });
    expect(await made()).toBe(21);
    await q(`delete from entities where title like 'Link number%'`);

    // One that puts a role on the record CHANGES it: shown, not theirs to decide.
    const changes = await file({ facets: [{ profileSlug: "supplier" }] });
    const other = await as(EDITOR).get({ proposalId: changes });
    expect(JSON.stringify(other)).toContain("Link number 20");
    expect(other.viewerCanReviewReason).toBe("record-only");
    await expect(as(EDITOR).approve({ proposalId: changes })).rejects.toThrow(
      "a record you cannot open"
    );
  });

  it("a capture filed by the real gate, as it stores it, can be decided too", async () => {
    const company = await record(KEEPER);
    const perm = (await checkPermissionOrPropose({
      userId: EDITOR,
      agentUserId: HELPER,
      workspaceId: W,
      subjectType: "entity",
      action: "create",
      source: "ai",
      forcePropose: true,
      reasoning: `Because ${SECRET} asked`,
      data: {
        source: "capture",
        operations: [
          { op: "create_entity", ref: "n", profileSlug: "note", title: "Call" },
          {
            op: "create_entity",
            ref: "c",
            profileSlug: "company",
            existingEntityId: company,
            title: SECRET,
          },
        ],
      },
    } as never)) as { proposalId: string };
    expect(perm).toHaveProperty("proposalId");
    const seen = await as(EDITOR).get({ proposalId: perm.proposalId });
    // The gate opened a session for it, whose goal is the agent's reason. It is
    // the reader's own session, shown by the session's rule, not the request's.
    const { sessionGoal: _theirs, ...asked } = seen as Record<string, unknown>;
    expect(JSON.stringify(asked)).toContain("Call");
    expect(JSON.stringify(asked)).not.toContain("Quillfeather");
    expect(seen.viewerCanReview).toBe(true);
  });

  it("a part nobody listed makes it wait, with its own reason", async () => {
    const id = await request("entity/capture.graph", randomUUID(), {});
    await q(`update proposals set data = data || $2::jsonb where id = $1`, [
      id,
      JSON.stringify({
        aPartNobodyListed: { text: "a secret part" },
        operations: [
          {
            op: "create_entity",
            ref: "c",
            profileSlug: "company",
            existingEntityId: await record(KEEPER),
          },
        ],
      }),
    ]);
    const seen = await as(EDITOR).get({ proposalId: id });
    expect(seen.viewerCanReviewReason).toBe("not-shown");
    expect(JSON.stringify(seen)).not.toContain("a secret part");
    await expect(as(EDITOR).approve({ proposalId: id })).rejects.toThrow(
      "holds something that cannot be shown to you here"
    );
    expect(await statusOf(id)).toBe("pending");
  });

  it("the session it was filed in does not name the record either", async () => {
    const session = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, created_at, updated_at, started_at)
       values ($1, $2, $3, 'Tidy up', 'active', '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
      [session, EDITOR, W]
    );
    const id = await update(await record(KEEPER));
    await q(`update proposals set session_id = $2 where id = $1`, [
      id,
      session,
    ]);
    const { loadSessionActivity } =
      await import("../../../services/runs/session-activity.js");
    const text = JSON.stringify(
      await loadSessionActivity({ userId: EDITOR, roster: false }, session)
    );
    expect(text).toContain(id);
    expect(text).not.toContain("Quillfeather");
  });

  it("what was copied from a record that is gone stays with who made or decided the request", async () => {
    for (const recordId of [randomUUID(), await record(LEFT)]) {
      await q(`update entities set deleted_at = now() where id = $1`, [
        recordId,
      ]);
      const id = await update(recordId);
      await q(`update proposals set subject_user_id = $2 where id = $1`, [
        id,
        KEEPER,
      ]);
      const seenBy = async (viewer: string) =>
        JSON.stringify((await requestsNotNamedTo([id], viewer)).has(id));
      expect(await seenBy(EDITOR)).toBe("true");
      expect(
        JSON.stringify(await as(EDITOR).get({ proposalId: id }))
      ).not.toContain("Quillfeather");
      // Made for them.
      expect(await seenBy(KEEPER)).toBe("false");
      // Decided by them; an agent that did is not a person.
      for (const [who, hidden] of [
        [EDITOR, "false"],
        [AGENT, "true"],
      ] as const) {
        await q(`update proposals set reviewed_by = $2 where id = $1`, [
          id,
          who,
        ]);
        expect(await seenBy(who)).toBe(hidden);
      }
    }
  });

  it("a request about a record that is gone can be rejected, and is then theirs to read", async () => {
    const id = await update(randomUUID());
    await as(EDITOR).reject({ proposalId: id });
    expect(await statusOf(id)).toBe("rejected");
    expect(JSON.stringify(await as(EDITOR).get({ proposalId: id }))).toContain(
      ASKED
    );
  });

  it("a pack is read by who reads its records, gone ones included, as a request about one record is", async () => {
    const readable = await record(EDITOR, { space: W });
    // As for one record: one no longer there at all, and one that was
    // removed, whose owner left.
    for (const recordId of [randomUUID(), await record(LEFT)]) {
      await q(`update entities set deleted_at = now() where id = $1`, [
        recordId,
      ]);
      for (const id of [
        await updatePack([recordId]),
        await updatePack([recordId, readable]),
        await deletePack([recordId]),
      ]) {
        const seenBy = async (viewer: string) =>
          JSON.stringify((await requestsNotNamedTo([id], viewer)).has(id));
        expect(await seenBy(EDITOR)).toBe("true");
        // Not shown in part: all of the pack is withheld.
        expect(
          JSON.stringify(await as(EDITOR).get({ proposalId: id }))
        ).not.toContain(ASKED);
        // Made for them: their own history.
        await q(`update proposals set subject_user_id = $2 where id = $1`, [
          id,
          KEEPER,
        ]);
        expect(await seenBy(KEEPER)).toBe("false");
        // Decided by them; an agent that did is not a person.
        for (const [who, hidden] of [
          [EDITOR, "false"],
          [AGENT, "true"],
        ] as const) {
          await q(`update proposals set reviewed_by = $2 where id = $1`, [
            id,
            who,
          ]);
          expect(await seenBy(who)).toBe(hidden);
        }
      }
    }
    // Control: every record it changes is there and readable.
    const allThere = await updatePack([readable]);
    expect(await requestsNotNamedTo([allThere], EDITOR)).toEqual(new Set());
  });

  it("a delete or clean-up pack after it ran reads as a single delete after it ran, to everybody", async () => {
    const people = [KEEPER, EDITOR, ADMIN, LEFT, AGENT, HELPER];
    const verdicts = async (id: string) =>
      Promise.all(
        people.map(async (viewer) =>
          (await requestsNotNamedTo([id], viewer)).has(id)
        )
      );
    const ran = async (id: string) =>
      q(
        `update proposals set status = 'approved', reviewed_by = $2, subject_user_id = $3 where id = $1`,
        [id, EDITOR, KEEPER]
      );
    // Removed by it (its row kept), and removed then purged.
    for (const purged of [false, true]) {
      const [one, inPack, inCleanup] = [
        await record(LEFT),
        await record(LEFT),
        await record(LEFT),
      ];
      const single = await request("entity/delete", one, { id: one });
      const pack = await deletePack([inPack]);
      const cleanup = await cleanupPack(inCleanup);
      for (const id of [single, pack, cleanup]) await ran(id);
      for (const recordId of [one, inPack, inCleanup]) {
        await q(
          purged
            ? `delete from entities where id = $1`
            : `update entities set deleted_at = now() where id = $1`,
          [recordId]
        );
      }
      const expected = await verdicts(single);
      // Not vacuous: who decided it reads it, a pod admin does not.
      expect(expected[people.indexOf(EDITOR)], `purged ${purged}`).toBe(false);
      expect(expected[people.indexOf(ADMIN)], `purged ${purged}`).toBe(true);
      expect(await verdicts(pack), `delete pack, purged ${purged}`).toEqual(
        expected
      );
      expect(await verdicts(cleanup), `clean-up, purged ${purged}`).toEqual(
        expected
      );
    }
  });

  it("a plan left in part only for a gone record is shown in full to its own people, and nothing in it is held back from them", async () => {
    const id = await plan([
      { op: "create_entity", ref: "n", profileSlug: "note", title: "Call" },
      {
        op: "update_entity",
        entityId: randomUUID(),
        patch: { description: ASKED },
      },
    ]);
    await q(`update proposals set data = data || $2::jsonb where id = $1`, [
      id,
      JSON.stringify({ aPartNobodyListed: { text: "a part" } }),
    ]);
    const [row] = (
      await q<Record<string, unknown>>(
        `select id, target_type as "targetType", target_id as "targetId", proposal_type as "proposalType", data from proposals where id = $1`,
        [id]
      )
    ).rows as unknown as Parameters<typeof recordGate>[0][number][];
    // Not vacuous: to somebody else the part is one nobody listed.
    expect((await recordGate([row!], EDITOR)).notShown.has(row!)).toBe(true);
    await q(`update proposals set subject_user_id = $2 where id = $1`, [
      id,
      KEEPER,
    ]);
    const theirs = await recordGate([row!], KEEPER);
    expect(theirs.partly.has(row!)).toBe(false);
    expect(theirs.notShown.has(row!)).toBe(false);
  });

  it("a list reads the records a request changes from the ids alone, and finds the ones a page finds, for every kind", async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const stored = async (kind: string, data: Record<string, unknown>) => {
      const [targetType, proposalType] = kind.split("/") as [string, string];
      const id = randomUUID();
      await q(
        `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, data, revision_history, created_at, updated_at)
         values ($1, 'pending', $2, $3, $4, $5, $6, $7::jsonb, '[]'::jsonb, now(), now())`,
        [
          id,
          proposalType,
          targetType,
          randomUUID(),
          W,
          AGENT,
          JSON.stringify(data),
        ]
      );
      return id;
    };
    const item = (id: string) => ({
      ref: id,
      id,
      subject: {},
      patch: {},
      before: {},
    });
    const cases: Array<[string, string, Record<string, unknown>]> = [
      [
        "an update pack, one item unreadable",
        "entity/update_pack",
        {
          data: {
            schema: 1,
            batchId: "b",
            items: [item(a), item(b), { ref: c, id: c }],
          },
        },
      ],
      [
        "a delete pack",
        "entity/delete_pack",
        {
          data: {
            schema: "delete_pack/1",
            batchId: "b",
            items: [{ ref: a }, { ref: b }],
          },
        },
      ],
      [
        "a clean-up pack",
        "pod_hygiene/cleanup_pack",
        {
          items: [
            {
              action: "merge_entities",
              subject: { kind: "entity", id: a },
              params: { winnerId: b },
            },
            { action: "close_session", subject: { kind: "session", id: c } },
          ],
        },
      ],
      [
        "held writes",
        "agent/held_writes",
        {
          deferredWrites: [
            { subjectType: "entity", action: "update", data: { id: a } },
            {
              subjectType: "entity",
              action: "update",
              data: { data: { id: b } },
            },
            { subjectType: "entity", action: "create", data: { id: c } },
          ],
        },
      ],
      [
        "a plan",
        "entity/create",
        {
          operations: [
            { op: "create_entity", ref: "n", existingEntityId: a },
            { op: "update_entity", entityId: b },
            { op: "create_document", entityId: c },
            { op: "create_link", sourceRef: "n", targetId: randomUUID() },
          ],
        },
      ],
      ["a merge", "entity/merge", { data: { winnerId: a, loserId: b } }],
      ["an older merge", "entity/merge", { winnerId: a, loserId: b }],
      ["one record", "entity/update", { data: { id: a } }],
    ];
    const ids = (values: unknown[]) =>
      values
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.toLowerCase())
        .sort();
    const readBoth = async (kind: string, data: Record<string, unknown>) => {
      const id = await stored(kind, data);
      const [row] = await (
        h.db as {
          select: (fields: unknown) => {
            from: (table: unknown) => {
              where: (w: unknown) => Promise<Array<Record<string, unknown>>>;
            };
          };
        }
      )
        .select({
          targetType: proposals.targetType,
          proposalType: proposals.proposalType,
          data: proposals.data,
          listed: listedRecordIdsSql(),
        })
        .from(proposals)
        .where(eq(proposals.id, id));
      return {
        fromPayload: ids(
          recordIdsListedIn(row as { targetType: string; data: unknown })
        ),
        fromIds: ids(row!.listed as unknown[]),
      };
    };
    for (const [name, kind, data] of cases) {
      const { fromPayload, fromIds } = await readBoth(kind, data);
      expect(fromIds, name).toEqual(fromPayload);
      // Not vacuous: each kind that lists records names some.
      if (name !== "one record")
        expect(fromPayload.length, name).toBeGreaterThan(0);
    }
    // A payload as a caller may file it (the Hub's door keeps it as sent),
    // with a list where an object belongs: the list finds every record the
    // page finds, and may find more (it then withholds more), never fewer.
    const malformed: Array<[string, string, Record<string, unknown>]> = [
      [
        "a pack's envelope stored as a list, beside items of a clean-up",
        "entity/update_pack",
        {
          data: [{ schema: 1, batchId: "b", items: [item(a)] }],
          items: [{ subject: { kind: "entity", id: b } }],
        },
      ],
      [
        "a clean-up item whose kind is a list",
        "pod_hygiene/cleanup_pack",
        { items: [{ subject: { kind: ["entity"], id: a } }] },
      ],
      [
        "a held write whose payload is a list",
        "agent/held_writes",
        {
          deferredWrites: [
            { subjectType: "entity", action: "update", data: [{ id: a }] },
          ],
        },
      ],
      [
        "an operation whose kind is a list",
        "entity/create",
        { operations: [{ op: ["update_entity"], entityId: a }, "x"] },
      ],
    ];
    for (const [name, kind, data] of malformed) {
      const { fromPayload, fromIds } = await readBoth(kind, data);
      expect(
        fromPayload.filter((id) => !fromIds.includes(id)),
        name
      ).toEqual([]);
    }
    // Not vacuous: the first finds a record on both sides.
    expect(
      (await readBoth(malformed[0]![1], malformed[0]![2])).fromPayload
    ).toEqual([b.toLowerCase()]);
  });

  it("a plan that changes a record that is gone leaves that record out; one that only makes new things stays readable", async () => {
    const gone = randomUUID();
    const changesGone = await plan([
      { op: "create_entity", ref: "n", profileSlug: "note", title: "Call" },
      { op: "update_entity", entityId: gone, patch: { description: ASKED } },
    ]);
    const onlyNew = await plan([
      { op: "create_entity", ref: "n", profileSlug: "note", title: ASKED },
    ]);
    expect(await requestsNotNamedTo([changesGone, onlyNew], EDITOR)).toEqual(
      new Set([changesGone])
    );
    const shown = JSON.stringify(
      await as(EDITOR).get({ proposalId: changesGone })
    );
    // Shown in part: what it makes, never what it asked of the gone record.
    expect(shown).toContain("Call");
    expect(shown).not.toContain(ASKED);
    expect(
      JSON.stringify(await as(EDITOR).get({ proposalId: onlyNew }))
    ).toContain(ASKED);
    // Made for them: shown in full.
    await q(`update proposals set subject_user_id = $2 where id = $1`, [
      changesGone,
      KEEPER,
    ]);
    expect(await requestsNotNamedTo([changesGone], KEEPER)).toEqual(new Set());
  });
});

describe("the record's owner, with no seat in the request's space", () => {
  it("sees it with what it says, and decides it; the right is recorded", async () => {
    const company = await record(KEEPER);
    const id = await update(company);
    const row = (await listed(KEEPER)).find((r) => r.id === id)!;
    expect(JSON.stringify(row)).toContain(ASKED);
    expect(row).toMatchObject({
      viewerCanReview: true,
      viewerCanReviewReason: "record-owner",
    });
    await as(KEEPER).approve({ proposalId: id });
    const { rows } = await q<Record<string, unknown>>(
      `select p.status, p.reviewed_by, p.data->>'decidedAs' as "as", e.preview
         from proposals p, entities e where p.id = $1 and e.id = $2`,
      [id, company]
    );
    expect(rows[0]).toEqual({
      status: "approved",
      reviewed_by: KEEPER,
      as: "record-owner",
      preview: ASKED,
    });
  });

  // A yes to one's own request goes as far as one's own rights, and the
  // record is theirs: no seat in the request's space is asked for.
  it("decides what their own agent asked for in that space", async () => {
    const company = await record(KEEPER);
    const id = await request(
      "entity/update",
      company,
      { id: company, description: ASKED },
      { agent: await keepersAgent() }
    );
    await as(KEEPER).approve({ proposalId: id });
    expect(await statusOf(id)).toBe("approved");
    const { rows } = await q<{ preview: string }>(
      `select preview from entities where id = $1`,
      [company]
    );
    expect(rows[0]!.preview).toBe(ASKED);
  });

  it("learns no name of a thread or a rule they may not read", async () => {
    const id = await update(await record(KEEPER));
    const [thread, rule, run, step] = Array.from({ length: 4 }, () =>
      randomUUID()
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, title, created_at, updated_at) values ($1, $2, $3, 'thread', 'Hidden thread', now(), now())`,
      [thread, EDITOR, W]
    );
    await q(
      `insert into automations (id, workspace_id, created_by, name, flow_definition) values ($1, $2, $3, 'Hidden rule', $4::jsonb)`,
      [
        rule,
        W,
        EDITOR,
        JSON.stringify({
          nodes: [
            { id: "n", type: "skill", data: { skillName: "Hidden skill" } },
          ],
        }),
      ]
    );
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, started_at) values ($1, $2, $3, 'completed', now())`,
      [run, rule, W]
    );
    await q(
      `insert into automation_step_runs (id, run_id, node_id, status) values ($1, $2, 'n', 'completed')`,
      [step, run]
    );
    await q(
      `update proposals set thread_id = $2, step_run_id = $3 where id = $1`,
      [id, thread, step]
    );
    expect(
      JSON.stringify(await as(KEEPER).source({ proposalId: id }))
    ).not.toContain("Hidden");
    const seen = JSON.stringify(await as(EDITOR).source({ proposalId: id }));
    for (const name of ["Hidden thread", "Hidden rule", "Hidden skill"])
      expect(seen).toContain(name);
  });

  it("gives a shared role, changes it, takes it off, moves a status, deletes, and may say no", async () => {
    const company = await record(KEEPER);
    const give = await request("facet/attach", company, {
      entityId: company,
      entityTitle: SECRET,
      profileSlug: "supplier",
      workspaceId: null,
    });
    await as(KEEPER).approve({ proposalId: give });
    const facet = (
      await q<{ id: string }>(
        `select id from entity_facets where entity_id = $1 and deleted_at is null`,
        [company]
      )
    ).rows;
    expect(facet).toHaveLength(1);
    const change = await request("facet/update", company, {
      entityId: company,
      facetId: facet[0]!.id,
      properties: { terms: "30 days" },
    });
    await as(KEEPER).approve({ proposalId: change });
    expect(
      (
        await q<{ terms: string }>(
          `select properties->>'terms' as terms from entity_facets where id = $1`,
          [facet[0]!.id]
        )
      ).rows[0]!.terms
    ).toBe("30 days");
    // A status move, of the record or of their role on it: theirs to decide.
    // (What a move applies has its own suites.)
    for (const target of [{}, { role: "supplier", facetId: facet[0]!.id }]) {
      const move = await request("entity/transition", company, {
        entityId: company,
        to: "done",
        ...target,
      });
      expect(
        (await as(KEEPER).get({ proposalId: move })).viewerCanReviewReason
      ).toBe("record-owner");
    }
    const take = await request("facet/detach", company, {
      entityId: company,
      facetId: facet[0]!.id,
    });
    await as(KEEPER).approve({ proposalId: take });
    expect(await statusOf(take)).toBe("approved");
    const no = await update(company);
    await as(KEEPER).reject({ proposalId: no });
    expect(await statusOf(no)).toBe("rejected");
    const remove = await request("entity/delete", company, { id: company });
    // The owner is asked to prove it is them, as anybody deciding a delete is.
    vi.stubEnv("SYNAP_PRESENCE_PROOF", "enforce");
    await expect(as(KEEPER).approve({ proposalId: remove })).rejects.toThrow(
      "Confirm it is you"
    );
    expect(await statusOf(remove)).toBe("pending");
    vi.stubEnv("SYNAP_PRESENCE_PROOF", "report");
    await as(KEEPER).approve({ proposalId: remove });
    expect(await statusOf(remove)).toBe("approved");
  });

  it("not through an agent, whatever it asks for", async () => {
    const id = await update(await record(KEEPER));
    const agent = as(KEEPER, { agentUserId: AGENT, isHubProtocol: true });
    await expect(agent.approve({ proposalId: id })).rejects.toThrow();
    expect(await statusOf(id)).toBe("pending");
  });

  // (b): a change that writes into a space they do not write to is not theirs.
  const refused: Array<[string, (company: string) => Promise<string>]> = [
    [
      "a role seen from the space",
      (e) =>
        request("facet/attach", e, {
          entityId: e,
          profileSlug: "supplier",
          workspaceId: W,
        }),
    ],
    [
      "a role that belongs to the space",
      (e) =>
        request("facet/attach", e, {
          entityId: e,
          profileSlug: "w-only",
          workspaceId: null,
        }),
    ],
    [
      "a role that gives a seat in the space",
      (e) =>
        request("facet/attach", e, {
          entityId: e,
          profileSlug: "w-seat",
          workspaceId: null,
        }),
    ],
    [
      "filing the record for the space",
      (e) => request("entity/update", e, { id: e, homeWorkspaceId: W }),
    ],
    [
      "moving the record into the space",
      (e) => request("entity/update", e, { id: e, toWorkspaceId: W }),
    ],
    [
      "a kind of request the rule does not name",
      (e) => request("entity/merge", e, { id: e }),
    ],
  ];
  it.each(refused)("does not decide %s: it waits", async (_, file) => {
    const id = await file(await record(KEEPER));
    expect((await listed(KEEPER)).map((r) => r.id)).not.toContain(id);
    await expect(as(KEEPER).approve({ proposalId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as(KEEPER).reject({ proposalId: id })).rejects.toThrow();
    // A pod admin sees THAT it waits, and why, and not what it says.
    const waits = (await listed(ADMIN)).find((r) => r.id === id)!;
    expect(waits.viewerCanReviewReason).toBe("record-only");
    expect(JSON.stringify(waits)).not.toContain("Quillfeather");
  });

  // The owner reads both records, so it is the owner's right that must stop.
  it("does not decide a change that names a second record, not theirs", async () => {
    const read = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Read', $2, '{}'::jsonb)`,
      [read, EDITOR]
    );
    for (const [user, role] of [
      [EDITOR, "owner"],
      [KEEPER, "viewer"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), read, user, role]
      );
    const [mine, theirs] = [
      await record(KEEPER),
      await record(EDITOR, { space: read }),
    ];
    const own = await keepersAgent();
    const changes: Array<[string, Record<string, unknown>]> = [
      ["entity/update", { id: theirs, description: ASKED }],
      ["entity/update", { id: "not an id", description: ASKED }],
      ["entity/delete", { id: theirs }],
      [
        "facet/attach",
        { entityId: theirs, profileSlug: "supplier", workspaceId: null },
      ],
      [
        "entity/update_pack",
        {
          operations: [
            { id: mine, description: ASKED },
            { id: theirs, description: ASKED },
          ],
        },
      ],
    ];
    for (const [kind, data] of changes)
      for (const agent of [AGENT, own]) {
        const id = await request(kind, mine, data, { agent });
        // What their own agent asked they see, as whoever asked does; they
        // are not offered to decide it. What another asked is not shown.
        const row = (await listed(KEEPER)).find((r) => r.id === id);
        expect(row?.viewerCanReview, `${kind} ${agent === own}`).toBe(
          agent === own ? false : undefined
        );
        await expect(
          as(KEEPER).approve({ proposalId: id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await statusOf(id)).toBe("pending");
      }
    // Where a yes to one's own request is let in, it still does not reach it.
    const [before] = (
      await q<{ settings: unknown }>(
        `select settings from workspaces where id = $1`,
        [W]
      )
    ).rows;
    await q(`update workspaces set settings = '{}'::jsonb where id = $1`, [W]);
    try {
      for (const [kind, data] of changes) {
        const id = await request(kind, mine, data, { agent: own });
        await expect(
          as(KEEPER).approve({ proposalId: id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await statusOf(id)).toBe("pending");
      }
    } finally {
      await q(`update workspaces set settings = $2::jsonb where id = $1`, [
        W,
        JSON.stringify(before!.settings),
      ]);
    }
    const { rows } = await q(
      `select e.preview, e.deleted_at, (select count(*)::int from entity_facets f where f.entity_id = e.id) as roles
         from entities e where e.id = any($1::uuid[])`,
      [[mine, theirs]]
    );
    expect(rows).toEqual(
      [mine, theirs].map(() => ({ preview: null, deleted_at: null, roles: 0 }))
    );
  });

  // Whoever asked sees their own request. The second record is not theirs to
  // open: nothing of it is told, not even where it is kept.
  it("their own agent's request says nothing of a second record they cannot open", async () => {
    const closed = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Locked drawer', $2, '{"workspaceVisibility":"private"}'::jsonb)`,
      [closed, EDITOR]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), closed, EDITOR]
    );
    const mine = await record(KEEPER);
    await q(`update entities set title = 'Plain company' where id = $1`, [
      mine,
    ]);
    const theirs = await record(EDITOR, { space: closed });
    const [title, value] = ["Zanzibar Lighthouse", "Ultramarine"];
    await q(`update entities set title = $2 where id = $1`, [theirs, title]);
    const own = await keepersAgent();
    const pack = randomUUID();
    const asked: Array<[string, Record<string, unknown>]> = [
      [
        "entity/update",
        { id: theirs, description: value, properties: { sector: value } },
      ],
      ["entity/delete", { id: theirs, title }],
      [
        "facet/attach",
        {
          entityId: theirs,
          entityTitle: title,
          profileSlug: "supplier",
          properties: { sector: value },
          workspaceId: null,
        },
      ],
      [
        "entity/update_pack",
        {
          schema: UPDATE_PACK_SCHEMA,
          batchId: pack,
          id: pack,
          items: [
            { id: mine, name: "Plain company", description: "Mine" },
            { id: theirs, name: title, description: value },
          ].map(({ id, name, description }) => ({
            ref: id,
            id,
            subject: { kind: "company", name },
            patch: { description },
            before: { description: null },
          })),
        },
      ],
    ];
    for (const [kind, data] of asked) {
      // A pack is about its batch, the others about the person's own record.
      const about = data.batchId ? pack : mine;
      const id = await request(kind, about, data, { agent: own });
      // What the request says of itself names the second record too.
      await q(
        `update proposals set data = replace(data::text, $2, $3)::jsonb where id = $1`,
        [id, SECRET, title]
      );
      const row = (await listed(KEEPER)).find((r) => r.id === id)!;
      expect(row.viewerCanReview, kind).toBe(false);
      const seen = {
        list: row,
        // Their own agent asked: its page opens to them as the list does,
        // with what they may not read left out.
        page: await as(KEEPER).get({ proposalId: id }),
        groups: await as(KEEPER).groups({ status: "pending" } as never),
        short: await leaveUnreadableRequestsUnnamed(
          [
            {
              id,
              summary: `Change ${title}`,
              nameData: { title },
              data: { ...data, summary: `Change ${title}` },
            },
          ],
          { userId: KEEPER }
        ),
      };
      for (const [where, answer] of Object.entries(seen))
        for (const word of ["Zanzibar", value, "Locked drawer", closed])
          expect(JSON.stringify(answer), `${kind} ${where}`).not.toContain(
            word
          );
    }
  });

  it("does not decide a change to the space itself, though it names their record", async () => {
    const mine = await record(KEEPER);
    const agent = await keepersAgent();
    for (const [kind, data] of [
      ["workspace/update", { id: W, settings: { subjectEntityId: mine } }],
      [
        "workspace_member/create",
        { workspaceId: W, userId: KEEPER, role: "owner", entityId: mine },
      ],
    ] as const) {
      const id = await request(kind, mine, data, { agent });
      await expect(
        as(KEEPER).approve({ proposalId: id })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await statusOf(id)).toBe("pending");
    }
  });

  it("has no say over a record the space holds: its people decide", async () => {
    for (const over of [{ space: W }, { home: W }]) {
      const id = await update(await record(KEEPER, over));
      expect((await listed(KEEPER)).map((r) => r.id)).not.toContain(id);
      await expect(
        as(KEEPER).approve({ proposalId: id })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const row = (await listed(EDITOR, W)).find((r) => r.id === id)!;
      expect(row.viewerCanReview).toBe(true);
    }
  });
});

describe("a pod admin", () => {
  it("is shown a request whose owner left, without its words; not one its owner can decide", async () => {
    const orphan = await update(await record(LEFT));
    const owned = await update(await record(KEEPER));
    const rows = await listed(ADMIN);
    const row = rows.find((r) => r.id === orphan)!;
    expect(JSON.stringify(row)).not.toContain("Quillfeather");
    expect(row.viewerCanReviewReason).toBe("record-only");
    expect(rows.map((r) => r.id)).not.toContain(owned);
    await expect(as(ADMIN).approve({ proposalId: orphan })).rejects.toThrow();
  });
});

/**
 * No ordinary request may hold a part the rule does not know: it would wait
 * for nothing. So one is filed through each real door, and what the door
 * STORED is read back. A door that stores something new fails here.
 */
describe("what each door stores is known, part by part", () => {
  /** A name of its own per request: the pod asks about a second one. */
  const operations = () => [
    {
      op: "create_entity",
      ref: "n",
      profileSlug: "note",
      title: `Note ${randomUUID()}`,
    },
  ];
  const gate = (over: Record<string, unknown> = {}) =>
    checkPermissionOrPropose({
      userId: EDITOR,
      agentUserId: HELPER,
      workspaceId: W,
      subjectType: "entity",
      action: "create",
      source: "ai",
      forcePropose: true,
      reasoning: "Asked",
      data: {
        operations: operations(),
        source: "capture",
        sourceDocumentIds: [randomUUID()],
      },
      ...over,
    } as never);
  const stored = (data: Record<string, unknown>) =>
    createEventBackedProposal({
      userId: EDITOR,
      workspaceId: W,
      targetType: "entity",
      targetId: randomUUID(),
      proposalType: "import.graph",
      action: "create",
      summary: "One note",
      agentUserId: AGENT,
      data,
    } as never);

  const doors: Array<[string, () => Promise<unknown>]> = [
    ["the gate, no session named", () => gate()],
    [
      "the gate, in a session",
      async () => {
        const session = randomUUID();
        await q(
          `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, created_at, updated_at, started_at)
           values ($1, $2, $3, 'Work', 'active', '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
          [session, EDITOR, W]
        );
        return gate({ sessionId: session });
      },
    ],
    [
      "the gate, one new record",
      () => gate({ data: { profileSlug: "note", title: "A single note" } }),
    ],
    [
      "a capture",
      () =>
        submitCaptureGraph({
          userId: EDITOR,
          workspaceId: W,
          summary: "One note",
          rawSource: { rawText: "raw" },
          sourceDocumentIds: [randomUUID()],
          entities: [
            {
              ref: "n",
              profileSlug: "note",
              title: "A captured note",
              properties: {},
            },
          ],
        } as never),
    ],
    [
      "a connection's import",
      () =>
        submitSyncGraphToImport({
          userId: EDITOR,
          workspaceId: W,
          operations: operations(),
          summary: "One note",
          connectionSync: {
            connectionId: randomUUID(),
            provider: "notion",
            kinds: ["note"],
            keepSyncing: true,
            kindByRef: { n: "note" },
          },
        } as never),
    ],
    [
      "an import (its payload builder, through the filing door)",
      () =>
        stored(
          buildImportGraphProposalData({
            operations: operations(),
            source: "browser",
            sourceId: randomUUID(),
            quality: { text: "fine" },
            homes: [],
            corpusMap: { text: "one" },
            vaultStructure: { projects: [] },
            dispositions: { n: { status: "accept" } },
          } as never)
        ),
    ],
  ];

  it.each(doors)("%s", async (_door, file) => {
    const ids = async () =>
      (await q<{ id: string }>(`select id from proposals`)).rows.map(
        (r) => r.id
      );
    const before = new Set(await ids());
    const answer = await file();
    const filed = (await ids()).filter((id) => !before.has(id));
    // The door did file one: an empty answer would prove nothing.
    expect(filed.length, JSON.stringify(answer)).toBeGreaterThan(0);
    for (const id of filed) {
      const { rows } = await q<{ data: Record<string, unknown> }>(
        `select data from proposals where id = $1`,
        [id]
      );
      expect(partsNotShown(rows[0]!.data, new Set())).toEqual([]);
      // And what the decision leaves on it: whoever decided may undo it later.
      const decided = await as(EDITOR)
        .approve({ proposalId: id })
        .then(
          () => "ok",
          (e: Error) => e.message
        );
      const after = await q<{ data: Record<string, unknown>; status: string }>(
        `select data, status from proposals where id = $1`,
        [id]
      );
      expect(after.rows[0]!.status, decided).not.toBe("pending");
      expect(partsNotShown(after.rows[0]!.data, new Set())).toEqual([]);
    }
  });
});

describe("a long queue", () => {
  const SOLO = randomUUID();
  const S = randomUUID();
  // SOLO's own agent files this queue.
  const SOLO_HELPER = randomUUID();
  const here = { space: S, agent: SOLO_HELPER };
  const files: Array<(i: number) => Promise<string>> = [
    async () => {
      const id = await record(SOLO);
      return request("entity/update", id, { id, description: ASKED }, here);
    },
    async () => {
      const id = await record(SOLO, { space: S });
      return request(
        "facet/attach",
        id,
        { entityId: id, entityTitle: SECRET, profileSlug: "supplier" },
        here
      );
    },
    async (i) =>
      request("entity/create", randomUUID(), { title: `New ${i}` }, here),
    async () =>
      request(
        "relation/create",
        randomUUID(),
        {
          sourceEntityId: await record(SOLO),
          targetEntityId: await record(SOLO_HELPER),
          type: "related_to",
        },
        here
      ),
    async () => {
      const id = await record(SOLO);
      return request("entity/delete", id, { id }, { ...here, space: null });
    },
    // A capture: its target is an id that never was a record.
    async (i) => {
      const id = await request("entity/capture.graph", randomUUID(), {}, here);
      await q(`update proposals set data = data || $2::jsonb where id = $1`, [
        id,
        JSON.stringify({
          operations: [
            { op: "create_entity", profileSlug: "note", title: `Note ${i}` },
          ],
        }),
      ]);
      return id;
    },
    // The record went after the request was filed for them.
    async () => {
      const gone = randomUUID();
      return request("entity/update", gone, { id: gone }, here);
    },
  ];
  const everyPage = async () => {
    const rows: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = (await as(SOLO).list({
        status: "pending",
        limit: 100,
        ...(cursor ? { cursor } : {}),
      } as never)) as {
        items: unknown[];
        pagination: { nextCursor?: string };
      };
      rows.push(...page.items);
      cursor = page.pagination.nextCursor;
    } while (cursor);
    return rows;
  };
  const fill = async (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const id = await files[i % files.length]!(i);
      await q(
        `update proposals set subject_user_id = $2, created_at = now() - ($3 || ' minutes')::interval where id = $1`,
        // Only the last kind needs to be theirs to stay readable.
        [id, i % files.length === files.length - 1 ? SOLO : null, String(i + 1)]
      );
    }
  };
  const counted = async (read: () => Promise<unknown>) => {
    const before = h.queries;
    await read();
    return h.queries - before;
  };

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type) values ($1, 'solo@example.test', 'human')`,
      [SOLO]
    );
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'member')`,
      [SOLO]
    );
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 'helper@example.test', 'agent', $2)`,
      [SOLO_HELPER, SOLO]
    );
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'S', $2, '{}'::jsonb)`,
      [S, SOLO]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), S, SOLO]
    );
  });

  it("300 requests cost the same number of reads as 12, and nothing changes for who may read it all", async () => {
    await fill(0, 12);
    const queue = () =>
      as(SOLO).groups({ status: "pending", classifyNeedsYou: true } as never);
    const list = () =>
      as(SOLO).list({ status: "pending", limit: 100 } as never);
    const few = [await counted(queue), await counted(list)];
    await fill(12, 300);
    expect([await counted(queue), await counted(list)]).toEqual(few);

    const after = await everyPage();
    const groupsAfter = await queue();
    h.gateOff = true;
    try {
      expect(after).toEqual(await everyPage());
      expect(groupsAfter).toEqual(await queue());
    } finally {
      h.gateOff = false;
    }
    expect(after).toHaveLength(300);
    expect(JSON.stringify(after)).not.toContain("a record you cannot open");
  }, 120_000);

  it("what their agent asked about somebody else's private record is not shown to them", async () => {
    const id = await request(
      "entity/update",
      await record(KEEPER),
      { description: ASKED },
      here
    );
    const row = (await listed(SOLO)).find((r) => r.id === id)!;
    expect(row.viewerCanReviewReason).toBe("record-only");
    expect(JSON.stringify(row)).not.toContain("Quillfeather");
  });
});
