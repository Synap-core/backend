/**
 * An ORDINARY approval by the person's tap inside a trusted pod app, on PGlite
 * (founder, 29 Dec 2026). The rule is `ordinaryApprovalVerdict`; the door is
 * `approveOrdinaryInApp`, which runs the REAL `applyProposalApproval`.
 *
 * Real: PGlite with every table, the verdict, the review-authority grant
 * check (`assertMayDecideProposal`, D3 fence), the undo planner, the presence
 * lists, the page-only rule, the approval door and its status door.
 *
 * Seams replaced, and why:
 *  - `loadPersonTokenApp` / `podAppTrustNow` (routers/oauth/app-client.ts): the
 *    live connection and the pod admin's trust are rows of tables and a
 *    document hash this harness does not seed; their own suites hold them
 *    (`pod-app.connections.pglite.test.ts`). `trustHolds` (the lapse rule) is
 *    checked here directly.
 *  - `computeCanReviewApproval`: the review ladder has its own suites; here it
 *    answers "the person may" or "may not".
 *  - the executors of `entity/create` and `entity/update` are probes that
 *    stamp the record the undo planner reads (`materialized`), as the real
 *    ones do; no entity table is involved.
 *
 * NOT covered: the real executors' writes, an approval of a composite graph
 * (verdict only), the consent screen offering the permission.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** What the pod admin lets people approve inside the app. */
  decides: ["changes", "followups", "imports"],
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  ran: [] as string[],
  trusted: true,
  canReview: true,
  app: null as null | Record<string, unknown>,
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
  };
});
// The access layer's visibility floor (workspace membership) has its own
// suites; here the read is a plain row read, so the rule under test is ours.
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
  podAppTrustNow: async () =>
    h.trusted ? { documentSha256: "aaa", decides: h.decides } : null,
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => ({
      allowed: h.canReview,
      reason: "owner",
    }),
  })
);

import { runWithGrant, type KeyGrant } from "@synap/database";
import {
  documents,
  entities,
  links,
  profileProperties,
  profiles,
  ProposalStatus,
  propertyDefs,
} from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { approveOrdinaryInApp } from "../../routers/proposals/approve-in-app.js";
import { registerProposalExecutor } from "../../routers/proposals/execution-registry.js";
import {
  planProposalRevert,
  revertableForRow,
} from "../../routers/proposals/revert.js";
import { capturePlanKey } from "../intake/record-structure-intake.js";
import { resolveAppDecides, trustHolds } from "../pod-app-policy.js";
import {
  isOrdinaryShape,
  ordinaryApprovalVerdict,
  type OrdinaryProposalRow,
} from "./ordinary-approval.js";
import { issueOrdinaryPass, ordinaryPassHolds } from "./ordinary-pass.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const W = randomUUID(); // the space the connection was granted
const W2 = randomUUID(); // another space of the person's
const APP = `app_${randomUUID()}`;
const CLIENT = "https://menteo.example/client.json";
let PERSON = randomUUID();

/** The probe for a real key: runs, stamps the record the undo planner reads. */
for (const key of ["entity/create", "entity/update"] as const) {
  registerProposalExecutor({
    key,
    async execute({ proposal }) {
      h.ran.push(proposal.id);
      if (key === "entity/create") {
        await q(
          `update proposals set data = coalesce(data, '{}'::jsonb) || jsonb_build_object('materialized', jsonb_build_object('entityIds', jsonb_build_array($2::text))) where id = $1`,
          [proposal.id, randomUUID()]
        );
      }
      return { success: true };
    },
  });
}

const grantOf = (
  permissions = ["proposal.approve_ordinary"],
  workspaceIds = [W],
  clientId: string | null = APP
): KeyGrant => ({ clientId, scopes: [{ permissions, workspaceIds }] });

