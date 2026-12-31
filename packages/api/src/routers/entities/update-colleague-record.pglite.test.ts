/**
 * Who may change a record a colleague made, at the real `entities.update` door
 * with the real gate and the real repository write, on PGlite. An editor of
 * the space could not: the repository only ever found the caller's own
 * records, so a change the gate had granted ended as a server error.
 *
 * Rows rule out: a write that is not the space's writers' (a viewer, somebody
 * outside, a pod-wide record, a record filed in a shared project); a change of
 * owner or of space as a side effect; a wider delete; a record moved to
 * another space between the decision and the write.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import {
  EntityRepository,
  eq,
  eventRepository,
  proposals,
  runWithActingAgent,
} from "@synap/database";
import { todayInTimeZone } from "@synap-core/types/time";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { dispatchProposalApproval } from "../proposals/execution-registry.js";
import { registerApproveExecutors } from "../proposals/approve-executors.js";
import { computeCanReviewApproval } from "../proposals/review-authority.js";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { auditLog } from "../../utils/audit-log.js";
import { entitiesRouter } from "../entities.js";

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID(); // a viewer seat from before: no role written
const CAUTIOUS = randomUUID();
const ASKS = randomUUID(); // an editor whose role asks first, in MONEY
const CHOSEN = randomUUID(); // a Viewer given the Viewer role, in MONEY
const OUTSIDER = randomUUID();
const AGENT = randomUUID(); // the editor's
const ADMIN = randomUUID(); // a pod admin
const ADMIN_AGENT = randomUUID();
const POD = randomUUID();
const TEAM = randomUUID(); // the editor's: the owner has no seat there
const PERSON_KIND = randomUUID();
const MONEY = randomUUID();
const ELSEWHERE = randomUUID();
const OPEN = randomUUID(); // every pod member reads it
const MINE = randomUUID(); // the viewer's own space
const PROJECT = randomUUID();
const LEAD = randomUUID();
const KIND = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN, ASKS, CHOSEN])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(`update users set name = 'Olive' where id = $1`, [OWNER]);
  await q(`update users set name = 'Eddy' where id = $1`, [EDITOR]);
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN, ASKS, CHOSEN])
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  // A pod admin holds the admin seat of the pod (one table): without it their
  // agent would answer as a plain member's.
  await q(`update pod_members set pod_role = 'admin' where user_id = $1`, [
    ADMIN,
  ]);
  for (const [agent, person] of [
    [AGENT, EDITOR],
    [ADMIN_AGENT, ADMIN],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [agent, `${agent}@x.test`, person]
    );
  for (const [ws, name] of [
    [MONEY, "Money"],
    [ELSEWHERE, "Elsewhere"],
    [OPEN, "Client work"],
    [MINE, "Mine"],
    [POD, "Pod"],
    [TEAM, "Team"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [ws, name, OWNER]
    );
  await q(`update workspaces set system_slug = $2 where id = $1`, [
    POD,
    POD_ADMIN_SYSTEM_SLUG,
  ]);
  await q(
    `update workspaces set settings = '{"workspaceVisibility": "pod_visible"}'::jsonb where id = $1`,
    [OPEN]
  );
  for (const [ws, user, role] of [
    [MONEY, OWNER, "owner"],
    [MONEY, EDITOR, "editor"],
    [MONEY, VIEWER, "viewer"],
    [MONEY, ASKS, "editor"],
    [MONEY, CHOSEN, "viewer"],
    [ELSEWHERE, OWNER, "owner"],
    [ELSEWHERE, OUTSIDER, "owner"],
    [MINE, VIEWER, "owner"],
    [POD, ADMIN, "owner"],
    [TEAM, EDITOR, "owner"],
    [TEAM, VIEWER, "viewer"],
    [MONEY, ADMIN, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  await q(
    `insert into grant_roles (id, name, permissions, for_people, base, acts, came_from)
     values ($1, 'Asks first', array['*'], true, 'editor', '{"record.change":"asks_first","record.delete":"asks_first"}'::jsonb, 'person')`,
    [CAUTIOUS]
  );
  await q(
    `update workspace_members set team_role_id = $2 where workspace_id = $1 and user_id = $3`,
    [MONEY, CAUTIOUS, ASKS]
  );
  // The default Viewer row, which this database does not come with: without it
  // the seat would point to nothing, as one nobody chose.
  await q(
    `insert into grant_roles (id, name, permissions, for_people, system_key, base, acts, came_from)
     values ($1, 'Viewer', array['*.read'], true, 'viewer', 'viewer', '{}'::jsonb, 'system')`,
    [randomUUID()]
  );
  await q(
    `update workspace_members set team_role_id = (select id from grant_roles where system_key = 'viewer') where workspace_id = $1 and user_id = $2`,
    [MONEY, CHOSEN]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
  await q(
    `insert into projects (id, name, user_id, status) values ($1, 'Shared', $2, 'active')`,
    [PROJECT, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'lead', 'Lead', 'system', 'role', 'pod', true),
            ($2, 'person', 'Person', 'system', 'kind', 'pod', true),
            ($3, 'supplier', 'Supplier', 'system', 'role', 'pod', true)`,
    [LEAD, PERSON_KIND, randomUUID()]
  );
  for (const [user, role] of [
    [OWNER, "editor"],
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
    [ADMIN, "editor"],
  ])
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), PROJECT, user, role]
    );
  registerApproveExecutors();
}, 120_000);

/** An invoice the owner made: in Money, or pod-wide with Money as its home. */
async function invoice(workspaceId: string | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, $5, 'invoice', 'Invoice 12', '{"amount": 100}')`,
    [id, OWNER, workspaceId, workspaceId ? null : MONEY, KIND]
  );
  return id;
}
const rowOf = async (id: string) =>
  (
    await q<{
      title: string;
      amount: string;
      user_id: string;
      workspace_id: string | null;
      deleted: boolean;
    }>(
      `select title, properties->>'amount' as amount, user_id, workspace_id, deleted_at is not null as deleted
       from entities where id = $1`,
      [id]
    )
  ).rows[0]!;
const AS_MADE = {
  title: "Invoice 12",
  amount: "100",
  user_id: OWNER,
  workspace_id: MONEY,
  deleted: false,
};

/** Each from a space of their own: the door refuses a space one is not in. */
const as = async (userId: string, agentUserId?: string, lens?: string | null) =>
  entitiesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId:
      lens !== undefined
        ? lens
        : userId === OUTSIDER
          ? ELSEWHERE
          : userId === ADMIN
            ? POD
            : MONEY,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);
const change = { title: "Invoice 12b", properties: { amount: 250 } };
const CHANGED = { ...AS_MADE, title: "Invoice 12b", amount: "250" };

const database = async () =>
  (await h.init()) as typeof import("@synap/database").db;
type Proposal = typeof proposals.$inferSelect;
const proposalOf = async (id: string): Promise<Proposal> => {
  const db = await database();
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row!;
};
/** `userId` says yes, through the dispatch both approve doors use. */
const approve = async (proposal: Proposal, userId: string) => {
  const db = await database();
  return dispatchProposalApproval(
    {
      proposal,
      payload: proposal.data,
      userId,
      input: { proposalId: proposal.id },
      ctx: { db, authenticated: true, userId },
      deps: {
        db,
        emitProposalReviewed: () => undefined,
        reportProposalOutcome: () => undefined,
        stampProjectMembership: async () => undefined,
        resolveMessagingAccountForPlatform: async () => null,
      },
    } as never,
    async () => undefined
  );
};

const PEOPLE = [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN, ASKS, CHOSEN];
/** Everybody the pod lets decide this request, asked as the approve door does. */
const mayDecide = async (id: string): Promise<string[]> => {
  const proposal = await proposalOf(id);
  const out: string[] = [];
  for (const userId of PEOPLE)
    if (
      (
        await computeCanReviewApproval({
          proposal,
          userId,
          roster: true,
          purpose: "approve",
        })
      ).allowed
    )
      out.push(userId);
  return out;
};
/** A filed request is no dead end: somebody may decide it, and their yes holds. */
const decidedBySomebody = async (id: string | undefined): Promise<string> => {
  const refused: string[] = [];
  for (const userId of await mayDecide(id!)) {
    try {
      await approve(await proposalOf(id!), userId);
      expect((await proposalOf(id!)).status).toBe("approved");
      return userId;
    } catch (err) {
      refused.push(String(err));
    }
  }
  throw new Error(`nobody can approve it: ${refused.join(" | ")}`);
};
const requests = async () => (await q(`select id from proposals`)).rows.length;

// An agent may have ten requests waiting; each test starts with none.
beforeEach(async () => {
  await q(`update proposals set status = 'withdrawn' where status = 'pending'`);
});

describe("a record in a shared space", () => {
  it.each([
    ["its owner", OWNER],
    ["an editor of the space", EDITOR],
  ])("%s changes its fields; whose it is stays", async (_who, user) => {
    const id = await invoice(MONEY);
    const out = await (await as(user)).update({ id, ...change });
    expect(out).toMatchObject({ status: "updated" });
    expect(await rowOf(id)).toEqual(CHANGED);
  });

  it("a viewer's change waits for somebody who may make it", async () => {
    const id = await invoice(MONEY);
    const out = await (await as(VIEWER)).update({ id, ...change });
    expect(out).toMatchObject({
      status: "proposed",
      proposalId: expect.any(String),
    });
    expect(await rowOf(id)).toEqual(AS_MADE);
    await decidedBySomebody((out as { proposalId?: string }).proposalId);
    expect(await rowOf(id)).toEqual(CHANGED);
  });

  it("a Viewer given the Viewer role only views: the change is refused, nothing waits", async () => {
    const id = await invoice(MONEY);
    await expect(
      (await as(CHOSEN)).update({ id, ...change })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await rowOf(id)).toEqual(AS_MADE);
  });

  it("a change by somebody whose role asks first waits for somebody who may make it", async () => {
    const id = await invoice(MONEY);
    const out = await (await as(ASKS)).update({ id, ...change });
    expect(out).toMatchObject({
      status: "proposed",
      proposalId: expect.any(String),
    });
    expect(await rowOf(id)).toEqual(AS_MADE);
    await decidedBySomebody((out as { proposalId?: string }).proposalId);
    expect(await rowOf(id)).toEqual(CHANGED);
  });

  it("somebody outside the space does not find it", async () => {
    const id = await invoice(MONEY);
    await expect(
      (await as(OUTSIDER)).update({ id, ...change })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await rowOf(id)).toEqual(AS_MADE);
  });

  it("somebody who may only read a space open to the pod is refused in words", async () => {
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), OUTSIDER]
    );
    const id = await invoice(OPEN);
    // They do read it: the refusal is about writing.
    expect(await (await as(OUTSIDER)).get({ id })).toBeTruthy();
    await expect(
      (await as(OUTSIDER)).update({ id, ...change })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("not a member"),
    });
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: OPEN });
  });

  it("an editor cannot take it out of the space", async () => {
    const id = await invoice(MONEY);
    await expect(
      (await as(EDITOR)).update({ id, global: true })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only Olive can take this record out of its space. Ask them.",
    });
    expect(await rowOf(id)).toEqual(AS_MADE);
  });

  it("an editor's agent asks, and the editor's yes makes the change", async () => {
    const id = await invoice(MONEY);
    const caller = await as(EDITOR);
    const out = (await runWithActingAgent(AGENT, () =>
      caller.update({
        id,
        ...change,
        agentUserId: AGENT,
        source: "agent",
        forcePropose: true,
      })
    )) as { status: string; proposalId?: string };
    expect(out.status).toBe("proposed");
    expect(await rowOf(id)).toEqual(AS_MADE);

    await approve(await proposalOf(out.proposalId!), EDITOR);
    expect(await rowOf(id)).toEqual(CHANGED);
  });

  it("a request that attaches somebody else's file changes nothing when it cannot attach it", async () => {
    const id = await invoice(MONEY);
    await q(`update entities set user_id = $1 where id = $2`, [VIEWER, id]);
    const file = randomUUID();
    await q(`insert into documents (id, user_id, title) values ($1, $2, 'f')`, [
      file,
      VIEWER,
    ]);
    const out = (await (await as(VIEWER)).update({ id, ...change })) as {
      proposalId?: string;
    };
    const filed = await proposalOf(out.proposalId!);
    const envelope = filed.data as { data: Record<string, unknown> };
    await expect(
      approve(
        {
          ...filed,
          data: {
            ...envelope,
            data: {
              ...envelope.data,
              sourceFile: { documentId: file, storageKey: "k" },
            },
          },
        } as Proposal,
        OWNER
      )
    ).rejects.toThrow(/attaches a file/);
    expect(await rowOf(id)).toEqual({ ...AS_MADE, user_id: VIEWER });
    // Without a file, the same yes goes through.
    await approve(filed, OWNER);
    expect(await rowOf(id)).toEqual({ ...CHANGED, user_id: VIEWER });
  });

  it("an editor still only asks to delete it", async () => {
    const id = await invoice(MONEY);
    const out = await (await as(EDITOR)).delete({ id });
    expect(out).toMatchObject({ status: "proposed" });
    expect(await rowOf(id)).toEqual(AS_MADE);
    await decidedBySomebody((out as { proposalId?: string }).proposalId);
    expect((await rowOf(id)).deleted).toBe(true);
  });

  it("is not written once it left the space the change was decided in", async () => {
    const id = await invoice(ELSEWHERE);
    const db = (await h.init()) as typeof import("@synap/database").db;
    const repository = new EntityRepository(db as never, eventRepository);
    await expect(
      repository.update(id, change, EDITOR, undefined, { spaceId: MONEY })
    ).rejects.toThrow("Entity not found");
    // Nor once it was deleted, whoever asks.
    const gone = await invoice(MONEY);
    await q(`update entities set deleted_at = now() where id = $1`, [gone]);
    for (const user of [EDITOR, OWNER])
      await expect(
        repository.update(gone, change, user, undefined, { spaceId: MONEY })
      ).rejects.toThrow("Entity not found");
    // And without a decision, a colleague's record is never found.
    await expect(
      repository.update(await invoice(MONEY), change, EDITOR)
    ).rejects.toThrow("Entity not found");
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: ELSEWHERE });
  });
});

describe("a pod-wide record stays its owner's", () => {
  it("its owner changes it", async () => {
    const id = await invoice(null);
    await (await as(OWNER)).update({ id, ...change });
    expect(await rowOf(id)).toEqual({ ...CHANGED, workspace_id: null });
  });

  it("a member of its home space reads it, and is told whose it is to change", async () => {
    const id = await invoice(null);
    await expect(
      (await as(EDITOR)).update({ id, ...change })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Only Olive can change this record"),
    });
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: null });
  });

  it("a member of a project it is filed in is told why, never a server error", async () => {
    const id = await invoice(null);
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, 'belongs_to_project')`,
      [randomUUID(), OWNER, id, PROJECT]
    );
    await expect(
      (await as(EDITOR)).update({ id, ...change })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Only Olive can change this record. Ask them, or have it put into a space you share.",
    });
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: null });
  });
});

