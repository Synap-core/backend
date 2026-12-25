/**
 * A colleague's AI asks for a change in a shared space, from the colleague's
 * own work session: may the owner of the space decide it, and see it?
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
  emitSideEffects: vi.fn(async () => undefined),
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
vi.mock("../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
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
  logEvent: vi.fn(async () => undefined),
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
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { dispatchProposalApproval } from "../proposals/execution-registry.js";
import { registerApproveExecutors } from "../proposals/approve-executors.js";
import { computeCanReviewApproval } from "../proposals/review-authority.js";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { auditLog } from "../../utils/audit-log.js";
import { entitiesRouter } from "../entities.js";
import { proposalsRouter } from "../proposals.js";

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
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
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(`update users set name = 'Olive' where id = $1`, [OWNER]);
  await q(`update users set name = 'Eddy' where id = $1`, [EDITOR]);
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN])
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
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
            ($2, 'person', 'Person', 'system', 'kind', 'pod', true)`,
    [LEAD, PERSON_KIND]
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

/** `userId` says yes at the door a person uses. */
const approveAtDoor = async (proposalId: string, userId: string) =>
  proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: null,
    } as never)
    .approve({ proposalId });

const PEOPLE = [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN];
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

const ALONE = randomUUID(); // the editor's session, in no space
const SHARED = randomUUID(); // the editor's session, in Money
beforeAll(async () => {
  for (const [id, ws] of [
    [ALONE, null],
    [SHARED, MONEY],
  ])
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, title) values ($1, $2, $3, 'Work', 'Work')`,
      [id, EDITOR, ws]
    );
});

/** The editor's agent asks to delete the owner's invoice in Money. */
const ask = async (sessionId: string | undefined) => {
  const id = await invoice(MONEY);
  const agent = await as(EDITOR, AGENT);
  const out = (await runWithActingAgent(AGENT, () =>
    agent.delete({ id, agentUserId: AGENT, source: "agent" })
  )) as { status: string; proposalId?: string };
  expect(out.status).toBe("proposed");
  // Which session it came from is what varies: the rest is as the door filed it.
  if (sessionId)
    await q(`update proposals set session_id = $2 where id = $1`, [
      out.proposalId,
      sessionId,
    ]);
  const proposal = await proposalOf(out.proposalId!);
  expect(proposal.workspaceId).toBe(MONEY);
  return { id, proposal };
};

describe.each<[string, string | undefined]>([
  ["the session the pod files it in by itself", undefined],
  ["the colleague's session in no space", ALONE],
  ["the colleague's session in that space", SHARED],
])("what a colleague's AI asks in a shared space, from %s", (_w, sessionId) => {
  it("the owner of the space may decide it", async () => {
    const { proposal } = await ask(sessionId);
    const { rows } = await q(
      `select id, user_id, workspace_id, metadata from focus_sessions where id = $1`,
      [proposal.sessionId]
    );
    const may = await mayDecide(proposal.id);
    expect({ session: rows[0] ?? null, may }).toMatchObject({
      may: expect.arrayContaining([OWNER]),
    });
  });

  it("the owner's yes at the door applies it", async () => {
    const { id, proposal } = await ask(sessionId);
    await approveAtDoor(proposal.id, OWNER);
    expect((await rowOf(id)).deleted).toBe(true);
  });

  it("the owner sees it waiting", async () => {
    const { proposal } = await ask(sessionId);
    const listed = await proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId: OWNER,
        workspaceId: MONEY,
      } as never)
      .list({ status: "pending" } as never);
    expect(JSON.stringify(listed)).toContain(proposal.id);
  });

  it("the colleague may decide what their own AI asked", async () => {
    const { proposal } = await ask(sessionId);
    expect(await mayDecide(proposal.id)).toContain(EDITOR);
  });
});
