/**
 * A REQUEST IN NO SPACE is listed to the people who may open its page, and to
 * nobody else: a pod admin, who made it, who it was made for, and the person
 * of the agent that made it. One rule, written in SQL for the lists
 * (`unplacedRequestVisibleWhere`) and in code for the page
 * (`assertProposalVisibleTo`); the first test holds the two together.
 *
 * A request in no space about records only their owner reads is that
 * person's alone (`own-records.ts`): a pod admin neither reads nor decides it.
 *
 * Real, on PGlite: both rules, `proposals.list` / `groups` / `get`, the Hub's
 * list with its total, the agents' tool's own read, the filing door, the
 * review ladder and the apply door (the record write itself is a probe that
 * records whom it runs as).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  opening: undefined as Promise<{ db: unknown; client: unknown }> | undefined,
}));
vi.mock("@synap/database", async (importOriginal) => {
  // First: reading the package may ask for this mock again; the database is
  // opened once, whichever call comes first.
  const actual = await importOriginal<Record<string, unknown>>();
  holder.opening ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const schema = await import("@synap/database/schema");
    const client = new PGlite();
    return { db: drizzle(client, { schema }), client };
  })();
  const { db, client } = await holder.opening;
  holder.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    pglite: client,
    // The event log appends through the raw client: this suite's database.
    sql: {
      unsafe: async (text: string, params: unknown[] = []) =>
        (
          await (
            client as {
              query: (t: string, p: unknown[]) => Promise<{ rows: unknown[] }>;
            }
          ).query(text, params)
        ).rows,
    },
  };
});

import * as database from "@synap/database";
import { and, db, eq, events, inArray, proposals } from "@synap/database";
import { eventVisibleWhere } from "../../../access/event-visibility.js";
import { readSessionRoom } from "../../../services/focus-sessions/session-room-read.js";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  listCreatedProposals,
  mergeProposalRevision,
} from "../../../services/proposals/proposals-service.js";
import {
  assertProposalVisibleTo,
  visibleProposalIds,
} from "../../../utils/proposal-visibility.js";
import { proposalsRouter as hubProposals } from "../../hub-protocol/proposals.js";
import { proposalsRouter } from "../../proposals.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { proposalUserFloor } from "../scope-conditions.js";
import { createPendingProposal } from "../../../utils/permission-check.js";
import {
  assertCanReviewProposal,
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
} from "../review-authority.js";
import { SEVERAL_PEOPLE } from "@synap/database";
import {
  SEVERAL_PEOPLES_OWN,
  waitsForAccountOwner,
} from "../../../services/proposals/waits-for-account-owner.js";
import { assertMayDecidePersonalRequest } from "../../../utils/proposal-visibility.js";
import { completeProposalApproval } from "../apply-approval.js";
import { registerProposalExecutor } from "../execution-registry.js";
import { settlePersonalRequests } from "../../../services/proposals/settle-personal-requests.js";
import { insertPendingProposal, registerRequestReader } from "@synap/database";
import { personWhoseAccountRequestUses } from "../../../services/proposals/request-account.js";
import { personWhoseOwnRecordsRequestTouches } from "../../../services/proposals/own-records.js";
import { leaveUnreadableRequestsUnnamed } from "../../../services/proposals/record-gate.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const ADMIN = randomUUID();
/** Made the requests, alone or through their agent. */
const ANA = randomUUID();
const ANAS_AGENT = randomUUID();
/** Another member of the pod, who shares a space with Ana. */
const BEN = randomUUID();
/** Invited to one project of Ana's, a member of nothing. */
const GUEST = randomUUID();
const PEOPLE = { ADMIN, ANA, BEN, GUEST };

const [SHARED, POD_ADMIN] = [randomUUID(), randomUUID()];
const WORDS = "Raise Ben's rent in March";
/** One item of an update pack, as the gate stores it (`UpdatePackItem`). */
const packItem = (id: string, title: string) => ({
  ref: id,
  id,
  subject: { kind: "note", name: null },
  patch: { title },
  before: { title: null },
});

/** Requests in no space, each naming its person in one way only. */
const UNPLACED = {
  "named as its source": { sourceId: ANA },
  "filed by her": { createdBy: ANA },
  "made for her": { subject: ANA },
  "made by her agent": { agent: ANAS_AGENT },
  "filed by her agent": { createdBy: ANAS_AGENT },
  "made for nobody": {},
} satisfies Record<
  string,
  { sourceId?: string; createdBy?: string; agent?: string; subject?: string }
>;
const idOf = new Map(Object.keys(UNPLACED).map((k) => [k, randomUUID()]));
const unplacedIds = [...idOf.values()];
const FOR_NOBODY = idOf.get("made for nobody")!;
const IN_SHARED = randomUUID();

async function request(
  id: string,
  space: string | null,
  by: {
    sourceId?: string;
    createdBy?: string;
    agent?: string;
    subject?: string;
  }
) {
  await q(
    `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
     values ($1,$2,'pending','create','entity',$3,$4::jsonb,$5,$6,$7)`,
    [
      id,
      space,
      randomUUID(),
      JSON.stringify({
        changeType: "create",
        ...(by.sourceId ? { sourceId: by.sourceId } : {}),
        data: { title: WORDS, profileSlug: "note" },
        // Read at filing: a record others will read, so nobody's alone
        // (`own-records.ts`); the rule of a request in no space is what
        // these cases hold.
        actsWithAccountOf: null,
      }),
      by.createdBy ?? null,
      by.agent ?? null,
      by.subject ?? null,
    ]
  );
}

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  // A project moved into a space is linked to it (one active edge).
  await client.exec(linksUniqueEdgeDdl());
  for (const id of Object.values(PEOPLE)) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
    if (id !== GUEST)
      await q(
        `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
        [randomUUID(), id]
      );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [ANAS_AGENT, `${ANAS_AGENT}@x.test`, ANA]
  );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1,'Shared',$3,null), ($2,'Pod admin',$4,'pod-admin')`,
    [SHARED, POD_ADMIN, ANA, ADMIN]
  );
  for (const [space, user, role] of [
    [SHARED, ANA, "owner"],
    [SHARED, BEN, "editor"],
    [POD_ADMIN, ADMIN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
    [randomUUID(), randomUUID(), GUEST]
  );
  // The kind the new records are made as: a request the pod could not apply
  // (no such kind) is refused at filing.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb,null)`
  );
  for (const [name, by] of Object.entries(UNPLACED))
    await request(idOf.get(name)!, null, by);
  await request(IN_SHARED, SHARED, { sourceId: ANA, createdBy: ANA });
});

const as = (userId: string) =>
  proposalsRouter.createCaller({ db, authenticated: true, userId } as never);

/** What each door shows `userId`, whole. */
const doors: Record<string, (userId: string) => Promise<unknown>> = {
  "the list": (userId) =>
    as(userId).list({ status: "all", detail: "full" } as never),
  "the list of what is in no space": (userId) =>
    as(userId).list({
      status: "all",
      detail: "full",
      workspaceId: null,
    } as never),
  "the groups": (userId) => as(userId).groups({} as never),
  "the groups of what is in no space": (userId) =>
    as(userId).groups({ workspaceId: null } as never),
  "the Hub's list": (userId) => hubList(userId),
  "the agents' tool": (userId) =>
    listCreatedProposals({ createdBy: userId, status: "all", limit: 50 }),
};
const hubList = (userId: string) =>
  hubProposals
    .createCaller({
      db,
      authenticated: true,
      userId,
      scopes: ["hub-protocol.read"],
      apiKeyId: randomUUID(),
    } as never)
    .listProposals({ userId, status: "all" } as never) as Promise<{
    total: number;
  }>;

