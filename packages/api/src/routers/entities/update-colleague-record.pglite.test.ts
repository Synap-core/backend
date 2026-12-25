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
import { describe, it, expect, beforeAll, vi } from "vitest";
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
import { entitiesRouter } from "../entities.js";

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
const OUTSIDER = randomUUID();
const AGENT = randomUUID(); // the editor's
const MONEY = randomUUID();
const ELSEWHERE = randomUUID();
const OPEN = randomUUID(); // every pod member reads it
const PROJECT = randomUUID();
const KIND = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, EDITOR, VIEWER, OUTSIDER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, EDITOR]
  );
  for (const [ws, name] of [
    [MONEY, "Money"],
    [ELSEWHERE, "Elsewhere"],
    [OPEN, "Client work"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [ws, name, OWNER]
    );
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
  for (const user of [OWNER, EDITOR])
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), PROJECT, user]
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

const as = async (userId: string) =>
  entitiesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: MONEY,
  } as never);
const change = { title: "Invoice 12b", properties: { amount: 250 } };
const CHANGED = { ...AS_MADE, title: "Invoice 12b", amount: "250" };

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
  });

  it("somebody outside the space does not find it", async () => {
    const id = await invoice(MONEY);
    await expect(
      (await as(OUTSIDER)).update({ id, ...change })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await rowOf(id)).toEqual(AS_MADE);
  });

  it("somebody who may only read a space open to the pod is refused in words", async () => {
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
      message: expect.stringContaining(
        "Only the person this record belongs to"
      ),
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

    const db = (await h.init()) as typeof import("@synap/database").db;
    const [proposal] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, out.proposalId!));
    await dispatchProposalApproval(
      {
        proposal,
        payload: proposal!.data,
        userId: EDITOR,
        input: { proposalId: proposal!.id },
        ctx: { db, authenticated: true, userId: EDITOR },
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
    expect(await rowOf(id)).toEqual(CHANGED);
  });

  it("an editor still only asks to delete it", async () => {
    const id = await invoice(MONEY);
    const out = await (await as(EDITOR)).delete({ id });
    expect(out).toMatchObject({ status: "proposed" });
    expect(await rowOf(id)).toEqual(AS_MADE);
  });

  it("is not written once it left the space the change was decided in", async () => {
    const id = await invoice(ELSEWHERE);
    const db = (await h.init()) as typeof import("@synap/database").db;
    const repository = new EntityRepository(db as never, eventRepository);
    await expect(
      repository.update(id, change, EDITOR, undefined, { spaceId: MONEY })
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

  it("a member of its home space does not find it to change", async () => {
    const id = await invoice(null);
    await expect(
      (await as(EDITOR)).update({ id, ...change })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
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
      message: expect.stringContaining(
        "Only the person this record belongs to"
      ),
    });
    expect(await rowOf(id)).toEqual({ ...AS_MADE, workspace_id: null });
  });
});
