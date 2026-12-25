/**
 * Approved creates written during the yes: a link, a relation, a cell, a
 * project's member. The request reads approved only after the write, the row is
 * the person's it was filed for, and a write that is not allowed any more
 * leaves the request failed with nothing written.
 *
 * Requests are stored as their doors store them and approved at the door a
 * person uses, on PGlite. Stubbed: storage, side effects, the event log.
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
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    scopedProcedure: () => t.procedure,
  };
});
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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../proposals.js";

const [OWNER, ADMIN, EDITOR, VIEWER, SPACE, KIND] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
  ]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [user, `${user}@x.test`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values ($1, 'relates_to', 'Relates to', null, $2)`,
    [randomUUID(), OWNER]
  );
}, 120_000);

const approve = async (userId: string, proposalId: string) =>
  proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: SPACE,
    } as never)
    .approve({ proposalId });

/** What `person` asked for, waiting. */
async function asked(
  person: string,
  targetType: string,
  data: Record<string, unknown>,
  agent: string | null = null
): Promise<string> {
  const id = randomUUID();
  const targetId = (data.id as string | undefined) ?? randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, data, agent_user_id)
     values ($1, $2, $3, $4, 'create', 'pending', $5, $5, $6::jsonb, $7)`,
    [
      id,
      SPACE,
      targetType,
      targetId,
      person,
      JSON.stringify({
        requestId: randomUUID(),
        source: "user",
        sourceId: person,
        workspaceId: SPACE,
        targetType,
        targetId,
        changeType: "create",
        data,
      }),
      agent,
    ]
  );
  return id;
}
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  )[0]!.status;

/** An invoice in the space, or one its owner alone sees. */
async function record(owner: string, shared = true): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'invoice', 'Invoice', '{}'::jsonb)`,
    [id, owner, shared ? SPACE : null, KIND]
  );
  return id;
}

describe("an approved link", () => {
  const link = (fromId: string, toId: string) => ({
    fromType: "entity",
    fromId,
    toType: "entity",
    toId,
    linkType: "about",
  });
  const links = (fromId: string) =>
    q(`select to_id, created_by, state from links where from_id = $1`, [
      fromId,
    ]);

  it("is written on the yes, for the person who asked", async () => {
    const [from, to] = [await record(EDITOR), await record(EDITOR)];
    const id = await asked(EDITOR, "link", link(from, to));
    await approve(ADMIN, id);
    expect(await links(from)).toEqual([
      { to_id: to, created_by: EDITOR, state: "active" },
    ]);
    expect(await statusOf(id)).toBe("approved");
  });

  it("to a record they cannot open is not written", async () => {
    const [from, to] = [await record(EDITOR), await record(OWNER, false)];
    const id = await asked(EDITOR, "link", link(from, to));
    await expect(approve(ADMIN, id)).rejects.toThrow();
    expect(await links(from)).toEqual([]);
    expect(await statusOf(id)).toBe("approval_failed");
  });

  it("that misses an end is not written", async () => {
    const from = await record(EDITOR);
    const id = await asked(EDITOR, "link", {
      ...link(from, ""),
    });
    await expect(approve(ADMIN, id)).rejects.toThrow();
    expect(await statusOf(id)).toBe("approval_failed");
  });
});

describe("an approved relation", () => {
  it("is written on the yes, with the id the request named", async () => {
    for (const person of [EDITOR, VIEWER]) {
      const [from, to] = [await record(EDITOR), await record(EDITOR)];
      const relationId = randomUUID();
      const id = await asked(person, "relation", {
        id: relationId,
        sourceEntityId: from,
        targetEntityId: to,
        type: "relates_to",
        metadata: { note: "by hand" },
      });
      const before = await q(`select id from proposals`);
      await approve(ADMIN, id);
      expect(
        await q(
          `select id, user_id, metadata from relations where source_entity_id = $1`,
          [from]
        )
      ).toEqual([
        { id: relationId, user_id: person, metadata: { note: "by hand" } },
      ]);
      expect(await statusOf(id)).toBe("approved");
      expect(await q(`select id from proposals`)).toHaveLength(before.length);
    }
  });
});

