/**
 * A yes makes the act happen: every act on a record that can wait for a yes,
 * asked at its real door and approved at the door a person uses, by each of
 * the people who may say it. The request reads approved only when the record
 * shows it, and no second request appears.
 *
 * A yes to one's own request goes only as far as one's own role: the request
 * then stays open, as it was, for somebody else.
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

import { runWithActingAgent, runWithApprovedAct } from "@synap/database";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../entities.js";
import { proposalsRouter } from "../proposals.js";
import { relationsRouter } from "../relations.js";
import { runApprovedAct } from "../../services/proposals/approved-act.js";

const [OWNER, ADMIN, EDITOR, EDITOR_2, VIEWER, MAKER] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];
const [MONEY, OTHER, KIND, LEAD] = Array.from({ length: 4 }, () =>
  randomUUID()
) as [string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What a link's ON CONFLICT names.
  await h.client!.exec(linksUniqueEdgeDdl());
  for (const id of [OWNER, ADMIN, EDITOR, EDITOR_2, VIEWER, MAKER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(`update users set name = 'Olive' where id = $1`, [OWNER]);
  await q(`update users set name = 'Ada' where id = $1`, [ADMIN]);
  for (const ws of [MONEY, OTHER]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
      [ws, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [ADMIN, "admin"],
      [EDITOR, "editor"],
      [EDITOR_2, "editor"],
      // A viewer where the record is kept, an editor where it may go.
      [VIEWER, ws === MONEY ? "viewer" : "editor"],
      [MAKER, "viewer"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), ws, user, role]
      );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true),
            ($2, 'lead', 'Lead', 'system', 'role', 'pod', true)`,
    [KIND, LEAD]
  );
}, 120_000);

const ctxOf = async (userId: string, agentUserId?: string) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: MONEY,
    ...(agentUserId ? { agentUserId } : {}),
  }) as never;
/** Each request has an agent of its own: one may have ten waiting. */
async function agentOf(person: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, $2, 'agent', $3, 'claude-code')`,
    [id, `${id}@x.test`, person]
  );
  return id;
}
/** An invoice of the maker's, who only reads the space. */
async function invoice(deleted = false): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, deleted_at)
     values ($1, $2, $3, $4, 'invoice', 'Invoice 12', '{"amount": 100}', $5)`,
    [id, MAKER, MONEY, KIND, deleted ? new Date().toISOString() : null]
  );
  return id;
}
const one = async (sql: string, id: string) =>
  (await q<{ v: unknown }>(sql, [id]))[0]?.v;
const TITLE = `select title as v from entities where id = $1`;
const GONE = `select deleted_at is not null as v from entities where id = $1`;