describe("a request in no space", () => {
  it("is listed to exactly the people who may open its page", async () => {
    const seen: Record<string, number> = {};
    for (const [person, userId] of Object.entries(PEOPLE)) {
      const listed = new Set(
        (
          await db
            .select({ id: proposals.id })
            .from(proposals)
            .where(
              and(inArray(proposals.id, unplacedIds), proposalUserFloor(userId))
            )
        ).map((r) => r.id)
      );
      const batch = await visibleProposalIds(unplacedIds, userId);
      for (const [name, id] of idOf) {
        const opens = await assertProposalVisibleTo(id, userId).then(
          () => true,
          () => false
        );
        expect(listed.has(id), `${person}: ${name}, listed`).toBe(opens);
        expect(batch.has(id), `${person}: ${name}, batch`).toBe(opens);
      }
      seen[person] = listed.size;
    }
    expect(seen).toEqual({
      ADMIN: unplacedIds.length,
      ANA: unplacedIds.length - 1,
      BEN: 0,
      GUEST: 0,
    });
  });

  it("is read by the same rule through the access layer, with no lens and with only what is in no space", async () => {
    for (const [person, userId] of Object.entries(PEOPLE)) {
      const opens = await visibleProposalIds(unplacedIds, userId);
      const access = AccessContext.operator({ userId });
      for (const reader of [access, access.withLens(null)]) {
        const rows = await db
          .select({ id: proposals.id })
          .from(proposals)
          .where(
            and(
              inArray(proposals.id, unplacedIds),
              scopedDb(reader).predicate(proposals)
            )
          );
        expect(new Set(rows.map((r) => r.id)), person).toEqual(opens);
      }
    }
  });

  it.each(Object.keys(doors))(
    "%s keeps it from another member and from a guest, and shows it to its person",
    async (door) => {
      const show = async (userId: string) =>
        JSON.stringify(await doors[door]!(userId));
      const noahsThing = await show(ANA);
      expect(unplacedIds.some((id) => noahsThing.includes(id))).toBe(true);
      expect(noahsThing).not.toContain(FOR_NOBODY);
      for (const other of [BEN, GUEST]) {
        const seen = await show(other);
        for (const id of unplacedIds) expect(seen).not.toContain(id);
      }
    }
  );

  it("is not counted for them either; one in a space they share still is", async () => {
    expect((await hubList(ANA)).total).toBe(unplacedIds.length);
    expect((await hubList(BEN)).total).toBe(1);
    expect((await hubList(GUEST)).total).toBe(0);
    expect(JSON.stringify(await doors["the list"]!(BEN))).toContain(IN_SHARED);
  });

  it("that only names a person's session is not shown to them for it", async () => {
    const [id, session] = [randomUUID(), randomUUID()];
    await q(
      `insert into focus_sessions (id, user_id, goal, status) values ($1,$2,'Rent','active')`,
      [session, ANA]
    );
    await request(id, null, {});
    await q(`update proposals set session_id = $1 where id = $2`, [
      session,
      id,
    ]);
    expect(await visibleProposalIds([id], ANA)).toEqual(new Set());
    await expect(assertProposalVisibleTo(id, ANA)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(JSON.stringify(await doors["the list"]!(ANA))).not.toContain(id);
    expect(await visibleProposalIds([id], ADMIN)).toEqual(new Set([id]));
  });

  // The list shows a person the requests they made, wherever they lie; the
  // page agrees (`admittedBeyondSeat`). What they may not read in it is left
  // out by the read that shows it (record-request-gate.pglite.test.ts).
  it("in a space, its maker sees its page as in the list, without a seat; nobody else does", async () => {
    const [space, id] = [randomUUID(), randomUUID()];
    await q(
      `insert into workspaces (id, name, owner_id) values ($1,'Ben alone',$2)`,
      [space, BEN]
    );
    await request(id, space, { sourceId: ANA, createdBy: ANA, subject: ANA });
    expect(JSON.stringify(await doors["the list"]!(ANA))).toContain(id);
    await expect(assertProposalVisibleTo(id, ANA)).resolves.toBeUndefined();
    expect(await visibleProposalIds([id], ANA)).toEqual(new Set([id]));
    expect(JSON.stringify(await doors["the list"]!(GUEST))).not.toContain(id);
    await expect(assertProposalVisibleTo(id, GUEST)).rejects.toThrow(
      "Editor or higher role required"
    );
    expect(await visibleProposalIds([id], GUEST)).toEqual(new Set());
  });
});

describe("a request in no space about records only their owner reads", () => {
  const BENS_AGENT = randomUUID();
  const BENS_RECORD = randomUUID();
  /** Whom the record write ran as, per request. */
  const ranAs = new Map<string, string>();

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [BENS_AGENT, `${BENS_AGENT}@x.test`, BEN]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Ben alone','{}'::jsonb)`,
      [BENS_RECORD, BEN]
    );
    // The record writes run as the approver (`executors/entity.ts`): a probe
    // records whom, in place of the write.
    for (const key of ["entity/create", "entity/update"] as const) {
      registerProposalExecutor({
        key,
        async execute({ proposal, userId }) {
          ranAs.set(proposal.id, userId);
          return { success: true };
        },
      });
    }
  });

  const fileByBensAgent = async (over: {
    targetType?: string;
    proposalType: string;
    targetId?: string;
    data: Record<string, unknown>;
  }) => {
    let row: typeof proposals.$inferSelect | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        {
          userId: BEN,
          agentUserId: BENS_AGENT,
          workspaceId: null,
          targetType: over.targetType ?? "entity",
          targetId: over.targetId ?? randomUUID(),
          proposalType: over.proposalType,
          data: over.data,
        },
        tx as Parameters<typeof createPendingProposal>[1]
      )) as typeof proposals.$inferSelect;
    });
    return row!;
  };
  const sees = async (userId: string, id: string) => ({
    listed: JSON.stringify(await doors["the list"]!(userId)).includes(id),
    batch: (await visibleProposalIds([id], userId)).has(id),
    page: await assertProposalVisibleTo(id, userId).then(
      () => true,
      () => false
    ),
  });
  const decides = async (userId: string, row: typeof proposals.$inferSelect) =>
    (
      await resolveViewerReviewVerdicts({ userId, roster: true, rows: [row] })
    ).get(row.id)?.viewerCanReview;
  const approveAs = (userId: string, row: typeof proposals.$inferSelect) =>
    completeProposalApproval(
      {
        proposal: row,
        userId,
        input: { proposalId: row.id },
        ctx: { db, authenticated: true, userId } as never,
      } as never,
      null
    );

  it.each([
    [
      "a new record",
      {
        proposalType: "create",
        data: {
          changeType: "create",
          data: { title: WORDS, profileSlug: "note" },
        },
      },
    ],
    [
      "a change to his private record",
      {
        proposalType: "update",
        targetId: BENS_RECORD,
        data: { changeType: "update", data: { id: BENS_RECORD, title: WORDS } },
      },
    ],
    [
      "a capture graph",
      {
        proposalType: "capture.graph",
        data: {
          operations: [
            {
              op: "create_entity",
              ref: "a",
              title: WORDS,
              profileSlug: "note",
            },
          ],
        },
      },
    ],
  ])(
    "%s is his alone: the pod admin neither sees nor decides it; he does, and it runs as him",
    async (_name, over) => {
      const row = await fileByBensAgent(over);
      expect((row.data as Record<string, unknown>).actsWithAccountOf).toBe(BEN);
      expect(await sees(ADMIN, row.id)).toEqual({
        listed: false,
        batch: false,
        page: false,
      });
      expect(await decides(ADMIN, row)).toBe(false);
      await expect(approveAs(ADMIN, row)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await sees(BEN, row.id)).toEqual({
        listed: true,
        batch: true,
        page: true,
      });
      expect(await decides(BEN, row)).toBe(true);
      if (over.proposalType !== "capture.graph") {
        await approveAs(BEN, row);
        expect(ranAs.get(row.id)).toBe(BEN);
      }
    }
  );

  it("a record filed for a space, read by others there, and a kind stay the pod admin's to see and decide", async () => {
    const forASpace = await fileByBensAgent({
      proposalType: "create",
      data: {
        changeType: "create",
        data: { title: WORDS, profileSlug: "note", homeWorkspaceId: SHARED },
      },
    });
    expect(
      (forASpace.data as Record<string, unknown>).actsWithAccountOf
    ).toBeNull();
    const kind = await fileByBensAgent({
      targetType: "profile",
      proposalType: "create",
      data: { changeType: "create", data: { slug: "lease", name: "Lease" } },
    });
    for (const row of [forASpace, kind]) {
      expect((await sees(ADMIN, row.id)).page, row.targetType).toBe(true);
      expect(await decides(ADMIN, row), row.targetType).toBe(true);
    }
  });

  it("one with no reading is his alone until it is read", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
       values ($1,null,'pending','update','entity',$2,$3::jsonb,$4,$4,$5)`,
      [
        id,
        BENS_RECORD,
        JSON.stringify({ changeType: "update", data: { id: BENS_RECORD } }),
        BENS_AGENT,
        BEN,
      ]
    );
    expect(await visibleProposalIds([id], ADMIN)).toEqual(new Set());
    expect(JSON.stringify(await doors["the list"]!(ADMIN))).not.toContain(id);
    expect(await visibleProposalIds([id], BEN)).toEqual(new Set([id]));
  });

  const ANAS_RECORD = randomUUID();
  const ANAS_SHARED_RECORD = randomUUID();
  const LONE_AGENT = randomUUID();
  const SECRET = "Lease terms for the flat";
  const refusesAs = async (
    userId: string,
    row: typeof proposals.$inferSelect
  ) => {
    await assertMayDecidePersonalRequest(row, userId, "refuse");
    await assertCanReviewProposal({
      proposal: row as never,
      userId,
      action: "reject",
      act: "refuse",
      roster: true,
    });
  };

  it.each([
    [
      "a move into her space",
      "entity",
      "update",
      () => ({
        changeType: "update",
        data: { id: BENS_RECORD, toWorkspaceId: SHARED },
      }),
    ],
    [
      "a merge with one of her records in her space",
      "entity",
      "merge",
      () => ({
        changeType: "merge",
        data: { winnerId: ANAS_SHARED_RECORD, loserId: BENS_RECORD },
      }),
    ],
    [
      "a link into her project",
      "link",
      "create",
      () => ({
        changeType: "create",
        data: { sourceEntityId: BENS_RECORD, targetEntityId: randomUUID() },
      }),
    ],
  ])(
    "%s, filed in her space, is the space's gates': she sees that it waits, never what his record says, and neither she nor the pod admin decides it",
    async (_name, targetType, proposalType, data) => {
      await q(
        `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'note','Ana in Shared','{}'::jsonb) on conflict do nothing`,
        [ANAS_SHARED_RECORD, ANA, SHARED]
      );
      let row: typeof proposals.$inferSelect | undefined;
      await db.transaction(async (tx) => {
        row = (await createPendingProposal(
          {
            userId: BEN,
            agentUserId: BENS_AGENT,
            workspaceId: SHARED,
            targetType,
            targetId: BENS_RECORD,
            proposalType,
            data: data(),
          },
          tx as Parameters<typeof createPendingProposal>[1]
        )) as typeof proposals.$inferSelect;
      });
      // In a space the record gate judges it: no reading of whose it is.
      expect(
        (row!.data as Record<string, unknown>).actsWithAccountOf,
        JSON.stringify({ targetType, proposalType, data: row!.data })
      ).toBeUndefined();
      for (const other of [ANA, ADMIN]) {
        expect(await decides(other, row!), other).toBe(false);
        const { items } = (await doors["the list"]!(other)) as {
          items: Array<{ id: string }>;
        };
        const listed = items.filter((item) => item.id === row!.id);
        expect(JSON.stringify(listed), other).not.toContain("Ben alone");
        if ((await sees(other, row!.id)).page) {
          expect(
            JSON.stringify(
              await as(other).get({ proposalId: row!.id } as never)
            ),
            other
          ).not.toContain("Ben alone");
        }
      }
      // Its space's owner sees that it waits.
      expect((await sees(ANA, row!.id)).page).toBe(true);
      expect((await sees(BEN, row!.id)).page).toBe(true);
      expect(await decides(BEN, row!)).toBe(true);
    }
  );

  const fileInShared = async (over: {
    targetType: string;
    proposalType: string;
    targetId: string;
    data: Record<string, unknown>;
  }) => {
    let row: typeof proposals.$inferSelect | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        {
          userId: BEN,
          agentUserId: BENS_AGENT,
          workspaceId: SHARED,
          ...over,
        },
        tx as Parameters<typeof createPendingProposal>[1]
      )) as typeof proposals.$inferSelect;
    });
    return row!;
  };
  const stampOf = (row: typeof proposals.$inferSelect) =>
    (row.data as Record<string, unknown>).actsWithAccountOf;

  it("asked for in a session others are in, one about his private record in no space is in neither its room nor its lines for them; filed in a space, it is there in neutral words", async () => {
    const [room, session, SPACE_RECORD] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await q(
      `insert into channels (id, user_id, workspace_id, title, context_object_type, context_object_id) values ($1,$2,$3,'Room','focus_session',$4)`,
      [room, ANA, SHARED, session]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id) values ($1,$2,$3,'Work','active',$4)`,
      [session, ANA, SHARED, room]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'note','In Shared','{}'::jsonb)`,
      [SPACE_RECORD, ANA, SHARED]
    );
    const ask = async (targetId: string, space: string | null) => {
      const change = {
        targetType: "entity",
        proposalType: "update",
        targetId,
        data: { changeType: "update", data: { id: targetId, title: WORDS } },
      };
      const row = space
        ? await fileInShared(change)
        : await fileByBensAgent(change);
      const [line, correlation] = [randomUUID(), randomUUID()];
      await q(
        `update proposals set session_id = $2, correlation_id = $3, requested_event_id = $4 where id = $1`,
        [row.id, session, correlation, line]
      );
      await q(
        `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp, correlation_id)
         values ($1,'entity.update.requested',$2,'entity','{}'::jsonb,$3,$4,'api',now(),$5)`,
        [line, targetId, BEN, SHARED, correlation]
      );
      const reads = async (userId: string) =>
        (
          await db
            .select({ id: events.id })
            .from(events)
            .where(
              and(
                eq(events.id, line),
                eventVisibleWhere({ userId, roster: true })
              )
            )
        ).length === 1;
      const seenInRoom = JSON.stringify(
        await readSessionRoom({ userId: ANA, roster: true }, room)
      );
      return {
        inRoom: seenInRoom.includes(row.id),
        wordsInRoom: seenInRoom.includes(WORDS),
        lineToAna: await reads(ANA),
        lineToBen: await reads(BEN),
        pageToBen: (await sees(BEN, row.id)).page,
      };
    };
    expect(await ask(BENS_RECORD, null)).toEqual({
      inRoom: false,
      wordsInRoom: false,
      lineToAna: false,
      lineToBen: true,
      pageToBen: true,
    });
    // Filed in the space: the space's record gate. Its people see that it
    // waits, never what it says of a record they may not open.
    expect(await ask(BENS_RECORD, SHARED)).toEqual({
      inRoom: true,
      wordsInRoom: false,
      lineToAna: true,
      lineToBen: true,
      pageToBen: true,
    });
    // The space's own record: its people read both.
    expect(await ask(SPACE_RECORD, SHARED)).toEqual({
      inRoom: true,
      wordsInRoom: true,
      lineToAna: true,
      lineToBen: true,
      pageToBen: true,
    });
  });

  it("a plan operation the configuration list does not name is a record's, never nobody's", async () => {
    const row = await fileByBensAgent({
      proposalType: "capture.graph",
      data: {
        operations: [
          { op: "define_kind", ref: "k", slug: "lease" },
          { op: "attach_role", ref: "r", entityId: BENS_RECORD },
        ],
      },
    });
    expect(stampOf(row)).toBe(BEN);
    expect((await sees(ADMIN, row.id)).batch).toBe(false);
  });

  it("filed in her space, an edit of his private document and a pack about a record that is gone are the space's gates': seen, never their words; an edit of the space's own document stays the space's", async () => {
    const [HIS_DOC, SPACE_DOC] = [randomUUID(), randomUUID()];
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,null,'His notes','markdown'), ($3,$4,$5,'Shared notes','markdown')`,
      [HIS_DOC, BEN, SPACE_DOC, ANA, SHARED]
    );
    const hisDoc = await fileInShared({
      targetType: "document",
      proposalType: "update",
      targetId: HIS_DOC,
      data: { changeType: "update", data: { id: HIS_DOC, title: WORDS } },
    });
    const unreadable = await fileInShared({
      targetType: "entity",
      proposalType: "update_pack",
      targetId: randomUUID(),
      // As the gate stores an update pack (`UpdatePackData`).
      data: {
        changeType: "update_pack",
        data: {
          schema: 1,
          batchId: randomUUID(),
          items: [packItem(randomUUID(), WORDS)],
        },
      },
    });
    expect(stampOf(hisDoc)).toBeUndefined();
    expect((await sees(ANA, hisDoc.id)).page).toBe(true);
    expect(
      JSON.stringify(await as(ANA).get({ proposalId: hisDoc.id } as never))
    ).not.toContain(WORDS);
    // A record the space's gate judges: no reading; seen, never its words,
    // and nobody decides what nobody can be shown.
    expect(stampOf(unreadable)).toBeUndefined();
    expect((await sees(ANA, unreadable.id)).page).toBe(true);
    expect(
      JSON.stringify(await as(ANA).get({ proposalId: unreadable.id } as never))
    ).not.toContain(WORDS);
    expect(await decides(ANA, unreadable)).toBe(false);
    const spaceDoc = await fileInShared({
      targetType: "document",
      proposalType: "update",
      targetId: SPACE_DOC,
      data: { changeType: "update", data: { id: SPACE_DOC, title: WORDS } },
    });
    expect(stampOf(spaceDoc)).toBeNull();
    expect((await sees(ANA, spaceDoc.id)).page).toBe(true);
    expect(await decides(ANA, spaceDoc)).toBe(true);
  });

  // What enters a space is a writer's act there: the person whose own thing a
  // request brings into a space decides it only with a writer's seat in it.
  // A project request moves its project (`homeWorkspaceId`); a view's
  // replaces its content, applied where it is kept. A document in a space is
  // the space's floors' (`document-edit-text-floor.pglite.test.ts`).
  const NOAH = randomUUID();
  const ownThing = async (
    kind: "document" | "project" | "view",
    owner: string
  ) => {
    const id = randomUUID();
    await q(
      kind === "document"
        ? `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,null,'Own','markdown')`
        : kind === "project"
          ? `insert into projects (id, user_id, workspace_id, name) values ($1,$2,null,'Own')`
          : `insert into views (id, user_id, workspace_id, name, type, category) values ($1,$2,null,'Own','table','custom')`,
      [id, owner]
    );
    return id;
  };
  const addNoah = async () => {
    await q(
      `insert into users (id, email, user_type) values ($1,$2,'human') on conflict do nothing`,
      [NOAH, `${NOAH}@x.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) select $1,$2,'member' where not exists (select 1 from pod_members where user_id = $2)`,
      [randomUUID(), NOAH]
    );
  };
  const approvedBy = (owner: string, id: string) =>
    as(owner)
      .approve({ proposalId: id } as never)
      .then(
        () => "approved",
        (err: { code?: string }) => err.code ?? "failed"
      );
  const statusOf = async (id: string) =>
    (
      await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, id))
    )[0]!.status;

  it.each([
    ["renamed there", (id: string) => ({ id, name: "Renamed" })],
    ["moved into it", (id: string) => ({ id, homeWorkspaceId: SHARED })],
  ])(
    "his own project %s: without a writer's seat in the space he may only refuse; with one, it is approved and done",
    async (how, ask) => {
      await addNoah();
      // NOAH holds no seat in SHARED; BEN writes there (editor).
      const noahsThing = await ownThing("project", NOAH);
      const noahs = await fileInShared({
        targetType: "project",
        proposalType: "update",
        targetId: noahsThing,
        data: { changeType: "update", data: ask(noahsThing) },
      });
      expect(stampOf(noahs)).toBe(NOAH);
      expect(await decides(NOAH, noahs)).toBe(false);
      expect(await approvedBy(NOAH, noahs.id)).toBe("FORBIDDEN");
      expect(await statusOf(noahs.id)).toBe("pending");
      await expect(
        as(NOAH).reject({ proposalId: noahs.id } as never)
      ).resolves.toBeTruthy();

      const his = await ownThing("project", BEN);
      const bens = await fileInShared({
        targetType: "project",
        proposalType: "update",
        targetId: his,
        data: { changeType: "update", data: ask(his) },
      });
      expect(stampOf(bens)).toBe(BEN);
      expect(await decides(BEN, bens)).toBe(true);
      expect(await approvedBy(BEN, bens.id), how).toBe("approved");
      expect(await statusOf(bens.id)).toBe("approved");
      const [after] = (
        (await q(`select name, workspace_id from projects where id = $1`, [
          his,
        ])) as { rows: Array<{ name: string; workspace_id: string | null }> }
      ).rows;
      expect(after).toEqual(
        how === "moved into it"
          ? { name: "Own", workspace_id: SHARED }
          : { name: "Renamed", workspace_id: null }
      );
    }
  );

  it.each([
    ["view", "updateContent", (id: string) => ({ id, version: 1 })],
  ] as const)(
    "his own %s's request filed in a space: without a writer's seat there he may only refuse; a writer there may decide it",
    async (kind, proposalType, ask) => {
      await addNoah();
      for (const [owner, seated] of [
        [NOAH, false],
        [BEN, true],
      ] as const) {
        const id = await ownThing(kind, owner);
        const row = await fileInShared({
          targetType: kind,
          proposalType,
          targetId: id,
          data: { changeType: proposalType, data: ask(id) },
        });
        expect(stampOf(row), owner).toBe(owner);
        expect(await decides(owner, row), owner).toBe(seated);
        if (!seated) {
          expect(await approvedBy(owner, row.id)).toBe("FORBIDDEN");
          expect(await statusOf(row.id)).toBe("pending");
        }
      }
    }
  );

  it("an old one with no person recorded is its filer's, never nobody's", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
       values ($1,null,'pending','update','entity',$2,$3::jsonb,$4,null)`,
      [
        id,
        BENS_RECORD,
        JSON.stringify({ changeType: "update", data: { id: BENS_RECORD } }),
        BEN,
      ]
    );
    expect(await visibleProposalIds([id], BEN)).toEqual(new Set([id]));
    expect(await visibleProposalIds([id], ADMIN)).toEqual(new Set());
  });

  it("one that touches two people's private records: nobody approves it, a pod admin sees it exists and refuses it, and it says why", async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Ana alone','{}'::jsonb)`,
      [ANAS_RECORD, ANA]
    );
    const row = await fileByBensAgent({
      proposalType: "update_pack",
      // As the gate stores an update pack (`UpdatePackData`).
      data: {
        changeType: "update_pack",
        data: {
          schema: 1,
          batchId: randomUUID(),
          items: [packItem(BENS_RECORD, SECRET), packItem(ANAS_RECORD, SECRET)],
        },
      },
    });
    expect((row.data as Record<string, unknown>).actsWithAccountOf).toBe(
      SEVERAL_PEOPLE
    );
    expect(waitsForAccountOwner(row, BEN)).toBe(SEVERAL_PEOPLES_OWN);
    for (const person of [BEN, ANA]) {
      expect(await decides(person, row), person).toBe(false);
      await expect(approveAs(person, row), person).rejects.toBeTruthy();
    }
    // The pod admin: that it exists, never what it says; refused to approve,
    // with why; free to refuse.
    expect((await sees(ADMIN, row.id)).batch).toBe(true);
    expect((await sees(ADMIN, row.id)).page).toBe(true);
    const listed = JSON.stringify(await doors["the list"]!(ADMIN));
    expect(listed).toContain(row.id);
    expect(listed).not.toContain(SECRET);
    expect(await decides(ADMIN, row)).toBe(false);
    await expect(approveAs(ADMIN, row)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: SEVERAL_PEOPLES_OWN,
    });
    await expect(refusesAs(ADMIN, row)).resolves.toBeUndefined();
    // Another member sees nothing of it.
    expect(await sees(GUEST, row.id)).toEqual({
      listed: false,
      batch: false,
      page: false,
    });
  });

  it("one nobody is left to decide (an agent with no person) is never a dead end: a pod admin sees it exists and refuses it, never approves it", async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',null)`,
      [LONE_AGENT, `${LONE_AGENT}@x.test`]
    );
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
       values ($1,null,'pending','create','entity',$2,$3::jsonb,$4,$4,$4)`,
      [
        id,
        randomUUID(),
        JSON.stringify({
          changeType: "create",
          data: { title: SECRET, profileSlug: "note" },
          actsWithAccountOf: LONE_AGENT,
        }),
        LONE_AGENT,
      ]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect((await sees(ADMIN, id)).page).toBe(true);
    const listed = JSON.stringify(await doors["the list"]!(ADMIN));
    expect(listed).toContain(id);
    expect(listed).not.toContain(SECRET);
    await expect(approveAs(ADMIN, row!)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(refusesAs(ADMIN, row!)).resolves.toBeUndefined();
    // The app finds Refuse, and says why Approve is not there.
    expect(
      (
        await resolveViewerReviewVerdicts({
          userId: ADMIN,
          roster: true,
          rows: [row!],
        })
      ).get(id)
    ).toEqual({
      viewerCanReview: false,
      viewerCanReviewReason: "refuse-only",
      viewerCanRefuse: true,
    });
    expect((await sees(BEN, id)).batch).toBe(false);
  });

  // The space's record gate, at every reader a member of the space meets. The
  // readers are named by hand: each door that returns a request goes through
  // `redactUnreadableSessionTargets` or `leaveUnreadableRequestsUnnamed`, and
  // the line through `requestLineInSpace`; these are their entry points.
  it("filed in a space about his private record: every reader gives its people the same neutral words, a failed reading too, and none of them decides it", async () => {
    const WORDS_OF_IT = "Rename to the lease draft";
    const MIA = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      MIA,
      `${MIA}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), MIA]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), SHARED, MIA]
    );
    const [room, session] = [randomUUID(), randomUUID()];
    await q(
      `insert into channels (id, user_id, workspace_id, title, context_object_type, context_object_id) values ($1,$2,$3,'Room','focus_session',$4)`,
      [room, ANA, SHARED, session]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id) values ($1,$2,$3,'Work','active',$4)`,
      [session, ANA, SHARED, room]
    );
    const { createEventBackedProposal } =
      await import("../../../utils/event-backed-proposal.js");
    const filed = await createEventBackedProposal({
      userId: BEN,
      agentUserId: BENS_AGENT,
      workspaceId: SHARED,
      sessionId: session,
      targetType: "entity",
      targetId: BENS_RECORD,
      proposalType: "update",
      summary: WORDS_OF_IT,
      data: {
        changeType: "update",
        data: { id: BENS_RECORD, title: WORDS_OF_IT },
      },
    });
    const row = filed.proposal as unknown as typeof proposals.$inferSelect;
    const id = row.id;
    // No reading: the gate judges it at each read.
    expect(stampOf(row)).toBeUndefined();

    const { readHandlers } = await import("../../mcp/handlers/read.js");
    const readers: Record<string, (userId: string) => Promise<unknown>> = {
      ...doors,
      "its page": (userId) => as(userId).get({ proposalId: id } as never),
      "the agents' door": (userId) =>
        readHandlers.synap_get_proposal!({
          toolName: "synap_get_proposal",
          args: { proposalId: id, detail: "full" },
          userId,
          apiKeyScopes: ["mcp.read", "hub-protocol.read"],
          agentUserId: undefined,
        } as never),
      "its room": (userId) => readSessionRoom({ userId, roster: true }, room),
      "its line": async (userId) =>
        (
          await db
            .select({ data: events.data })
            .from(events)
            .where(
              and(
                eq(events.id, filed.requestedEvent!.id),
                eventVisibleWhere({ userId, roster: true })
              )
            )
        ).map((r) => r.data),
      "the bell": async (userId) =>
        (
          (await q(
            `select title, body, data from notifications where user_id = $1`,
            [userId]
          )) as { rows: unknown[] }
        ).rows,
    };
    // The room is its owner's to read; the rest, every member's.
    const readersOf = (userId: string) =>
      Object.entries(readers).filter(
        ([name]) => name !== "its room" || userId === ANA
      );
    const NEUTRAL = "a record you cannot open";
    for (const member of [ANA, MIA]) {
      for (const [name, read] of readersOf(member)) {
        const shown = JSON.stringify(await read(member));
        expect(shown, `${name}, ${member}`).not.toContain(WORDS_OF_IT);
        // Those that name it say what it is about in the gate's words; the
        // room lists it with its words left out.
        if (
          ["the list", "its page", "the agents' door", "its line"].includes(
            name
          )
        ) {
          expect(shown, `${name}, ${member}`).toContain(NEUTRAL);
        }
        if (name === "its room") expect(shown, name).toContain(id);
      }
      expect(await decides(member, row), member).toBe(false);
    }
    // Its record's owner reads it whole.
    expect(
      JSON.stringify(await as(BEN).get({ proposalId: id } as never))
    ).toContain(WORDS_OF_IT);
    // The sweep leaves it as it is: nothing of it is one person's.
    await settlePersonalRequests();
    const [after] = await db
      .select({ data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, id));
    expect(after!.data).not.toHaveProperty("actsWithAccountOf");
    expect(JSON.stringify(await doors["the list"]!(MIA))).toContain(id);

    // Where the records lie cannot be read: the line holds the neutral words,
    // and a reader is refused rather than shown the words.
    const { requestLineInSpace } =
      await import("../../../services/proposals/record-gate.js");
    await client.exec(`alter table entities rename to entities_away;`);
    try {
      const line = await requestLineInSpace(
        {
          targetType: "entity",
          targetId: BENS_RECORD,
          proposalType: "update",
          workspaceId: SHARED,
          data: { data: { id: BENS_RECORD, title: WORDS_OF_IT } },
        },
        { proposalType: "update", summary: WORDS_OF_IT }
      );
      expect(JSON.stringify(line)).not.toContain(WORDS_OF_IT);
      expect(JSON.stringify(line)).toContain(NEUTRAL);
      const listed = await doors["the list"]!(MIA).then(
        (r) => JSON.stringify(r),
        () => "refused"
      );
      expect(listed).not.toContain(WORDS_OF_IT);
    } finally {
      await client.exec(`alter table entities_away rename to entities;`);
    }
  });

  it("a request's line keeps its words only when every member of its space may open its records", async () => {
    const { requestLineInSpace } =
      await import("../../../services/proposals/record-gate.js");
    const OPEN_TO_ALL = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'note','For the space','{}'::jsonb)`,
      [OPEN_TO_ALL, ANA, SHARED]
    );
    const line = (recordId: string) =>
      requestLineInSpace(
        {
          targetType: "entity",
          targetId: recordId,
          proposalType: "update",
          workspaceId: SHARED,
          data: { data: { id: recordId, title: WORDS } },
        },
        { proposalType: "update", summary: WORDS }
      ).then((l) => JSON.stringify(l));
    expect(await line(OPEN_TO_ALL)).toContain(WORDS);
    expect(await line(BENS_RECORD)).not.toContain(WORDS);
  });

  it("requests are in no search collection", async () => {
    const { readdirSync } = await import("node:fs");
    const collections = readdirSync(
      new URL("../../../../../search/src/collections/", import.meta.url)
    );
    expect(collections.length).toBeGreaterThan(3);
    expect(collections.filter((f) => /proposal|request/i.test(f))).toEqual([]);
  });

  // ── Whose each named thing is, read where it is now ──────────────────────
  const BENS_PROJECT = randomUUID();
  const ANAS_SHARED_PROJECT = randomUUID();
  const BENS_SESSION = randomUUID();
  const AGENTS_RECORD = randomUUID();
  const ORPHAN_AGENT = randomUUID();
  const ORPHANS_RECORD = randomUUID();
  const placeThings = async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',null) on conflict do nothing`,
      [ORPHAN_AGENT, `${ORPHAN_AGENT}@x.test`]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,null,'His'), ($3,$4,null,'Hers, with Ben') on conflict do nothing`,
      [BENS_PROJECT, BEN, ANAS_SHARED_PROJECT, ANA]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'editor') on conflict do nothing`,
      [randomUUID(), ANAS_SHARED_PROJECT, BEN]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, expected_outputs, metadata, agent_ids)
       values ($1,$2,null,'His session','active','human','[]'::jsonb,'{}'::jsonb,'{}') on conflict do nothing`,
      [BENS_SESSION, BEN]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','By his agent','{}'::jsonb), ($3,$4,null,'By nobody''s agent','{}'::jsonb) on conflict do nothing`,
      [AGENTS_RECORD, BENS_AGENT, ORPHANS_RECORD, ORPHAN_AGENT]
    );
  };
  const fileAsAna = async (over: {
    workspaceId?: string | null;
    targetType: string;
    proposalType: string;
    targetId: string;
    data: Record<string, unknown>;
  }) => {
    let row: typeof proposals.$inferSelect | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        { userId: ANA, workspaceId: null, ...over },
        tx as Parameters<typeof createPendingProposal>[1]
      )) as typeof proposals.$inferSelect;
    });
    return row!;
  };

  it("a record its agent owns is the agent's person's; a record of an agent with no person is nobody's alone, so the pod's admins decide it", async () => {
    await placeThings();
    const hisAgents = await fileAsAna({
      targetType: "entity",
      proposalType: "update",
      targetId: AGENTS_RECORD,
      data: { changeType: "update", data: { id: AGENTS_RECORD, title: WORDS } },
    });
    expect(stampOf(hisAgents)).toBe(BEN);
    expect((await sees(ADMIN, hisAgents.id)).page).toBe(false);
    const orphans = await fileAsAna({
      targetType: "entity",
      proposalType: "update",
      targetId: ORPHANS_RECORD,
      data: {
        changeType: "update",
        data: { id: ORPHANS_RECORD, title: WORDS },
      },
    });
    expect(stampOf(orphans)).toBeNull();
    expect((await sees(ADMIN, orphans.id)).page).toBe(true);
  });

  it("a project others read is nobody's alone: its owner and its members keep their requests", async () => {
    await placeThings();
    const row = await fileAsAna({
      targetType: "project",
      proposalType: "update",
      targetId: ANAS_SHARED_PROJECT,
      data: {
        changeType: "update",
        data: { id: ANAS_SHARED_PROJECT, name: WORDS },
      },
    });
    expect(stampOf(row)).toBeNull();
    const his = await fileByBensAgent({
      targetType: "project",
      proposalType: "update",
      targetId: BENS_PROJECT,
      data: { changeType: "update", data: { id: BENS_PROJECT, name: WORDS } },
    });
    expect(stampOf(his)).toBe(BEN);
  });

  it.each([
    [
      "a filing into her shared project that names his private record",
      () => ({
        targetType: "project",
        proposalType: "file_entities",
        targetId: ANAS_SHARED_PROJECT,
        data: { projectId: ANAS_SHARED_PROJECT, entityIds: [BENS_RECORD] },
      }),
    ],
    [
      "a plan that links one of his private records instead of making it",
      () => ({
        targetType: "entity",
        proposalType: "capture.graph",
        targetId: randomUUID(),
        data: {
          operations: [
            {
              op: "create_entity",
              ref: "a",
              title: WORDS,
              profileSlug: "note",
              existingEntityId: BENS_RECORD,
            },
          ],
        },
      }),
    ],
    [
      "a plan that renames his private session",
      () => ({
        targetType: "entity",
        proposalType: "capture.graph",
        targetId: randomUUID(),
        data: {
          operations: [
            {
              op: "update_session",
              ref: "s",
              sessionId: BENS_SESSION,
              patch: { title: WORDS },
            },
          ],
        },
      }),
    ],
  ])("%s, filed by her in a space, is his alone", async (_name, over) => {
    await placeThings();
    const row = await fileAsAna({ workspaceId: SHARED, ...over() });
    expect(stampOf(row)).toBe(BEN);
    expect((await sees(ANA, row.id)).page).toBe(false);
    expect(await decides(ANA, row)).toBe(false);
  });

  it("an agent's held writes are its person's alone, whatever they hold, with no reading", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
       values ($1,null,'pending','held_writes','agent',$2,$3::jsonb,$2,$2,$4)`,
      [
        id,
        BENS_AGENT,
        JSON.stringify({
          day: "2026-12-31",
          agentUserId: BENS_AGENT,
          // As a held-writes pack stores a write (`DeferredWrite`).
          deferredWrites: [
            {
              ref: "w",
              subjectType: "entity",
              action: "create",
              data: { profileSlug: "note", title: SECRET },
              sessionId: null,
              agentUserId: BENS_AGENT,
              userId: BEN,
              at: "2026-12-31T09:00:00.000Z",
              fingerprint: "w",
              workspaceId: SHARED,
            },
          ],
          source: "agent",
        }),
        BEN,
      ]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect(await sees(ADMIN, id)).toEqual({
      listed: false,
      batch: false,
      page: false,
    });
    expect(await decides(ADMIN, row!)).toBe(false);
    expect((await sees(BEN, id)).page).toBe(true);
    expect(await decides(BEN, row!)).toBe(true);
    await settlePersonalRequests();
    const [after] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect(Object.hasOwn(after!.data as object, "actsWithAccountOf")).toBe(
      false
    );
  });

  it("at approval, a request that became nobody's alone is stamped so and goes to the ordinary ladder; one that became somebody else's runs nothing", async () => {
    const [MOVES, CHANGES_HANDS] = [randomUUID(), randomUUID()];
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Moves','{}'::jsonb), ($3,$2,null,'Changes hands','{}'::jsonb)`,
      [MOVES, BEN, CHANGES_HANDS]
    );
    const moves = await fileByBensAgent({
      proposalType: "update",
      targetId: MOVES,
      data: { changeType: "update", data: { id: MOVES, title: WORDS } },
    });
    const changesHands = await fileByBensAgent({
      proposalType: "update",
      targetId: CHANGES_HANDS,
      data: { changeType: "update", data: { id: CHANGES_HANDS, title: WORDS } },
    });
    expect([stampOf(moves), stampOf(changesHands)]).toEqual([BEN, BEN]);
    await q(`update entities set workspace_id = $1 where id = $2`, [
      SHARED,
      MOVES,
    ]);
    await q(`update entities set user_id = $1 where id = $2`, [
      ANA,
      CHANGES_HANDS,
    ]);
    await approveAs(BEN, moves);
    expect(ranAs.get(moves.id)).toBe(BEN);
    const [stamped] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [moves.id]));
    expect(stampOf(stamped!)).toBeNull();
    await expect(approveAs(BEN, changesHands)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(ranAs.has(changesHands.id)).toBe(false);
  });

  it("a request named for an agent is its person's in the lists at once, words included, and the page hands it to them", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
       values ($1,null,'pending','update','entity',$2,$3::jsonb,$4,$4,$4)`,
      [
        id,
        BENS_RECORD,
        JSON.stringify({
          changeType: "update",
          data: { id: BENS_RECORD },
          actsWithAccountOf: BENS_AGENT,
        }),
        BENS_AGENT,
      ]
    );
    expect(await visibleProposalIds([id], BEN)).toEqual(new Set([id]));
    expect(JSON.stringify(await doors["the list"]!(BEN))).toContain(id);
    expect(await visibleProposalIds([id], ADMIN)).toEqual(new Set());
    // Its words too, before anybody hands it over; nobody else's.
    const words = { title: "For Ben's agent" };
    const [toBen] = await leaveUnreadableRequestsUnnamed(
      [{ id, data: words }],
      {
        userId: BEN,
      }
    );
    expect(toBen!.data).toEqual(words);
    const [toAna] = await leaveUnreadableRequestsUnnamed(
      [{ id, data: words }],
      {
        userId: ANA,
      }
    );
    expect(toAna!.data).toEqual({});
    expect((await sees(BEN, id)).page).toBe(true);
    const [row] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect(stampOf(row!)).toBe(BEN);
  });

  it("a request a job files in a space is read at the insert door: his private project is his, a role on his record is the space's gate's", async () => {
    registerRequestReader((request, executor) =>
      personWhoseAccountRequestUses(request, executor)
    );
    const HIS_PLAN = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,null,'His own plan')`,
      [HIS_PLAN, BEN]
    );
    const filed = async (
      over: Pick<
        Parameters<typeof insertPendingProposal>[0],
        "targetType" | "targetId" | "proposalType" | "data"
      >
    ) =>
      (
        await insertPendingProposal(
          {
            workspaceId: SHARED,
            createdBy: BENS_AGENT,
            subjectUserId: BEN,
            agentUserId: BENS_AGENT,
            ...over,
          },
          // This suite's database: the door's own default is the package's
          // handle, which the mock does not replace inside the package.
          db as unknown as Parameters<typeof insertPendingProposal>[1]
        )
      ).proposal as typeof proposals.$inferSelect;
    expect(
      stampOf(
        await filed({
          targetType: "project",
          targetId: HIS_PLAN,
          proposalType: "update",
          data: { changeType: "update", data: { id: HIS_PLAN, name: "x" } },
        })
      )
    ).toBe(BEN);
    expect(
      stampOf(
        await filed({
          targetType: "facet",
          targetId: randomUUID(),
          proposalType: "create",
          data: { changeType: "create", data: { entityId: BENS_RECORD } },
        })
      )
    ).toBeUndefined();
  });

  // ── Configuration: a person's own is theirs, any other the admins' ───────
  const [BENS_SKILL, PODS_SKILL] = [randomUUID(), randomUUID()];
  const placeSkills = () =>
    q(
      `insert into skills (id, user_id, name, scope, kind) values ($1,$2,'His','user','code'), ($3,$4,'The pod''s','pod','code') on conflict do nothing`,
      [BENS_SKILL, BEN, PODS_SKILL, ADMIN]
    );

  it("his own skill, edited by his agent, is his alone: the pod admin neither sees nor decides it, in a plan too", async () => {
    await placeSkills();
    const single = await fileByBensAgent({
      targetType: "skill",
      proposalType: "update",
      targetId: BENS_SKILL,
      data: { changeType: "update", data: { id: BENS_SKILL, name: WORDS } },
    });
    const plan = await fileByBensAgent({
      proposalType: "capture.graph",
      data: {
        operations: [
          {
            op: "update_skill",
            ref: "s",
            skillId: BENS_SKILL,
            patch: { name: WORDS },
          },
        ],
      },
    });
    for (const row of [single, plan]) {
      expect(stampOf(row), row.proposalType).toBe(BEN);
      expect(await sees(ADMIN, row.id), row.proposalType).toEqual({
        listed: false,
        batch: false,
        page: false,
      });
      expect(await decides(BEN, row), row.proposalType).toBe(true);
    }
  });

  it("a skill of the pod, edited by his agent, is nobody's alone: the pod admin decides it", async () => {
    await placeSkills();
    const row = await fileByBensAgent({
      targetType: "skill",
      proposalType: "update",
      targetId: PODS_SKILL,
      data: { changeType: "update", data: { id: PODS_SKILL, name: WORDS } },
    });
    expect(stampOf(row)).toBeNull();
    expect((await sees(ADMIN, row.id)).page).toBe(true);
    expect(await decides(ADMIN, row)).toBe(true);
  });

  it("a setting that cannot be looked up (a webhook) is never its asker's alone: the pod admin decides it, she does not", async () => {
    const row = await fileAsAna({
      targetType: "webhook",
      proposalType: "update",
      targetId: randomUUID(),
      data: { changeType: "update", data: { url: "https://example.test" } },
    });
    expect(Object.hasOwn(row.data as object, "actsWithAccountOf")).toBe(false);
    expect((await sees(ADMIN, row.id)).page).toBe(true);
    expect(await decides(ADMIN, row)).toBe(true);
    expect(await decides(ANA, row)).toBe(false);
  });

  it("a setting request whose reading failed is not the admins' to read until it is read, and its asker cannot approve it meanwhile", async () => {
    await placeSkills();
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id, revision_history)
       values ($1,null,'pending','update','skill',$2,$3::jsonb,$4,$4,'[]'::jsonb)`,
      [
        id,
        PODS_SKILL,
        JSON.stringify({
          changeType: "update",
          data: { id: PODS_SKILL, name: SECRET },
        }),
        ANA,
      ]
    );
    // Read as a list and a batch read it, never opened: opening it by itself
    // reads it (its page), and a pod skill read is nobody's own, so the
    // admins' from then on.
    expect((await visibleProposalIds([id], ADMIN)).has(id)).toBe(false);
    // Which item of the admin's list carries the words, and in which field.
    const { items } = (await doors["the list"]!(ADMIN)) as {
      items: Record<string, unknown>[];
    };
    const carrying = items
      .filter((item) => JSON.stringify(item).includes(SECRET))
      .map((item) => ({
        id: item.id,
        own: item.id === id,
        status: item.status,
        targetType: item.targetType,
        proposalType: item.proposalType,
        fields: Object.keys(item).filter((k) =>
          JSON.stringify(item[k] ?? null).includes(SECRET)
        ),
      }));
    expect(carrying, JSON.stringify(carrying)).toEqual([]);
    await expect(
      as(ANA).approve({ proposalId: id, expectedRevision: 0 } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await settlePersonalRequests();
    expect((await sees(ADMIN, id)).batch).toBe(true);
  });

  it("a removal of many records is read in a few statements, not one per record", async () => {
    const many = Array.from({ length: 1200 }, () => randomUUID());
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties)
       select x, $2, null, 'note', 'One of many', '{}'::jsonb from unnest($1::uuid[]) as x`,
      [many, BEN]
    );
    let statements = 0;
    const counting = {
      select: (...a: unknown[]) => {
        statements++;
        return (db.select as (...b: unknown[]) => unknown).apply(db, a);
      },
    } as unknown as typeof db;
    const owner = await personWhoseOwnRecordsRequestTouches(
      {
        workspaceId: null,
        targetType: "link",
        proposalType: "delete",
        targetId: randomUUID(),
        data: { data: { entityIds: many, toId: randomUUID() } },
        asUserId: BENS_AGENT,
      },
      counting
    );
    expect(owner).toBe(BEN);
    expect(statements, `${statements} statements`).toBeLessThan(15);
  });

  it("a revised plan is judged by the operations that will be applied, not the copy it was filed with", async () => {
    const owner = await personWhoseOwnRecordsRequestTouches({
      workspaceId: null,
      targetType: "entity",
      proposalType: "capture.graph",
      targetId: randomUUID(),
      data: {
        operations: [
          { op: "update_entity", ref: "u", entityId: BENS_RECORD, patch: {} },
        ],
        data: {
          operations: [
            {
              op: "create_entity",
              ref: "a",
              title: WORDS,
              profileSlug: "note",
            },
          ],
        },
      },
      asUserId: ANA,
    });
    expect(owner).toBe(BEN);
  });

  it("her own request filed in a session of his she cannot read: she may always refuse it, never approve, reopen or revise it", async () => {
    await placeThings();
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id, session_id, revision_history)
       values ($1,null,'pending','update','entity',$2,$3::jsonb,$4,$4,$5,'[]'::jsonb)`,
      [
        id,
        randomUUID(),
        JSON.stringify({
          changeType: "update",
          data: { title: WORDS },
          actsWithAccountOf: ANA,
        }),
        ANA,
        BENS_SESSION,
      ]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect(
      (
        await resolveViewerReviewVerdicts({
          userId: ANA,
          roster: true,
          rows: [row!],
        })
      ).get(id)
    ).toMatchObject({ viewerCanReview: false, viewerCanRefuse: true });
    await expect(refusesAs(ANA, row!)).resolves.toBeUndefined();
    // Nobody else decides it.
    await expect(refusesAs(BEN, row!)).rejects.toBeTruthy();
    // Only the refusal: reopening and revising still ask for the session.
    await expect(
      assertCanReviewProposal({
        proposal: row as never,
        userId: ANA,
        action: "reopen",
        roster: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await computeCanReviewApproval({
          proposal: row as never,
          userId: ANA,
          roster: true,
          purpose: "reject",
        })
      ).allowed
    ).toBe(false);
  });

  // Filed as nobody's alone, read at approval as the approver's own.
  const shownAsNobodys = async (
    proposalType: string,
    targetId: string,
    data: Record<string, unknown>
  ) => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id)
       values ($1,null,'pending',$2,'entity',$3,$4::jsonb,$5,$5,$6)`,
      [
        id,
        proposalType,
        targetId,
        JSON.stringify({ ...data, actsWithAccountOf: null }),
        BENS_AGENT,
        BEN,
      ]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    return row!;
  };

  it("shown as nobody's, now the approver's own for what it makes: it goes on as theirs", async () => {
    const row = await shownAsNobodys("create", randomUUID(), {
      changeType: "create",
      data: { title: WORDS, profileSlug: "note" },
    });
    await approveAs(BEN, row);
    expect(ranAs.get(row.id)).toBe(BEN);
    const [after] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [row.id]));
    expect(stampOf(after!)).toBe(BEN);
  });

  it("shown as nobody's, now the approver's own for a private record of theirs: nothing runs, asked again", async () => {
    const row = await shownAsNobodys("update", BENS_RECORD, {
      changeType: "update",
      data: { id: BENS_RECORD, title: WORDS },
    });
    await expect(approveAs(BEN, row)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(ranAs.has(row.id)).toBe(false);
  });

  it("an old request named only by his agent, never read: he revises it, and it is his", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id, revision_history)
       values ($1,null,'pending','update','entity',$2,$3::jsonb,$4,$4,null,'[]'::jsonb)`,
      [
        id,
        BENS_RECORD,
        JSON.stringify({ changeType: "update", data: { id: BENS_RECORD } }),
        BENS_AGENT,
      ]
    );
    // PGlite is one connection: the revision runs on it, not in a second one.
    const transaction = db.transaction;
    Object.assign(db, {
      transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
    });
    try {
      await mergeProposalRevision({
        proposalId: id,
        actorId: BEN,
        reasoning: "The lease title, as agreed.",
      } as never);
    } finally {
      Object.assign(db, { transaction });
    }
    const [after] = await db
      .select()
      .from(proposals)
      .where(inArray(proposals.id, [id]));
    expect(stampOf(after!)).toBe(BEN);
  });
});