describe("an approved relation an agent asked for", () => {
  it("is written on its person's yes, and names the agent", async () => {
    const agent = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [agent, `${agent}@x.test`, EDITOR]
    );
    const [from, to] = [await record(EDITOR), await record(EDITOR)];
    const id = await asked(
      EDITOR,
      "relation",
      {
        id: randomUUID(),
        sourceEntityId: from,
        targetEntityId: to,
        type: "relates_to",
      },
      agent
    );
    await approve(EDITOR, id);
    expect(
      await q(
        `select user_id, agent_user_id from relations where source_entity_id = $1`,
        [from]
      )
    ).toEqual([{ user_id: EDITOR, agent_user_id: agent }]);
    expect(await statusOf(id)).toBe("approved");
  });
});

describe("an approved cell", () => {
  const cells = (name: string) =>
    q(`select id, user_id from cell_instances where name = $1`, [name]);
  const targetOf = async (id: string) =>
    (
      await q<{ target_id: string }>(
        `select target_id from proposals where id = $1`,
        [id]
      )
    )[0]!.target_id;

  it("keeps the id its request names, and a second yes makes no second cell", async () => {
    const id = await asked(EDITOR, "cell", { cellType: "clock", name: "Two" });
    const made = [{ id: await targetOf(id), user_id: EDITOR }];
    await approve(ADMIN, id);
    expect(await cells("Two")).toEqual(made);
    // The cell was written, closing the request failed.
    await q(`update proposals set status = 'approval_failed' where id = $1`, [
      id,
    ]);
    await approve(ADMIN, id);
    expect(await cells("Two")).toEqual(made);
    expect(await statusOf(id)).toBe("approved");
  });

  it("is not written for somebody who left the space", async () => {
    const gone = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [gone, `${gone}@x.test`]
    );
    const id = await asked(gone, "cell", { cellType: "clock", name: "Gone" });
    await expect(approve(ADMIN, id)).rejects.toThrow();
    expect(await cells("Gone")).toEqual([]);
    expect(await statusOf(id)).toBe("approval_failed");
  });

  it("shows only a page who asked can open", async () => {
    const page = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size)
       values ($1, $2, null, 'Page', 'html', 'k', 'k', 1)`,
      [page, OWNER]
    );
    const id = await asked(EDITOR, "cell", {
      cellType: "html-embed",
      name: "Page",
      sourceDocumentId: page,
    });
    await expect(approve(ADMIN, id)).rejects.toThrow();
    expect(await cells("Page")).toEqual([]);
  });

  it("is written on the yes", async () => {
    const id = await asked(EDITOR, "cell", {
      cellType: "clock",
      name: "Clock",
      config: { zone: "UTC" },
    });
    await approve(ADMIN, id);
    expect(
      await q(`select user_id, config from cell_instances where name = 'Clock'`)
    ).toEqual([{ user_id: EDITOR, config: { zone: "UTC" } }]);
    expect(await statusOf(id)).toBe("approved");
  });
});

describe("an approved project member", () => {
  const project = async (owner: string) => {
    const id = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Launch')`,
      [id, owner, SPACE]
    );
    return id;
  };
  const members = (projectId: string) =>
    q(`select user_id, role from project_members where project_id = $1`, [
      projectId,
    ]);

  it("is seated on the yes, once", async () => {
    const projectId = await project(EDITOR);
    const seat = { projectId, userId: VIEWER, role: "editor" };
    await approve(ADMIN, await asked(EDITOR, "projectMember", seat));
    await approve(ADMIN, await asked(EDITOR, "projectMember", seat));
    expect(await members(projectId)).toEqual([
      { user_id: VIEWER, role: "editor" },
    ]);
  });

  it("is not seated when who asked no longer administers the project", async () => {
    const projectId = await project(OWNER);
    const id = await asked(EDITOR, "projectMember", {
      projectId,
      userId: VIEWER,
      role: "viewer",
    });
    await expect(approve(ADMIN, id)).rejects.toThrow();
    expect(await members(projectId)).toEqual([]);
    expect(await statusOf(id)).toBe("approval_failed");
  });
});
