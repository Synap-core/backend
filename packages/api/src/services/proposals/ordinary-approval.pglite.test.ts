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
 *  - `loadPersonTokenApp` / `podAppTrusted` (routers/oauth/app-client.ts): the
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
  podAppTrusted: async () => h.trusted,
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
import { ProposalStatus } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { approveOrdinaryInApp } from "../../routers/proposals/approve-in-app.js";
import { registerProposalExecutor } from "../../routers/proposals/execution-registry.js";
import {
  planProposalRevert,
  revertableForRow,
} from "../../routers/proposals/revert.js";
import { trustHolds } from "../pod-app-policy.js";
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
      randomUUID(),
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

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 60_000);

beforeEach(async () => {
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
      data: { data: { title: "New title", properties: { a: 1 } } },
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

describe("where approving it files its records", () => {
  const reads = grantOf(["proposal.approve_ordinary", "project.read"]);
  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb)`,
      [W, randomUUID()]
    );
  });
  beforeEach(async () => {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), W, PERSON]
    );
  });
  const project = async () => {
    const id = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Offsite')`,
      [id, PERSON, W]
    );
    return id;
  };
  const session = async (projectId: string | null) => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, title, goal) values ($1, $2, $3, $4, 'Plan', 'Plan')`,
      [id, PERSON, W, projectId]
    );
    return id;
  };

  it("a project it names, or its session's: opened on the pod's page", async () => {
    const id = await file({ projectId: await project() });
    await opensSheet(tap(id, { grant: reads }), id);
    const ofSession = await file({ sessionId: await session(await project()) });
    await opensSheet(tap(ofSession, { grant: reads }), ofSession);
  });

  it("could not be checked: opened on the pod's page", async () => {
    const id = await file({ sessionId: await session(null) });
    await q(`alter table focus_sessions rename to focus_sessions_away`);
    try {
      await opensSheet(tap(id, { grant: reads }), id);
    } finally {
      await q(`alter table focus_sessions_away rename to focus_sessions`);
    }
  });

  it("no project: still approved by the tap", async () => {
    const id = await file({ sessionId: await session(null) });
    expect((await tap(id, { grant: reads })).success).toBe(true);
    expect(h.ran).toEqual([id]);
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