async function file(
  over: {
    targetType?: string;
    proposalType?: string;
    data?: unknown;
    workspaceId?: string | null;
    status?: string;
    revisions?: number;
    targetId?: string;
    projectId?: string;
    sessionId?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, project_id, session_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, '[]'::jsonb, $7::jsonb, $8, $9, $10, now(), now())`,
    [
      id,
      over.status ?? ProposalStatus.PENDING,
      over.proposalType ?? "create",
      over.targetType ?? "entity",
      over.targetId ?? randomUUID(),
      JSON.stringify(
        over.data ?? {
          data: { profileSlug: "note", title: "A note", properties: {} },
        }
      ),
      JSON.stringify(Array.from({ length: over.revisions ?? 0 }, () => ({}))),
      over.workspaceId === undefined ? W : over.workspaceId,
      over.projectId ?? null,
      over.sessionId ?? null,
    ]
  );
  return id;
}

const ctxOf = (agentUserId: string | null = null) =>
  ({ authenticated: true, userId: PERSON, agentUserId }) as never;

function tap(
  proposalId: string,
  o: {
    grant?: KeyGrant | null;
    expectedRevision?: number;
    agent?: string | null;
  } = {}
) {
  return runWithGrant(o.grant === undefined ? grantOf() : o.grant, () =>
    approveOrdinaryInApp({
      ctx: ctxOf(o.agent ?? null),
      userId: PERSON,
      proposalId,
      expectedRevision: o.expectedRevision ?? 0,
      roster: false,
    })
  );
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id=$1`, [
      id,
    ])
  ).rows[0]!.status;

/** The refusal that sends the app to the pod's confirm sheet. */
const opensSheet = async (p: Promise<unknown>, id: string) => {
  await expect(p).rejects.toMatchObject({
    code: "FORBIDDEN",
    cause: expect.objectContaining({ reasonCode: "OPEN_THE_SHEET" }),
  });
  expect(h.ran).not.toContain(id);
  expect(await statusOf(id)).toBe(ProposalStatus.PENDING);
};

/** The kinds the cases file against, each with its fields. */
const KINDS: Record<string, string[]> = {
  note: ["mood"],
  person: ["email", "phone", "city"],
};
const kindIds: Record<string, string> = {};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const db = h.db as any;
  for (const [slug, fields] of Object.entries(KINDS)) {
    const profileId = (kindIds[slug] = randomUUID());
    await db
      .insert(profiles)
      .values({ id: profileId, slug, displayName: slug, scope: "system" });
    for (const field of fields) {
      const propertyDefId = randomUUID();
      await db
        .insert(propertyDefs)
        .values({ id: propertyDefId, slug: field, valueType: "string" });
      await db.insert(profileProperties).values({ profileId, propertyDefId });
    }
  }
}, 60_000);

async function record(kind: string): Promise<string> {
  const id = randomUUID();
  await (h.db as any).insert(entities).values({
    id,
    userId: PERSON,
    type: kind,
    profileId: kindIds[kind],
    workspaceId: W,
    title: "A record",
  });
  return id;
}

beforeEach(async () => {
  h.decides = ["changes", "followups", "imports"];
  PERSON = randomUUID();
  h.ran.length = 0;
  h.trusted = true;
  h.canReview = true;
  h.app = {
    publicId: APP,
    name: "Menteo",
    mode: "oauth",
    oauthClientId: CLIENT,
    ownerUserId: PERSON,
  };
  await q(`delete from apps`);
  await q(
    `insert into apps (id, owner_user_id, public_id, name, metadata) values ($1, $2, $3, 'Menteo', '{}'::jsonb)`,
    [randomUUID(), PERSON, APP]
  );
});

describe("one ordinary approval: applies, names the app, can be undone", () => {
  it("a new record: approved by the tap, stamped with the app, undoable", async () => {
    const id = await file();
    const result = await tap(id);
    expect(result.success).toBe(true);
    expect(h.ran).toEqual([id]);
    const row = (
      await q<{
        status: string;
        reviewed_by: string | null;
        data: Record<string, unknown>;
      }>(`select status, reviewed_by, data from proposals where id=$1`, [id])
    ).rows[0]!;
    expect(row.status).toBe(ProposalStatus.APPROVED);
    expect(row.reviewed_by).toBe(PERSON);
    expect(row.data.approvedInApp).toMatchObject({
      publicId: APP,
      name: "Menteo",
    });
    // The pod's own undo plans an inverse for what it landed.
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "x",
      proposalType: "create",
      data: row.data,
    });
    expect(plan.kind).toBe("delete-creations");
    expect(
      revertableForRow({
        status: "approved",
        targetType: "entity",
        targetId: "x",
        proposalType: "create",
        data: row.data,
      })
    ).toBe(true);
  });

  it("an update of a record applies too", async () => {
    const id = await file({
      proposalType: "update",
      targetId: await record("note"),
      data: { data: { title: "New title", properties: { mood: "calm" } } },
    });
    expect((await tap(id)).success).toBe(true);
    expect(await statusOf(id)).toBe(ProposalStatus.APPROVED);
  });

  it("the read says so in advance: the SAME function", async () => {
    const id = await file();
    const row = (
      await q<Record<string, unknown>>(`select * from proposals where id=$1`, [
        id,
      ])
    ).rows[0]!;
    const proposal = {
      id,
      status: "pending",
      workspaceId: W,
      targetType: "entity",
      targetId: row.target_id,
      proposalType: "create",
      data: row.data,
      sessionId: null,
    } as OrdinaryProposalRow;
    const verdict = (g: KeyGrant | null) =>
      runWithGrant(g, () =>
        ordinaryApprovalVerdict({
          proposal,
          userId: PERSON,
          ctx: { agentUserId: null },
          roster: false,
        })
      );
    expect((await verdict(grantOf())).ok).toBe(true);
    expect(await verdict(grantOf(["entity.note.create"]))).toMatchObject({
      ok: false,
      why: "not_granted_here",
    });
    // A session (no grant) is not this lane.
    expect(await verdict(null)).toMatchObject({
      ok: false,
      why: "not_an_app_person",
    });
  });
});

