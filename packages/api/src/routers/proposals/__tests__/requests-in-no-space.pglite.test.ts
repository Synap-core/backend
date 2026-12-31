/**
 * A REQUEST IN NO SPACE is listed to the people who may open its page, and to
 * nobody else: a pod admin, who made it, who it was made for, and the person
 * of the agent that made it. One rule, written in SQL for the lists
 * (`unplacedRequestVisibleWhere`) and in code for the page
 * (`assertProposalVisibleTo`); the first test holds the two together.
 *
 * Real, on PGlite: both rules, `proposals.list` / `groups` / `get`, the Hub's
 * list with its total, and the agents' tool's own read. Not covered:
 * production Postgres.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  holder.db = db;
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

import * as database from "@synap/database";
import { and, db, inArray, proposals } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { listCreatedProposals } from "../../../services/proposals/proposals-service.js";
import {
  assertProposalVisibleTo,
  visibleProposalIds,
} from "../../../utils/proposal-visibility.js";
import { proposalsRouter as hubProposals } from "../../hub-protocol/proposals.js";
import { proposalsRouter } from "../../proposals.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { proposalUserFloor } from "../scope-conditions.js";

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
      }),
      by.createdBy ?? null,
      by.agent ?? null,
      by.subject ?? null,
    ]
  );
}

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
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
      const hers = await show(ANA);
      expect(unplacedIds.some((id) => hers.includes(id))).toBe(true);
      expect(hers).not.toContain(FOR_NOBODY);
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