describe("a record kept in no space, filed in a shared project", () => {
  const ownersOnly = /^(TRPCError: )?Only Olive can change this record/;
  const filed = async () => {
    const id = await invoice(null);
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, 'belongs_to_project')`,
      [randomUUID(), OWNER, id, PROJECT]
    );
    return id;
  };
  const whole = async (id: string) =>
    (await q(`select * from entities where id = $1`, [id])).rows[0];
  const rolesOf = async (id: string) =>
    (await q(`select id from entity_facets where entity_id = $1`, [id])).rows;

  describe.each([
    ["a viewer of the project", VIEWER, MINE],
    ["an editor of the project", EDITOR, MONEY],
  ])("%s", (_who, user, target) => {
    it("does not delete it", async () => {
      const id = await filed();
      const before = await whole(id);
      await expect((await as(user)).delete({ id })).rejects.toThrow(ownersOnly);
      expect(await whole(id)).toEqual(before);
    });

    it("does not bring it back once its owner deleted it", async () => {
      const id = await filed();
      await q(`update entities set deleted_at = now() where id = $1`, [id]);
      const before = await whole(id);
      await expect((await as(user)).restore({ id })).rejects.toThrow(
        ownersOnly
      );
      expect(await whole(id)).toEqual(before);
    });

    it("does not move it into a space they write in", async () => {
      const id = await filed();
      const before = await whole(id);
      const out = await (
        await as(user)
      ).moveToWorkspace({ entityIds: [id], workspaceId: target });
      expect(out.moved).toEqual([]);
      expect(out.errors).toEqual([
        { entityId: id, error: expect.stringMatching(ownersOnly) },
      ]);
      expect(await whole(id)).toEqual(before);
    });

    it("does not change how it looks", async () => {
      const id = await filed();
      const before = await whole(id);
      await expect(
        (await as(user)).setEntityViewMode({ entityId: id, mode: "document" })
      ).rejects.toThrow(ownersOnly);
      await expect(
        (await as(user)).setEntityRenderer({
          entityId: id,
          ref: { kind: "cell", cellKey: "entity-card" },
        })
      ).rejects.toThrow(ownersOnly);
      expect(await whole(id)).toEqual(before);
    });
  });

  it("an editor of the project adds a role to it, a viewer does not", async () => {
    const id = await filed();
    await expect(
      (await as(VIEWER)).attachFacet({ entityId: id, profileSlug: "supplier" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("somebody who may edit a project"),
    });
    expect(await rolesOf(id)).toHaveLength(0);
    await (
      await as(EDITOR)
    ).attachFacet({ entityId: id, profileSlug: "supplier" });
    expect(await rolesOf(id)).toHaveLength(1);
  });

  it("only its owner makes it a lead", async () => {
    const id = await filed();
    const lead = { entityId: id, profileSlug: "lead" };
    await expect((await as(EDITOR)).attachFacet(lead)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Only Olive can make this record a lead or a client. Ask them. Nothing was changed.",
    });
    expect(await rolesOf(id)).toHaveLength(0);
    await (await as(OWNER)).attachFacet(lead);
    expect(await rolesOf(id)).toHaveLength(1);
  });

  const DOORS = ["change", "delete", "move", "restore", "look"] as const;
  type Door = (typeof DOORS)[number];
  type Asked = { status?: string; proposalId?: string; message?: string };
  /** An agent of `person`, working in `lens`, at one of the doors. */
  const agentAt = async (
    door: Door,
    id: string,
    [person, agent, lens]: readonly [string, string, string | null]
  ): Promise<Asked> => {
    if (door === "restore")
      await q(`update entities set deleted_at = now() where id = $1`, [id]);
    const caller = await as(person, agent, lens);
    const ask = { id, agentUserId: agent, source: "agent" as const };
    return runWithActingAgent(agent, async () => {
      if (door === "change") return caller.update({ ...ask, ...change });
      if (door === "delete") return caller.delete(ask);
      if (door === "restore") return caller.restore(ask);
      if (door === "look")
        return caller.setEntityRenderer({
          entityId: id,
          ref: { kind: "cell", cellKey: "entity-card" },
        });
      const out = await caller.moveToWorkspace({
        entityIds: [id],
        workspaceId: MONEY,
      });
      if (out.errors[0]) throw new Error(out.errors[0].error);
      expect(out.moved).toEqual([]);
      return { status: "proposed", ...out.proposed[0] };
    }) as Promise<Asked>;
  };
  const inTeam = [EDITOR, AGENT, TEAM] as const;
  const inMoney = [EDITOR, AGENT, MONEY] as const;
  const did: Record<Door, (row: Record<string, unknown>) => boolean> = {
    change: (row) => row.title === change.title,
    delete: (row) => row.deleted_at !== null,
    move: (row) => row.workspace_id === MONEY,
    restore: (row) => row.deleted_at === null,
    look: (row) => JSON.stringify(row.system_data).includes("entity-card"),
  };

  // Only the agent's own person could decide its request, and the record is
  // not theirs: so it is told, and no request waits for nobody.
  it.each(
    DOORS.flatMap((door) => [
      [door, "a space of the asker's", inTeam] as const,
      [door, "a space its owner runs", inMoney] as const,
    ])
  )(
    "an agent's %s from %s is refused in words, and nothing is filed",
    async (door, _where, from) => {
      const id = await filed();
      const had = await requests();
      await expect(agentAt(door, id, from)).rejects.toThrow(ownersOnly);
      expect(await requests()).toBe(had);
      expect(did[door]((await whole(id)) as never)).toBe(false);
    }
  );

  it.each(DOORS)(
    "an agent's %s asked from no space is refused, and nothing is filed",
    async (door) => {
      const id = await filed();
      const had = await requests();
      await expect(agentAt(door, id, [EDITOR, AGENT, null])).rejects.toThrow();
      expect(await requests()).toBe(had);
      expect(did[door]((await whole(id)) as never)).toBe(false);
    }
  );

  // The two tools an agent deletes and moves with, as its door calls them.
  it.each([
    ["a viewer of the project, by their key", VIEWER, null, MINE],
    ["an editor of the project, by their key", EDITOR, null, MONEY],
    ["an editor's agent", EDITOR, AGENT, MONEY],
  ] as const)(
    "%s neither deletes nor moves it with the tools",
    async (_who, userId, agentUserId, target) => {
      const { entityHandlers } = await import("../mcp/handlers/entity.js");
      const { workspaceHandlers } =
        await import("../mcp/handlers/workspace.js");
      const { createHubProtocolCaller } =
        await import("../mcp/handlers/shared.js");
      const scopes = [
        "mcp.read",
        "mcp.write",
        "hub-protocol.read",
        "hub-protocol.write",
      ];
      const lensCaller = await createHubProtocolCaller(
        userId,
        scopes,
        agentUserId ?? undefined
      );
      const id = await filed();
      const before = await whole(id);
      const had = await requests();
      for (const [toolName, tool, args] of [
        [
          "synap_delete_entity",
          entityHandlers.synap_delete_entity,
          { entityId: id },
        ],
        [
          "synap_move_entities",
          workspaceHandlers.synap_move_entities,
          { entityIds: [id], workspaceId: target },
        ],
      ] as const) {
        const call = () =>
          tool({
            toolName,
            args,
            userId,
            agentUserId,
            apiKeyScopes: scopes,
            lensCaller,
            caller: lensCaller,
          } as never);
        const said = await (
          agentUserId ? runWithActingAgent(agentUserId, call) : call()
        ).then(
          (out) => JSON.stringify(out),
          (err: unknown) => String(err)
        );
        expect(said, toolName).toContain("Only Olive can change this record");
      }
      expect(await whole(id)).toEqual(before);
      expect(await requests()).toBe(had);
    }
  );

  it("several at once are refused too, a person's and an agent's", async () => {
    const ids = [await filed(), await filed()];
    const items = ids.map((id) => ({ id, patch: { title: change.title } }));
    const had = await requests();
    const agents = await as(EDITOR, AGENT, TEAM);
    for (const out of [
      await runWithActingAgent(AGENT, () => agents.updateMany({ items })),
      await (await as(EDITOR)).updateMany({ items }),
    ]) {
      expect(out).toMatchObject({ applied: [], proposed: null, skipped: [] });
      expect(out.denied.map((d) => d.id)).toEqual(ids);
      for (const one of out.denied) expect(one.reason).toMatch(ownersOnly);
    }
    expect(await requests()).toBe(had);
  });

  it("a record one's own agent made is one's own; a colleague's agent's is not", async () => {
    const mine = await filed();
    const theirs = await filed();
    await q(`update entities set user_id = $1 where id = $2`, [AGENT, mine]);
    await q(`update entities set user_id = $1 where id = $2`, [
      ADMIN_AGENT,
      theirs,
    ]);
    const editor = await as(EDITOR);
    await editor.update({ id: mine, ...change });
    expect((await rowOf(mine)).title).toBe(change.title);
    await editor.delete({ id: mine });
    expect((await rowOf(mine)).deleted).toBe(true);
    await expect(editor.delete({ id: theirs })).rejects.toThrow(
      /^Only .* can change this record/
    );
  });

  describe("do not contact", () => {
    const optOut = { properties: { doNotContact: true } };
    /** A person the owner keeps: in a project, or used by the editor's space. */
    const somebody = async (reach: "project" | "home" | "role") => {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, home_workspace_id, profile_id, type, title, properties)
         values ($1, $2, $3, $4, 'person', 'Ada', '{"phone": "1"}')`,
        [id, OWNER, reach === "home" ? TEAM : null, PERSON_KIND]
      );
      if (reach === "project")
        await q(
          `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
           values ($1, $2, $3, $4, 'belongs_to_project')`,
          [randomUUID(), OWNER, id, PROJECT]
        );
      if (reach === "role")
        await q(
          `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata)
           values ($1, $2, $3, $4, $5, '{}', '{}')`,
          [randomUUID(), id, LEAD, OWNER, TEAM]
        );
      return id;
    };
    const fields = async (id: string) =>
      ((await whole(id)) as { properties: Record<string, unknown> }).properties;

    it.each(["project", "home", "role"] as const)(
      "holds at once for whoever edits where they reach the person (%s), and says who noted it",
      async (reach) => {
        // The day is the person's, not UTC's: one of these two is on another.
        const zone = ["Pacific/Kiritimati", "Pacific/Pago_Pago"].find(
          (tz) => todayInTimeZone(tz) !== todayInTimeZone("UTC")
        )!;
        await q(`update users set timezone = $2 where id = $1`, [EDITOR, zone]);
        for (const agent of [undefined, AGENT]) {
          const id = await somebody(reach);
          const caller = await as(EDITOR, agent, TEAM);
          const run = () =>
            caller.update({
              id,
              ...optOut,
              ...(agent
                ? { agentUserId: agent, source: "agent" as const }
                : {}),
            });
          const out = await (agent ? runWithActingAgent(agent, run) : run());
          expect(out).toMatchObject({ status: "updated" });
          expect(await fields(id)).toEqual({
            phone: "1",
            doNotContact: true,
            doNotContactReason: "Noted by Eddy",
            doNotContactSince: todayInTimeZone(zone),
          });
          expect((await rowOf(id)).user_id).toBe(OWNER);
        }
      }
    );

    it("not for somebody who only reads there, nor for anything besides", async () => {
      for (const reach of ["project", "home", "role"] as const) {
        const id = await somebody(reach);
        await expect(
          (await as(VIEWER, undefined, TEAM)).update({ id, ...optOut })
        ).rejects.toThrow();
        await expect(
          (await as(EDITOR, undefined, TEAM)).update({
            id,
            properties: { doNotContact: true, phone: "2" },
          })
        ).rejects.toThrow();
        expect(await fields(id)).toEqual({ phone: "1" });
      }
    });

    it("lifting it, or rewriting why, stays its owner's", async () => {
      const id = await somebody("project");
      const editor = await as(EDITOR, undefined, TEAM);
      await editor.update({ id, ...optOut });
      const noted = await fields(id);
      for (const properties of [
        { doNotContact: false },
        { doNotContact: true, doNotContactReason: "never mind" },
      ])
        await expect(editor.update({ id, properties })).rejects.toThrow(
          ownersOnly
        );
      const had = await requests();
      await expect(
        runWithActingAgent(AGENT, async () =>
          (await as(EDITOR, AGENT, TEAM)).update({
            id,
            properties: { doNotContact: false },
            agentUserId: AGENT,
            source: "agent",
          })
        )
      ).rejects.toThrow(ownersOnly);
      expect(await requests()).toBe(had);
      expect(await fields(id)).toEqual(noted);
      await (
        await as(OWNER)
      ).update({ id, properties: { doNotContact: false } });
      expect((await fields(id)).doNotContact).toBe(false);
    });
  });

  it("its owner is not named to somebody who shares nothing with them", async () => {
    const { ownerDecidesMessage } =
      await import("../../utils/record-write-rule.js");
    const record = { userId: OWNER, workspaceId: null };
    expect(await ownerDecidesMessage(record, EDITOR)).toContain("Olive");
    expect(await ownerDecidesMessage(record, randomUUID())).toBe(
      "Only its owner can change this record. Ask them, or have it put into a space you share."
    );
  });

  it.each(["delete", "restore", "look", "move"] as const)(
    "a pod admin's agent asks for a %s, and somebody may approve it",
    async (door) => {
      const id = await filed();
      const out = await agentAt(door, id, [ADMIN, ADMIN_AGENT, POD]);
      expect(out.status).toBe("proposed");
      expect(did[door]((await whole(id)) as never)).toBe(false);
      expect(await decidedBySomebody(out.proposalId)).toBe(ADMIN);
      expect(did[door]((await whole(id)) as never)).toBe(true);
    }
  );

  it("its owner deletes it, brings it back and moves it", async () => {
    const id = await filed();
    const owner = await as(OWNER);
    await owner.delete({ id });
    expect((await rowOf(id)).deleted).toBe(true);
    await owner.restore({ id });
    expect((await rowOf(id)).deleted).toBe(false);
    const out = await owner.moveToWorkspace({
      entityIds: [id],
      workspaceId: MONEY,
    });
    expect(out.moved).toEqual([id]);
    expect(await rowOf(id)).toEqual(AS_MADE);
  });
});

describe("a record that left the space the decision was made in", () => {
  /** Moved between the door's read and its write. */
  const movesMeanwhile = (id: string) =>
    vi.mocked(auditLog).mockImplementationOnce(async () => {
      await q(`update entities set workspace_id = $1 where id = $2`, [
        ELSEWHERE,
        id,
      ]);
      return null as never;
    });

  it("is not deleted", async () => {
    const id = await invoice(MONEY);
    movesMeanwhile(id);
    await expect((await as(OWNER)).delete({ id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: ELSEWHERE });
  });

  it("is not moved again", async () => {
    const id = await invoice(MONEY);
    movesMeanwhile(id);
    const out = await (
      await as(OWNER)
    ).moveToWorkspace({ entityIds: [id], workspaceId: OPEN });
    expect(out.moved).toEqual([]);
    expect(out.errors).toHaveLength(1);
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: ELSEWHERE });
  });
});