describe("hostile: everything else opens the pod's confirm sheet", () => {
  it("an app a pod admin does not trust (or no longer: its document changed)", async () => {
    h.trusted = false;
    const id = await file();
    await opensSheet(tap(id), id);
  });

  it("the lapse rule itself: a changed document hash ends the trust", () => {
    const trust = [
      {
        clientId: CLIENT,
        documentSha256: "aaa",
        trustedBy: "x",
        trustedAt: "now",
      },
    ];
    expect(trustHolds(trust, CLIENT, "aaa")).toBe(true);
    expect(trustHolds(trust, CLIENT, "bbb")).toBe(false);
    expect(trustHolds(trust, CLIENT, null)).toBe(false);
  });

  it("a connection that is not this person's, or a Synap app's", async () => {
    h.app = { ...h.app!, ownerUserId: randomUUID() };
    const id = await file();
    await opensSheet(tap(id), id);
    h.app = {
      ...h.app!,
      ownerUserId: PERSON,
      oauthClientId: "https://content-studio.synap.live",
    };
    const id2 = await file();
    await opensSheet(tap(id2), id2);
  });

  it("an agent connection never approves (and an API key has no app)", async () => {
    const id = await file();
    await expect(tap(id, { agent: randomUUID() })).rejects.toThrow(
      /agent credential/i
    );
    expect(h.ran).toEqual([]);
    await opensSheet(tap(id, { grant: grantOf(undefined, [W], null) }), id);
    await opensSheet(tap(id, { grant: null }), id);
  });

  it("a space the connection was not granted", async () => {
    const id = await file({ workspaceId: W2 });
    await opensSheet(tap(id), id);
    const podWide = await file({ workspaceId: null });
    await opensSheet(tap(podWide), podWide);
  });

  it("the plain approve right does not open this lane", async () => {
    const id = await file();
    await opensSheet(tap(id, { grant: grantOf(["proposal.approve"]) }), id);
    await opensSheet(tap(id, { grant: grantOf(["proposal.*"]) }), id);
  });

  it("a stale revision is refused (CONFLICT) and nothing applies", async () => {
    const id = await file({ revisions: 1 });
    await expect(tap(id, { expectedRevision: 0 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.ran).toEqual([]);
    expect(await statusOf(id)).toBe(ProposalStatus.PENDING);
    // The revision the person saw goes through.
    expect((await tap(id, { expectedRevision: 1 })).success).toBe(true);
  });

  it("a mixed batch with one outward or acting step", async () => {
    for (const odd of [
      { op: "create_automation", name: "x" },
      { op: "create_skill", name: "x" },
      { op: "create_rule", name: "x" },
      {
        op: "create_relation",
        type: "visible_to",
        sourceRef: "a",
        targetRef: "b",
      },
      { op: "create_entity", profileSlug: "note", targetWorkspaceId: W2 },
      { op: "create_entity", profileSlug: "note", projectId: randomUUID() },
    ]) {
      const id = await file({
        data: {
          operations: [{ op: "create_entity", profileSlug: "note" }, odd],
        },
      });
      await opensSheet(tap(id), id);
    }
  });

  it.each([
    ["a delete", "entity", "delete"],
    ["a merge", "entity", "merge"],
    ["a purge", "entity", "purge"],
    ["a document delete", "document", "delete"],
    ["a grant to a person", "workspaceMember", "add"],
    ["a role", "role", "create"],
    ["an API key", "apiKey", "create"],
    ["an app's reach", "app", "connect"],
    ["a rule", "rule", "create"],
    ["an automation", "automation", "create"],
    ["a playbook", "playbook", "create"],
    ["a skill", "skill", "create"],
    ["a kind (schema)", "profile", "create"],
    ["a field (schema)", "property_def", "create"],
    ["a share", "share", "create"],
    ["a project", "project", "create"],
    ["a status move", "entity", "transition"],
    ["a message sent outside", "channel", "messaging.external.send"],
    ["a tool run", "capability", "capability.run"],
    ["a deploy", "focus_session", "dev.deploy_approval"],
    ["an unknown type", "entity", "frobnicate"],
    ["an unknown subject", "nothing_yet", "create"],
  ])("%s", async (_what, targetType, proposalType) => {
    const id = await file({ targetType, proposalType });
    await opensSheet(tap(id), id);
  });

  it("a plain record create that smuggles scope or a file is not ordinary", async () => {
    for (const extra of [
      { global: true },
      { sourceFile: { name: "a.pdf" } },
      { projectId: randomUUID() },
      { targetWorkspaceId: W2 },
      { resolvedWorkspaceId: W2 },
      { visibleTo: [randomUUID()] },
    ]) {
      const id = await file({
        data: { data: { profileSlug: "note", title: "x", ...extra } },
      });
      await opensSheet(tap(id), id);
    }
  });

  it("a create that could merge onto an existing record (strong identity) changes it beyond undo", async () => {
    const single = await file({
      data: {
        data: {
          profileSlug: "person",
          title: "Ada",
          properties: { email: "ada@example.com" },
        },
      },
    });
    await opensSheet(tap(single), single);
    const batch = await file({
      data: {
        operations: [
          {
            op: "create_entity",
            profileSlug: "person",
            properties: { phone: "+33 6 12 34 56 78" },
          },
        ],
      },
    });
    await opensSheet(tap(batch), batch);
    // The same person with no identity signal cannot merge: ordinary.
    const plain = await file({
      data: { data: { profileSlug: "person", title: "Ada", properties: {} } },
    });
    expect((await tap(plain)).success).toBe(true);
  });

  it("a request filed as the person (it asks a proof of presence)", async () => {
    const asPerson = await file({
      data: { asPerson: true, data: { profileSlug: "note", title: "x" } },
    });
    await opensSheet(tap(asPerson), asPerson);
  });

  it("an update that changes the kind or scope (not undoable)", async () => {
    const id = await file({
      proposalType: "update",
      data: { data: { profileSlug: "person", title: "x" } },
    });
    await opensSheet(tap(id), id);
  });

  it("someone else's proposal: the person may not decide it themselves", async () => {
    h.canReview = false;
    const id = await file();
    await opensSheet(tap(id), id);
  });

  it("a proposal already decided is never approved again", async () => {
    const id = await file();
    await tap(id);
    h.ran.length = 0;
    await expect(tap(id)).rejects.toMatchObject({
      cause: expect.objectContaining({ reasonCode: "OPEN_THE_SHEET" }),
    });
    expect(h.ran).toEqual([]);
  });

  it("is rate limited per person", async () => {
    const id = await file({ targetType: "entity", proposalType: "delete" });
    let last: unknown;
    for (let i = 0; i < 31; i++) {
      last = await tap(id).catch((e) => e);
    }
    expect(last).toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
});

const verdictOfRow = async (id: string) => {
  const r = (
    await q<Record<string, any>>(`select * from proposals where id=$1`, [id])
  ).rows[0]!;
  return runWithGrant(grantOf(), () =>
    ordinaryApprovalVerdict({
      proposal: {
        id,
        status: r.status,
        workspaceId: r.workspace_id,
        targetType: r.target_type,
        targetId: r.target_id,
        proposalType: r.proposal_type,
        data: r.data,
        sessionId: r.session_id,
        projectId: r.project_id,
        subjectUserId: r.subject_user_id,
      },
      userId: PERSON,
      ctx: { agentUserId: null },
      roster: false,
    })
  );
};

const NOT_ORDINARY = { ok: false, why: "not_ordinary" };

const create = (
  properties: Record<string, unknown>,
  more: Record<string, unknown> = {}
) => ({ data: { profileSlug: "person", title: "Ada", properties, ...more } });

const batch = (
  properties: Record<string, unknown> = {},
  beside: Record<string, unknown> = {}
) => ({
  operations: [
    { op: "create_entity", ref: "a", profileSlug: "person", properties },
  ],
  ...beside,
});

describe("what is judged is what the approval writes: property names", () => {
  it("names that are fields of the kind are ordinary, alone and in a batch", async () => {
    for (const data of [
      create({ city: "Bordeaux" }),
      batch({ city: "Bordeaux" }),
    ]) {
      expect((await verdictOfRow(await file({ data }))).ok).toBe(true);
    }
  });

  it.each([
    ["spelt close to a field", { Email: "ada@example.com" }],
    ["one letter from a field", { phon: "+33 6 12 34 56 78" }],
    ["no field of the kind", { shoeSize: "38" }],
  ])("a name %s opens the sheet", async (_what, properties) => {
    for (const data of [create(properties), batch(properties)]) {
      expect(await verdictOfRow(await file({ data }))).toEqual(NOT_ORDINARY);
    }
    const update = await file({
      proposalType: "update",
      targetId: await record("person"),
      data: { data: { properties } },
    });
    expect(await verdictOfRow(update)).toEqual(NOT_ORDINARY);
  });

  it("through the door: a near-miss name does not apply in a tap", async () => {
    const id = await file({ data: create({ Email: "ada@example.com" }) });
    await opensSheet(tap(id), id);
  });

  it("a create under an existing record's id, or a change under another id", async () => {
    const existing = await record("person");
    const onto = await file({
      targetId: existing,
      data: create({}, { id: existing }),
    });
    expect(await verdictOfRow(onto)).toEqual(NOT_ORDINARY);
    const elsewhere = await file({
      proposalType: "update",
      targetId: await record("person"),
      data: { data: { id: existing, title: "x" } },
    });
    expect(await verdictOfRow(elsewhere)).toEqual(NOT_ORDINARY);
  });
});

describe("what is judged is what the approval reads: beside the change", () => {
  /** The marks the filing doors write beside an ordinary change. */
  const marks = {
    requestId: "r",
    source: "capture",
    workspaceId: W,
    targetType: "entity",
    changeType: "create",
    summary: "Ada",
    reasoning: "Said in a meeting",
    correlationId: "c",
    requestedEventId: "e",
    authorshipMode: "agent",
    sessionSource: "derived",
    projectPlacement: "explicit",
    sourceDocumentIds: [],
    duplicateCheck: { status: "clear", subject: "Ada", candidates: [] },
  };
  const homes = (byWorkspace: Record<string, number>, byProject = {}) => ({
    podWide: 0,
    multiHome: false,
    byProject,
    byWorkspace,
  });

  it("a batch and a single change as the filing doors write them stay ordinary", async () => {
    const gate = batch(
      {},
      {
        ...marks,
        data: { ...batch(), source: "capture", sourceDocumentIds: [] },
      }
    );
    const graph = batch(
      {},
      {
        source: "agent",
        graphSource: "capture",
        bindings: [],
        homes: homes({ [W]: 1 }),
        idempotencyKey: "k",
        correlationId: "c",
        summary: "Ada",
      }
    );
    for (const data of [gate, graph, { ...marks, ...create({}) }]) {
      expect((await verdictOfRow(await file({ data }))).ok).toBe(true);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["a channel binding", { bindings: [{ externalChannelId: "1" }] }],
    ["a document to link", { sourceDocumentIds: [randomUUID()] }],
    ["an attached file", { sourceFile: { documentId: "d" } }],
    [
      "a duplicate check that did not run",
      { duplicateCheck: { status: "unavailable", candidates: [] } },
    ],
    ["a choice per item", { dispositions: { a: { status: "accept" } } }],
    ["an earlier attempt's record", { materialized: { entityIds: [] } }],
    ["an identity answer", { proposedIdentityResolutionByRef: { a: {} } }],
    [
      "a duplicate to look at",
      { duplicateCheck: { status: "possible", candidates: [{ id: "x" }] } },
    ],
    ["a home in another space", { homes: homes({ [W2]: 1 }) }],
    ["a home in a project", { homes: homes({ [W]: 1 }, { p: 1 }) }],
    ["a session's deliverable, by name", { expectedLabel: "The quote" }],
    ["a session's deliverable, by key", { expectedKey: "quote" }],
    ["a connection's sync", { connectionSync: { connectionId: "c" } }],
    ["another project", { projectId: randomUUID() }],
    ["a key nobody listed", { somethingNew: true }],
  ])("%s beside it opens the sheet", async (_what, beside) => {
    for (const data of [batch({}, beside), { ...create({}), ...beside }]) {
      expect(await verdictOfRow(await file({ data }))).toEqual(NOT_ORDINARY);
    }
  });

  it("a new record that would join a project opens the sheet, alone or in a batch", async () => {
    const project = randomUUID();
    const filed = randomUUID();
    const loose = randomUUID();
    await q(`insert into projects (id, user_id, name) values ($1,$2,'P')`, [
      project,
      PERSON,
    ]);
    for (const [id, projectId] of [
      [filed, project],
      [loose, null],
    ]) {
      await q(
        `insert into focus_sessions (id, user_id, title, goal, project_id) values ($1,$2,'s','g',$3)`,
        [id, PERSON, projectId]
      );
    }
    for (const data of [create({}), batch()]) {
      const asked = async (more: Parameters<typeof file>[0]) =>
        verdictOfRow(await file({ data, ...more }));
      expect(await asked({ projectId: project })).toEqual(NOT_ORDINARY);
      expect(await asked({ sessionId: filed })).toEqual(NOT_ORDINARY);
      // A session the pod guessed places a batch's records all the same.
      const guessed = { ...data, sessionSource: "derived" };
      expect(await asked({ sessionId: filed, data: guessed })).toEqual(
        NOT_ORDINARY
      );
      expect((await asked({ sessionId: loose })).ok).toBe(true);
    }
    // Changing a record files it nowhere.
    const update = await file({
      proposalType: "update",
      targetId: await record("note"),
      data: { data: { title: "New title" } },
      projectId: project,
    });
    expect((await verdictOfRow(update)).ok).toBe(true);
  });

  it("an op may name the request's own space, no other", async () => {
    const into = (targetWorkspaceId: string) => ({
      operations: [
        { op: "create_entity", profileSlug: "note", targetWorkspaceId },
      ],
    });
    expect((await verdictOfRow(await file({ data: into(W) }))).ok).toBe(true);
    expect(await verdictOfRow(await file({ data: into(W2) }))).toEqual(
      NOT_ORDINARY
    );
  });

  // An import has its own rule and its own cases (`ordinary-import`).
  it("a batch is ordinary under the named doors only", async () => {
    const plain = { data: batch() };
    expect(
      (
        await verdictOfRow(
          await file({ ...plain, proposalType: "capture.graph" })
        )
      ).ok
    ).toBe(true);
    for (const [targetType, proposalType] of [
      ["entity", "update"],
      ["playbook", "create"],
      ["nothing_yet", "create"],
    ]) {
      const id = await file({ ...plain, targetType, proposalType });
      expect(await verdictOfRow(id)).toEqual(NOT_ORDINARY);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["a file", { sourceFile: { documentId: "d" } }],
    ["a document to link", { sourceDocumentIds: [randomUUID()] }],
  ])("under a batch's request-shaped data: %s", async (_what, inner) => {
    const data = batch({}, { data: inner });
    expect(await verdictOfRow(await file({ data }))).toEqual(NOT_ORDINARY);
  });

  it("through the door: a batch with a channel binding does not apply in a tap", async () => {
    const id = await file({
      data: batch({}, { bindings: [{ externalChannelId: "1" }] }),
    });
    await opensSheet(tap(id), id);
  });
});

describe("a document the approval links is this capture's own raw", () => {
  const SESSION = randomUUID();
  /** The plan of {@link batch}, as `capture.execute` keys the raw it keeps. */
  const planKey = () =>
    capturePlanKey(
      [{ tempId: "a", profileSlug: "person", properties: {} }],
      []
    )!;

  /** A raw text as the capture door stores it, with what a case changes. */
  async function raw(
    over: {
      userId?: string;
      intake?: Record<string, unknown> | null;
      deletedAt?: Date;
    } = {}
  ): Promise<string> {
    const id = randomUUID();
    await (h.db as any).insert(documents).values({
      id,
      userId: over.userId ?? PERSON,
      title: "What was said",
      type: "markdown",
      metadata:
        over.intake === null
          ? {}
          : {
              intakeSource: {
                kind: "text",
                sessionId: SESSION,
                planKeys: [planKey()],
                ...over.intake,
              },
            },
      ...(over.deletedAt ? { deletedAt: over.deletedAt } : {}),
    });
    return id;
  }

  /** A batch filed in `session` for `subject`, as the capture door files one. */
  async function capture(
    ids: string[],
    over: { session?: string | null; subject?: string } = {}
  ): Promise<string> {
    const id = await file({
      data: batch(
        {},
        {
          sourceDocumentIds: ids,
          data: { ...batch(), sourceDocumentIds: ids },
        }
      ),
    });
    await q(
      `update proposals set session_id = $2, subject_user_id = $3 where id = $1`,
      [
        id,
        over.session === undefined ? SESSION : over.session,
        over.subject ?? PERSON,
      ]
    );
    return id;
  }

  it("this capture's raw: one tap", async () => {
    const decidedLater = `plan:2020-01-01:${planKey().split(":")[2]}`;
    const id = await capture([
      await raw(),
      await raw({ intake: { planKeys: [decidedLater] } }),
    ]);
    expect((await verdictOfRow(id)).ok).toBe(true);
  });

  it.each<[string, () => Promise<string>]>([
    ["the same person's other document", () => raw({ intake: null })],
    [
      "another capture's raw in the same session",
      () => raw({ intake: { planKeys: ["plan:2020-01-01:other"] } }),
    ],
    ["another session's", () => raw({ intake: { sessionId: randomUUID() } })],
    ["not a raw text", () => raw({ intake: { kind: "file" } })],
    ["another person's", () => raw({ userId: randomUUID() })],
    ["deleted", () => raw({ deletedAt: new Date() })],
    ["unknown to the pod", async () => randomUUID()],
    [
      "already the source of a record",
      async () => {
        const id = await raw();
        await (h.db as any).insert(links).values({
          fromType: "document",
          fromId: id,
          toType: "entity",
          toId: await record("note"),
          linkType: "produced",
        });
        return id;
      },
    ],
  ])("a document that is %s opens the sheet", async (_what, make) => {
    const id = await capture([await raw(), await make()]);
    expect(await verdictOfRow(id)).toEqual(NOT_ORDINARY);
  });

  it("a request in no session, or for another person, links none", async () => {
    for (const over of [{ session: null }, { subject: randomUUID() }]) {
      const id = await capture([await raw()], over);
      expect(await verdictOfRow(id)).toEqual(NOT_ORDINARY);
    }
  });
});

describe("the kind is the one filed, by its slug", () => {
  it("a create that names its kind another way opens the sheet", async () => {
    const data = create({ city: "Bordeaux" }, { profileSlug: kindIds.person });
    expect(await verdictOfRow(await file({ data }))).toEqual(NOT_ORDINARY);
  });
});

describe("the shape rule, on its own", () => {
  const row = (over: Partial<OrdinaryProposalRow>): OrdinaryProposalRow => ({
    id: randomUUID(),
    status: "pending",
    workspaceId: W,
    targetType: "entity",
    targetId: randomUUID(),
    proposalType: "create",
    data: { data: { profileSlug: "note", title: "x" } },
    sessionId: null,
    ...over,
  });

  it("accepts ordinary creates and updates of records and documents, and batches of plain creates", () => {
    expect(isOrdinaryShape(row({}))).toBe(true);
    expect(isOrdinaryShape(row({ proposalType: "update" }))).toBe(true);
    expect(
      isOrdinaryShape(
        row({
          targetType: "document",
          proposalType: "update",
          data: { data: { documentId: "d", ops: [] } },
        })
      )
    ).toBe(true);
    expect(
      isOrdinaryShape(
        row({
          data: {
            operations: [
              {
                op: "create_entity",
                ref: "a",
                profileSlug: "note",
                title: "x",
              },
            ],
          },
        })
      )
    ).toBe(true);
  });

  it("refuses a payload with no body, and a batch too large for one tap", () => {
    expect(isOrdinaryShape(row({ data: null }))).toBe(false);
    expect(
      isOrdinaryShape(
        row({
          data: {
            operations: Array.from({ length: 26 }, () => ({
              op: "create_entity",
              profileSlug: "note",
            })),
          },
        })
      )
    ).toBe(false);
  });
});

describe("what a pod admin turned off for this app opens the sheet", () => {
  const verdict = async (id: string) => {
    const row = (
      await q<Record<string, unknown>>(`select * from proposals where id=$1`, [
        id,
      ])
    ).rows[0]!;
    return runWithGrant(grantOf(), () =>
      ordinaryApprovalVerdict({
        proposal: {
          id,
          status: "pending",
          workspaceId: W,
          targetType: row.target_type,
          targetId: row.target_id,
          proposalType: row.proposal_type,
          data: row.data,
          sessionId: null,
        } as OrdinaryProposalRow,
        userId: PERSON,
        ctx: { agentUserId: null },
        roster: false,
      })
    );
  };
  const aRecord = () => file();
  const aDocument = () =>
    file({
      targetType: "document",
      data: { data: { title: "A page", content: "Text" } },
    });

  it("changes turned off: no record and no document, whatever else is on", async () => {
    for (const make of [aRecord, aDocument]) {
      const id = await make();
      expect((await verdict(id)).ok).toBe(true);
      h.decides = ["followups", "imports"];
      expect(await verdict(id)).toEqual({ ok: false, why: "turned_off_here" });
      await opensSheet(tap(id), id);
      h.decides = ["changes"];
      expect((await verdict(id)).ok).toBe(true);
    }
  });

  it("adding several records at once follows the imports choice, one record the changes one", async () => {
    const adding = (n: number) =>
      file({
        data: {
          operations: Array.from({ length: n }, (_, i) => ({
            op: "create_entity",
            ref: `r${i}`,
            profileSlug: "note",
            title: `Note ${i}`,
          })),
        },
      });
    const [one, several] = [await adding(1), await adding(3)];
    h.decides = ["changes"];
    expect((await verdict(one)).ok).toBe(true);
    expect(await verdict(several)).toEqual({
      ok: false,
      why: "turned_off_here",
    });
    h.decides = ["imports"];
    expect(await verdict(one)).toEqual({ ok: false, why: "turned_off_here" });
    expect((await verdict(several)).ok).toBe(true);
  });

  it("everything turned off: nothing is decided here", async () => {
    h.decides = [];
    const id = await aRecord();
    await expect(tap(id)).rejects.toMatchObject({
      cause: { reasonCode: "OPEN_THE_SHEET", why: "turned_off_here" },
    });
    expect(h.ran).toEqual([]);
  });

  it("a deletion and a message keep the sheet, whatever the choice holds", async () => {
    h.decides = ["changes", "followups", "imports", "sends", "deletions"];
    for (const [targetType, proposalType, data] of [
      ["entity", "delete", {}],
      ["document", "delete", {}],
      ["entity", "delete_pack", {}],
      ["channel", "messaging.external.send", { body: "Hello" }],
      ["capability", "capability.run", { skillId: randomUUID() }],
    ] as const) {
      const id = await file({ targetType, proposalType, data });
      expect(await verdict(id), proposalType).toMatchObject({ ok: false });
      await opensSheet(tap(id), id);
    }
  });

  it("the stored choice: absent or unreadable is the default, and nothing opens more", () => {
    const byDefault = ["changes", "followups", "imports"];
    for (const stored of [undefined, null, "sends", { sends: true }, 1]) {
      expect(resolveAppDecides(stored)).toEqual(byDefault);
    }
    expect(resolveAppDecides([])).toEqual([]);
    expect(resolveAppDecides(["all", "*", null, ["changes"]])).toEqual([]);
    expect(
      resolveAppDecides(["deletions", "imports", "sends", "imports"])
    ).toEqual(["imports"]);
  });
});

describe("the pass cannot be forged", () => {
  it("only an issued pass, for its own proposal, holds", () => {
    const id = randomUUID();
    const pass = issueOrdinaryPass({
      proposalId: id,
      clientId: CLIENT,
      appName: "Menteo",
    });
    expect(ordinaryPassHolds(pass, id)).toBe(true);
    expect(ordinaryPassHolds(pass, randomUUID())).toBe(false);
    expect(
      ordinaryPassHolds(
        { proposalId: id, clientId: CLIENT, appName: "Menteo" },
        id
      )
    ).toBe(false);
    expect(ordinaryPassHolds(undefined, id)).toBe(false);
  });
});
