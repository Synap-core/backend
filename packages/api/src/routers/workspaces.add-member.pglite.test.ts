/**
 * Who adds people to a space: its owners and admins, by adding a member as by
 * sending an invite. At the real `workspaces.addMember` door with the real
 * gate, and at the real approval of a request, on PGlite.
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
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
vi.mock("../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { eq, proposals, runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { dispatchProposalApproval } from "./proposals/execution-registry.js";
import { registerApproveExecutors } from "./proposals/approve-executors.js";
import { workspacesRouter } from "./workspaces.js";

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const AGENT = randomUUID(); // the editor's
const SPACE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const person = async (): Promise<string> => {
  const id = randomUUID();
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    id,
    `${id}@x.test`,
  ]);
  return id;
};
const roleOf = async (userId: string) =>
  (
    await q<{ role: string }>(
      `select role from workspace_members where workspace_id = $1 and user_id = $2`,
      [SPACE, userId]
    )
  ).rows[0]?.role;
const as = async (userId: string) =>
  workspacesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: SPACE,
    session: { id: "s" },
  } as never);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, ADMIN, EDITOR])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, EDITOR]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [EDITOR, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  registerApproveExecutors();
}, 120_000);

const REFUSED = {
  code: "FORBIDDEN",
  message: "Only the space's owners and admins can add people to it.",
};

describe("adding a member", () => {
  it.each(["viewer", "editor", "owner"] as const)(
    "an editor adds nobody, as %s or otherwise",
    async (role) => {
      const added = await person();
      await expect(
        (await as(EDITOR)).addMember({
          workspaceId: SPACE,
          userId: added,
          role,
        })
      ).rejects.toMatchObject(REFUSED);
      expect(await roleOf(added)).toBeUndefined();
    }
  );

  it("an admin adds an editor, and no owner", async () => {
    const [editor, owner] = [await person(), await person()];
    const admin = await as(ADMIN);
    await admin.addMember({
      workspaceId: SPACE,
      userId: editor,
      role: "editor",
    });
    expect(await roleOf(editor)).toBe("editor");
    await expect(
      admin.addMember({ workspaceId: SPACE, userId: owner, role: "owner" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only an owner of the space can add another owner.",
    });
    expect(await roleOf(owner)).toBeUndefined();
  });

  it("the owner adds another owner", async () => {
    const added = await person();
    await (
      await as(OWNER)
    ).addMember({ workspaceId: SPACE, userId: added, role: "owner" });
    expect(await roleOf(added)).toBe("owner");
  });

  it("an invite is refused to an editor in the same words", async () => {
    await expect(
      (await as(EDITOR)).createInvite({
        type: "workspace",
        workspaceId: SPACE,
        email: "new@x.test",
        role: "viewer",
      })
    ).rejects.toMatchObject(REFUSED);
  });
});

describe("a request an editor's AI files", () => {
  type Proposal = typeof proposals.$inferSelect;
  const ask = async (added: string): Promise<Proposal> => {
    const out = (await runWithActingAgent(AGENT, async () =>
      (await as(EDITOR)).addMember({
        workspaceId: SPACE,
        userId: added,
        role: "viewer",
      })
    )) as { status: string; proposalId?: string };
    expect(out.status).toBe("proposed");
    const db = (await h.init()) as typeof import("@synap/database").db;
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, out.proposalId!));
    return row!;
  };
  /** `userId` says yes, through the dispatch both approve doors use. */
  const approve = async (proposal: Proposal, userId: string) => {
    const db = (await h.init()) as typeof import("@synap/database").db;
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

  it("the editor's yes adds nobody; an admin's does", async () => {
    const added = await person();
    const proposal = await ask(added);
    await expect(approve(proposal, EDITOR)).rejects.toMatchObject(REFUSED);
    expect(await roleOf(added)).toBeUndefined();
    await approve(await ask(added), ADMIN);
    expect(await roleOf(added)).toBe("viewer");
  });
});