type Asked = { proposalId?: string; [key: string]: unknown };
type Entities = ReturnType<typeof entitiesRouter.createCaller>;
/** What one act is asked with, and how the record shows it happened. */
interface Act {
  trashed?: boolean;
  /** Who asks: a viewer, unless the door wants somebody who writes there. */
  asker?: string;
  ask: (records: Entities, id: string, ctx: never) => Promise<unknown>;
  happened: (id: string) => Promise<unknown>;
}
const ACTS: Record<string, Act> = {
  delete: {
    ask: (records, id) => records.delete({ id }),
    happened: (id) => one(GONE, id),
  },
  restore: {
    trashed: true,
    ask: (records, id) => records.restore({ id }),
    happened: async (id) => !(await one(GONE, id)),
  },
  move: {
    ask: async (records, id) =>
      (await records.moveToWorkspace({ entityIds: [id], workspaceId: OTHER }))
        .proposed[0],
    happened: async (id) =>
      (await one(
        `select workspace_id as v from entities where id = $1`,
        id
      )) === OTHER,
  },
  look: {
    ask: (records, id) =>
      records.setEntityRenderer({
        entityId: id,
        ref: { kind: "cell", cellKey: "entity-card" },
      }),
    happened: (id) =>
      one(
        `select system_data::text like '%entity-card%' as v from entities where id = $1`,
        id
      ),
  },
  role: {
    ask: (records, id) =>
      records.attachFacet({ entityId: id, profileSlug: "lead" }),
    happened: (id) =>
      one(
        `select count(*)::int = 1 as v from entity_facets where entity_id = $1 and deleted_at is null`,
        id
      ),
  },
  unlink: {
    asker: EDITOR,
    ask: async (_records, id, ctx) => {
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
         values ($1, $2, $3, $1, $4, 'relates_to')`,
        [id, EDITOR, MONEY, randomUUID()]
      );
      return relationsRouter.createCaller(ctx).delete({ id });
    },
    happened: async (id) =>
      (await one(
        `select count(*)::int as v from relations where id = $1`,
        id
      )) === 0,
  },
};

const requestsOn = async () =>
  await q<{ id: string; status: string }>(
    `select id, status from proposals order by created_at`
  );
const statusOf = (id: string) =>
  one(`select status as v from proposals where id = $1`, id);
const approve = async (userId: string, proposalId: string) =>
  proposalsRouter.createCaller(await ctxOf(userId)).approve({ proposalId });

/** `person` asks, themselves or through an agent of theirs. */
async function asked(act: Act, person: string, through?: "agent") {
  const id = await invoice(act.trashed);
  const agent = through ? await agentOf(person) : undefined;
  const ctx = await ctxOf(person, agent);
  const ask = () => act.ask(entitiesRouter.createCaller(ctx), id, ctx);
  const out = (await (agent ? runWithActingAgent(agent, ask) : ask())) as Asked;
  expect(out?.proposalId, JSON.stringify(out)).toEqual(expect.any(String));
  expect(await act.happened(id)).toBeFalsy();
  return { id, proposalId: out.proposalId! };
}

describe.each(Object.keys(ACTS))("%s, asked for by a colleague", (name) => {
  const act = ACTS[name]!;
  const asker = act.asker ?? VIEWER;

  it.each([
    ["the owner of the space", OWNER],
    ["an admin of the space", ADMIN],
  ])("happens on the yes of %s, once", async (_who, userId) => {
    const { id, proposalId } = await asked(act, asker);
    const before = (await requestsOn()).length;
    await approve(userId, proposalId);
    expect(await act.happened(id)).toBe(true);
    expect(await statusOf(proposalId)).toBe("approved");
    expect(await requestsOn()).toHaveLength(before);
  });

  it("does not happen on the yes of its owner, who only reads the space", async () => {
    const { id, proposalId } = await asked(act, asker);
    await expect(approve(MAKER, proposalId)).rejects.toThrow();
    expect(await act.happened(id)).toBeFalsy();
    expect(await statusOf(proposalId)).toBe("pending");
  });
});

describe("a yes to one's own request", () => {
  it.each([
    ["an admin's deletion", "delete", ADMIN],
    ["an editor's deletion", "delete", EDITOR],
    ["an admin's unlinking", "unlink", ADMIN],
  ])("%s stays open for somebody else", async (_what, name, asker) => {
    const act = ACTS[name]!;
    const { id, proposalId } = await asked(act, asker);
    const before = await requestsOn();
    // Who else can decide it is said by name.
    await expect(approve(asker, proposalId)).rejects.toThrow(
      /stays open for .*Olive.* to decide/
    );
    expect(await act.happened(id)).toBeFalsy();
    expect(await requestsOn()).toEqual(before);

    await approve(OWNER, proposalId);
    expect(await act.happened(id)).toBe(true);
    expect(await statusOf(proposalId)).toBe("approved");
  });

  // What an agent asks is filed in its person's session, and only who reads
  // that session decides it: so nobody else is named.
  it.each([
    ["an admin's agent's deletion", "delete", ADMIN],
    ["an editor's agent's deletion", "delete", EDITOR],
    ["an admin's agent's unlinking", "unlink", ADMIN],
  ])("%s does not happen on that person's yes", async (_what, name, asker) => {
    const act = ACTS[name]!;
    const { id, proposalId } = await asked(act, asker, "agent");
    const before = await requestsOn();
    const told = await approve(asker, proposalId).then(
      () => "done",
      (err: unknown) => String(err)
    );
    expect(told).toContain("nobody else can decide it as it stands");
    expect(told).not.toMatch(/Olive|Ada/);
    expect(await act.happened(id)).toBeFalsy();
    expect(await requestsOn()).toEqual(before);
  });

  it("an editor's agent's role is the editor's own to say yes to", async () => {
    // An agent gives a role without asking, unless the pod says to ask.
    await q(
      `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by, created_at)
       values ($1, 'any', 'pod', 'action', 'facet.attach', 'propose', $2, now())`,
      [randomUUID(), OWNER]
    );
    try {
      const { id, proposalId } = await asked(ACTS.role!, EDITOR, "agent");
      await approve(EDITOR, proposalId);
      expect(await ACTS.role!.happened(id)).toBe(true);
      expect(await statusOf(proposalId)).toBe("approved");
    } finally {
      await q(`delete from governance_rules`);
    }
  });
});

it("somebody who asked and left the space since is told no names", async () => {
  const LEAVER = randomUUID();
  await q(
    `insert into users (id, email, user_type) values ($1, 'leaver@x.test', 'human')`,
    [LEAVER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), MONEY, LEAVER]
  );
  const act = ACTS.delete!;
  const { id, proposalId } = await asked(act, LEAVER);
  await q(`delete from workspace_members where user_id = $1`, [LEAVER]);
  const told = await approve(LEAVER, proposalId).then(
    () => "done",
    (err: unknown) => String(err)
  );
  expect(told).toContain("stays open for somebody who may decide it");
  expect(told).not.toMatch(/Olive|Ada/);
  expect(await act.happened(id)).toBe(false);
  expect(await statusOf(proposalId)).toBe("pending");
});

it("where any editor may decide, one editor's yes deletes what another asked to delete, never their own", async () => {
  const act = ACTS.delete!;
  const theirs = await asked(act, EDITOR);
  // By default an editor does not decide.
  await expect(approve(EDITOR_2, theirs.proposalId)).rejects.toThrow();
  expect(await act.happened(theirs.id)).toBe(false);

  const policy = (settings: object) =>
    q(`update workspaces set settings = $2 where id = $1`, [
      MONEY,
      JSON.stringify(settings),
    ]);
  await policy({ aiGovernance: { proposalApprovalPolicy: "any_editor" } });
  try {
    await expect(approve(EDITOR, theirs.proposalId)).rejects.toThrow();
    expect(await act.happened(theirs.id)).toBe(false);
    await approve(EDITOR_2, theirs.proposalId);
    expect(await act.happened(theirs.id)).toBe(true);
    expect(await statusOf(theirs.proposalId)).toBe("approved");
  } finally {
    await policy({});
  }
});

it("where any editor may decide, an editor who may decide it is named too", async () => {
  const policy = (settings: object) =>
    q(`update workspaces set settings = $2 where id = $1`, [
      MONEY,
      JSON.stringify(settings),
    ]);
  const refusal = (proposalId: string) =>
    approve(EDITOR, proposalId).then(
      () => "done",
      (err: unknown) => String(err)
    );
  await q(`update users set name = 'Bea' where id = $1`, [EDITOR_2]);
  try {
    const act = ACTS.delete!;
    const mine = await asked(act, EDITOR);
    // By default an editor does not decide, and is not named.
    expect(await refusal(mine.proposalId)).toContain(
      "stays open for Ada or Olive to decide"
    );
    await policy({ aiGovernance: { proposalApprovalPolicy: "any_editor" } });
    expect(await refusal(mine.proposalId)).toContain(
      "stays open for Ada or Bea or Olive to decide"
    );
    expect(await act.happened(mine.id)).toBe(false);
    // The person named can decide it.
    await approve(EDITOR_2, mine.proposalId);
    expect(await act.happened(mine.id)).toBe(true);
  } finally {
    await policy({});
    await q(`update users set name = null where id = $1`, [EDITOR_2]);
  }
});

describe("a change a viewer asks for", () => {
  const change = {
    ask: async (records: Entities, ids: string[]) =>
      ids.length === 1
        ? records.update({ id: ids[0]!, title: "Changed" })
        : records.updateMany({
            items: ids.map((id) => ({ id, patch: { title: "Changed" } })),
          }),
  };
  it.each([
    ["one record", 1],
    ["several at once", 2],
  ])("%s: not on their own yes, on an admin's", async (_what, n) => {
    const ids = await Promise.all(Array.from({ length: n }, () => invoice()));
    const out = await change.ask(
      entitiesRouter.createCaller(await ctxOf(VIEWER)),
      ids
    );
    const before = await requestsOn();
    const request = before.at(-1)!;
    expect(request.status, JSON.stringify(out)).toBe("pending");
    await expect(approve(VIEWER, request.id)).rejects.toThrow();
    for (const id of ids) expect(await one(TITLE, id)).toBe("Invoice 12");
    expect(await requestsOn()).toEqual(before);

    await approve(ADMIN, request.id);
    for (const id of ids) expect(await one(TITLE, id)).toBe("Changed");
    expect(await statusOf(request.id)).toBe("approved");
  });
});

it("a merge happens on an admin's yes", async () => {
  const [winner, loser, proposalId] = [
    await invoice(),
    await invoice(),
    randomUUID(),
  ];
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data)
     values ($1, $2, 'entity', $3, 'merge', 'pending', $4)`,
    [
      proposalId,
      MONEY,
      winner,
      JSON.stringify({
        winnerId: winner,
        loserId: loser,
        confidence: 1,
        method: "manual",
        sourceId: MAKER,
      }),
    ]
  );
  await approve(ADMIN, proposalId);
  expect(await one(GONE, loser)).toBe(true);
  expect(await statusOf(proposalId)).toBe("approved");
});

it("an approved deletion lets an admin delete that record in that space, nothing else", async () => {
  const [approved, another] = [await invoice(), await invoice()];
  const act = { subjectType: "entity", action: "delete", targetId: approved };
  const records = entitiesRouter.createCaller(await ctxOf(ADMIN));
  const under = (over: object, id: string) =>
    runWithApprovedAct({ ...act, workspaceId: MONEY, ...over }, () =>
      records.delete({ id })
    );
  expect(await under({}, another)).toMatchObject({ status: "proposed" });
  expect(await under({ workspaceId: OTHER }, approved)).toMatchObject({
    status: "proposed",
  });
  expect(await one(GONE, approved)).toBe(false);
  expect(await under({}, approved)).toMatchObject({ status: "deleted" });
  expect(await one(GONE, another)).toBe(false);
});

describe("a yes to what one's own AI asked for", () => {
  /** VIEWER's seat in the space answers as a Member's: a change asks first. */
  const MEMBER = VIEWER;
  /** Is this person's yes to a request of their own (or `asker`'s) AI enough? */
  const yes = async (
    person: string,
    kind: string,
    over: {
      asker?: string;
      workspaceId?: string | null;
      targetId?: string;
      projectId?: string;
    } = {}
  ) => {
    const [targetType, proposalType] = kind.split("/") as [string, string];
    const targetId = over.targetId ?? randomUUID();
    const run = vi.fn(async () => "ran");
    const out = await runApprovedAct(
      {
        id: randomUUID(),
        sessionId: null,
        targetType,
        targetId,
        proposalType,
        workspaceId: over.workspaceId === undefined ? MONEY : over.workspaceId,
        agentUserId: await agentOf(over.asker ?? person),
        data: {
          data: {
            id: targetId,
            ...(over.projectId ? { projectId: over.projectId } : {}),
          },
        },
      },
      person,
      run
    ).catch((err: Error) => err.message);
    expect(run).toHaveBeenCalledTimes(out === "ran" ? 1 : 0);
    return out;
  };

  it.each([
    "document/create",
    "document/update",
    "view/create",
    "view/update",
    "playbook/create",
    // A kind nobody listed asks too.
    "something_new/create",
  ])("%s in a shared space: a Member's own yes is not enough", async (kind) => {
    expect(await yes(MEMBER, kind)).toMatch(/stays open/);
    // Somebody else's yes is; and an editor's role does it alone.
    expect(await yes(OWNER, kind, { asker: MEMBER })).toBe("ran");
    expect(await yes(EDITOR, kind)).toBe("ran");
    // Nobody shares it: in no space, their own yes is enough.
    expect(await yes(MEMBER, kind, { workspaceId: null })).toBe("ran");
  });

  it.each([
    "focus_session/update",
    "personality/update",
    "capability/capability.run",
    "track/playbook.stage_gate",
  ])("%s is their own to decide", async (kind) => {
    expect(await yes(MEMBER, kind)).toBe("ran");
  });

  it("alone in the space, their own yes is enough", async () => {
    const alone = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Mine', $2, '{}'::jsonb)`,
      [alone, MEMBER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
      [randomUUID(), alone, MEMBER]
    );
    expect(await yes(MEMBER, "document/create", { workspaceId: alone })).toBe(
      "ran"
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), alone, EDITOR]
    );
    expect(
      await yes(MEMBER, "document/create", { workspaceId: alone })
    ).toMatch(/stays open/);
  });

  describe("on a project", () => {
    const PROJECT = randomUUID();
    const DOC = randomUUID();
    let record: string;
    beforeAll(async () => {
      const asks = randomUUID();
      await q(
        `insert into grant_roles (id, name, permissions, for_people, base, acts, came_from)
         values ($1, 'Asks here', ARRAY['entity.*.read','entity.*.create','entity.*.update']::text[],
                 true, 'editor', '{"record.change":"asks_first"}'::jsonb, 'person')`,
        [asks]
      );
      await q(
        `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site')`,
        [PROJECT, OWNER, MONEY]
      );
      await q(
        `insert into project_members (id, project_id, user_id, role, team_role_id)
         values ($1, $2, $3, 'editor', null), ($4, $2, $5, 'editor', $6)`,
        [randomUUID(), PROJECT, MEMBER, randomUUID(), EDITOR_2, asks]
      );
      record = await invoice();
      await q(
        `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
         values ($1, $2, $3, 'Notes', 'markdown', 1, 1)`,
        [DOC, OWNER, MONEY]
      );
      await q(`update entities set document_id = $1 where id = $2`, [
        DOC,
        record,
      ]);
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, 'belongs_to_project')`,
        [randomUUID(), OWNER, record, PROJECT]
      );
    });

    it("a document a Member edits directly there needs no second yes; a record does", async () => {
      expect(await yes(MEMBER, "document/update", { targetId: DOC })).toBe(
        "ran"
      );
      expect(await yes(MEMBER, "entity/update", { targetId: record })).toMatch(
        /stays open/
      );
    });

    it("a role there that asks first holds for a record and a view of the project, not for others", async () => {
      expect(
        await yes(EDITOR_2, "entity/update", { targetId: record })
      ).toMatch(/stays open/);
      expect(
        await yes(EDITOR_2, "entity/update", { targetId: await invoice() })
      ).toBe("ran");
      expect(
        await yes(EDITOR_2, "view/create", { projectId: PROJECT })
      ).toMatch(/stays open/);
      expect(await yes(EDITOR_2, "view/create")).toBe("ran");
    });
  });
});
