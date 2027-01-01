/**
 * What an approval hands to the worker that writes (`handed-over.ts`): only
 * the pairs a door of the pod files, on the yes of somebody who may write the
 * very thing the worker will write.
 *
 * Real: the tables, the approve and reject doors, the review ladder and the
 * catch-all executor. Stood in for: the event log (what it is given is what
 * the worker gets; the worker itself is not run) and the presence proof.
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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  HANDED_OVER,
  NOT_HANDED_OVER,
  assertMayHandOver,
} from "../../services/proposals/handed-over.js";
import { SAYS_ANOTHER_ACT } from "../../services/proposals/request-door.js";
import { auditLog } from "../../utils/audit-log.js";
import { proposalsRouter } from "../proposals.js";

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
/** The maker writes in OURS, which is the manager's; THEIRS they only read. */
const [MAKER, MANAGER, POD_ADMIN] = ids(3) as [string, string, string];
const [OURS, THEIRS, POD_ADMIN_SPACE] = ids(3) as [string, string, string];
const [MY_VIEW, OUR_VIEW, THEIR_VIEW, PRIVATE_VIEW] = ids(4) as [
  string,
  string,
  string,
  string,
];
const [RECORD, RECORD_2, PRIVATE_RECORD] = ids(3) as [string, string, string];
const [MY_SESSION, THEIR_SESSION] = ids(2) as [string, string];
const [MY_PROJECT, THEIR_PROJECT] = ids(2) as [string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [MAKER, MANAGER, POD_ADMIN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  }
  for (const [id, slug, owner, settings] of [
    [OURS, null, MANAGER, "{}"],
    [THEIRS, null, MANAGER, '{"workspaceVisibility":"pod_visible"}'],
    [POD_ADMIN_SPACE, "pod-admin", POD_ADMIN, "{}"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Space', $2, $3, $4::jsonb)`,
      [id, owner, slug, settings]
    );
  for (const [space, user, role] of [
    [OURS, MANAGER, "owner"],
    [OURS, MAKER, "editor"],
    [THEIRS, MANAGER, "owner"],
    [POD_ADMIN_SPACE, POD_ADMIN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  for (const [id, user, space] of [
    [MY_VIEW, MAKER, null],
    [OUR_VIEW, MANAGER, OURS],
    [THEIR_VIEW, MANAGER, THEIRS],
    [PRIVATE_VIEW, MANAGER, null],
  ])
    await q(
      `insert into views (id, user_id, workspace_id, type, name) values ($1, $2, $3, 'table', 'View')`,
      [id, user, space]
    );
  for (const [id, user, space] of [
    [RECORD, MAKER, OURS],
    [RECORD_2, MANAGER, OURS],
    [PRIVATE_RECORD, MANAGER, null],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'note', 'Note', '{}')`,
      [id, user, space]
    );
  for (const [id, user] of [
    [MY_SESSION, MAKER],
    [THEIR_SESSION, MANAGER],
  ])
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1, $2, $3, 'Work', 'active')`,
      [id, user, OURS]
    );
  for (const [id, user, space] of [
    [MY_PROJECT, MAKER, OURS],
    [THEIR_PROJECT, MANAGER, THEIRS],
  ])
    await q(
      `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, $3, 'Project', 'active')`,
      [id, user, space]
    );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
  vi.mocked(auditLog).mockClear();
  vi.mocked(auditLog).mockImplementation(
    async () => ({ id: randomUUID() }) as never
  );
});

const as = async (userId: string) =>
  proposalsRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const statusOf = async (id: string) =>
  (
    await q<{ v: string }>(`select status as v from proposals where id = $1`, [
      id,
    ])
  )[0]?.v;
/** What the worker was handed: the pair, and the thing. */
const handedOver = () =>
  vi
    .mocked(auditLog)
    .mock.calls.map(([fact]) => fact)
    .filter((fact) => fact.phase === "validated")
    .map((fact) => [`${fact.subjectType}/${fact.action}`, fact.subjectId]);

interface Asked {
  data: Record<string, unknown>;
  /** The row's own thing; else the payload's `id`, as every door files it. */
  targetId?: string;
  /** Default: the space the maker writes in. */
  space?: string | null;
  /** It names a record they do not see: nobody decides it, so they take it back. */
  unseen?: true;
}
async function waiting(door: string, asked: Asked) {
  const [targetType, proposalType] = door.split("/");
  const id = randomUUID();
  const targetId =
    asked.targetId ?? (asked.data.id as string | undefined) ?? randomUUID();
  const workspaceId = asked.space === undefined ? OURS : asked.space;
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, now(), now())`,
    [
      id,
      targetType,
      proposalType,
      targetId,
      JSON.stringify({
        requestId: randomUUID(),
        sourceId: MAKER,
        targetType,
        changeType: proposalType,
        data: asked.data,
      }),
      workspaceId,
      MAKER,
    ]
  );
  return { id, targetId, workspaceId };
}

async function expectHandedOver(door: string, asked: Asked, approver = MAKER) {
  const { id, targetId } = await waiting(door, asked);
  await (await as(approver)).approve({ proposalId: id });
  expect(handedOver()).toEqual([[door, targetId]]);
  expect(await statusOf(id)).toBe("approved");
}

/** Refused at the approve door and by the check alone; still theirs to end. */
async function expectRefused(door: string, asked: Asked, approver = MAKER) {
  const { id, targetId, workspaceId } = await waiting(door, asked);
  await expect(
    assertMayHandOver(door, {
      proposal: { targetId, workspaceId, subjectUserId: MAKER },
      data: asked.data,
      approverId: approver,
    })
  ).rejects.toThrow();
  await expect(
    (await as(approver)).approve({ proposalId: id })
  ).rejects.toThrow();
  expect(handedOver()).toEqual([]);
  expect(await statusOf(id)).not.toBe("approved");
  const maker = await as(MAKER);
  if (asked.unseen) {
    await expect(maker.reject({ proposalId: id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await maker.withdraw({ proposalId: id });
    expect(await statusOf(id)).toBe("withdrawn");
    return;
  }
  await maker.reject({ proposalId: id });
  expect(await statusOf(id)).toBe("rejected");
}

const link = (over: Record<string, unknown> = {}): Asked => ({
  data: {
    title: "Add",
    fromType: "session",
    fromId: MY_SESSION,
    toType: "entity",
    toId: RECORD,
    linkType: "targets",
    metadata: { role: "input", via: "capture" },
    ...over,
  },
});
const relation = (over: Record<string, unknown> = {}): Asked => ({
  data: {
    id: randomUUID(),
    sourceEntityId: RECORD,
    targetEntityId: RECORD_2,
    type: "relates_to",
    resolvedWorkspaceId: OURS,
    ...over,
  },
});
const member = (projectId: string): Asked => ({
  data: { projectId, userId: MANAGER, role: "viewer" },
});
const cell = (over: Record<string, unknown> = {}): Asked => ({
  data: { cellType: "chart", userId: MAKER, workspaceId: OURS, ...over },
});
const named = (): Asked => ({ data: { id: randomUUID(), slug: "sees" } });

/** Per pair: what the maker may do themselves, and what they may not. */
const PAIRS: Record<
  string,
  { own: [string, Asked][]; notTheirs: [string, Asked][] }
> = {
  "view/update": {
    own: [
      ["their view", { data: { id: MY_VIEW, name: "New" }, space: null }],
      ["a view of their space", { data: { id: OUR_VIEW, name: "New" } }],
    ],
    notTheirs: [
      ["a view of another space", { data: { id: THEIR_VIEW, name: "New" } }],
      ["a person's own view", { data: { id: PRIVATE_VIEW, name: "New" } }],
      [
        "a person's own view, in no space",
        { data: { id: PRIVATE_VIEW, name: "New" }, space: null },
      ],
      ["a view that is gone", { data: { id: randomUUID(), name: "New" } }],
    ],
  },
  "link/create": {
    own: [
      ["a record given to their session", link()],
      [
        "one session of theirs and another",
        link({ toType: "session", toId: MY_SESSION, linkType: "promoted_to" }),
      ],
    ],
    notTheirs: [
      ["somebody else's session", link({ fromId: THEIR_SESSION })],
      [
        "a record they do not see",
        { ...link({ toId: PRIVATE_RECORD }), unseen: true },
      ],
      ["a type with a door of its own", link({ linkType: "assigned_to" })],
      ["a type no door files", link({ linkType: "belongs_to_project" })],
      [
        "a surface put on a record",
        link({ toType: "view", toId: MY_VIEW, linkType: "attaches" }),
      ],
      ["a document", link({ toType: "document", toId: randomUUID() })],
      ["a space where they hold no seat", { ...link(), space: THEIRS }],
    ],
  },
  "relation/create": {
    own: [
      ["two records they see", relation()],
      ["in no space, kept where they are", { ...relation(), space: null }],
    ],
    notTheirs: [
      [
        "a record they do not see",
        { ...relation({ targetEntityId: PRIVATE_RECORD }), unseen: true },
      ],
      ["a membership", relation({ type: "belongs_to_project" })],
      ["a sharing", relation({ type: "visible_to" })],
      ["one kept elsewhere", relation({ resolvedWorkspaceId: THEIRS })],
      ["a space where they hold no seat", { ...relation(), space: THEIRS }],
    ],
  },
  "projectMember/create": {
    own: [["their project", member(MY_PROJECT)]],
    notTheirs: [
      ["somebody else's project", member(THEIR_PROJECT)],
      ["a project that is gone", member(randomUUID())],
    ],
  },
  "relation_def/create": {
    own: [["their space", named()]],
    notTheirs: [
      ["another space", { ...named(), space: THEIRS }],
      ["no space", { ...named(), space: null }],
    ],
  },
  "cell/create": {
    own: [["their space", cell()]],
    notTheirs: [
      ["another space", { ...cell(), space: THEIRS }],
      ["no space", { ...cell(), space: null }],
      ["somebody else's name", cell({ userId: MANAGER })],
    ],
  },
  "command/execute": {
    own: [],
    notTheirs: [
      ["a command", { data: { command: "ls" } }],
      ["a command, in no space", { data: { command: "ls" }, space: null }],
    ],
  },
};

it("every pair of the table is here", () => {
  expect(Object.keys(PAIRS).sort()).toEqual(Object.keys(HANDED_OVER).sort());
});

describe.each(Object.entries(PAIRS))("%s", (door, { own, notTheirs }) => {
  if (own.length > 0)
    it.each(own)("is handed over: %s", async (_what, asked) => {
      await expectHandedOver(door, asked);
    });

  it.each(notTheirs)("is refused: %s", async (_what, asked) => {
    await expectRefused(door, asked);
  });

  it("runs nothing when its payload names another thing than its row", async () => {
    const [, asked] = own[0] ?? notTheirs[0]!;
    const { id } = await waiting(door, {
      ...asked,
      data: { ...asked.data, id: (asked.data.id as string) ?? randomUUID() },
      targetId: randomUUID(),
    });
    // Whoever may approve it otherwise.
    const who = door === "command/execute" ? POD_ADMIN : MAKER;
    await expect((await as(who)).approve({ proposalId: id })).rejects.toThrow(
      SAYS_ANOTHER_ACT
    );
    expect(handedOver()).toEqual([]);
    await (await as(MAKER)).reject({ proposalId: id });
    expect(await statusOf(id)).toBe("rejected");
  });
});

describe("the worker reads whose, where and which request from the row", () => {
  /** What the approved request gave the worker to read. */
  const read = async (asked: Asked, agent: string | null = null) => {
    const { id } = await waiting("cell/create", asked);
    await q(`update proposals set agent_user_id = $2 where id = $1`, [
      id,
      agent,
    ]);
    await (await as(MAKER)).approve({ proposalId: id });
    const [fact] = vi
      .mocked(auditLog)
      .mock.calls.map(([f]) => f)
      .filter((f) => f.phase === "validated");
    return { id, data: fact!.data as Record<string, unknown> };
  };

  it("a cell that names another space is made in its own", async () => {
    const { data } = await read(cell({ workspaceId: THEIRS }));
    expect(data.workspaceId).toBe(OURS);
  });

  it("another agent's name, or another request's, is left out", async () => {
    const agent = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
      [agent, `${agent}@x.test`, MAKER]
    );
    const named = cell({
      agentUserId: randomUUID(),
      sourceProposalId: randomUUID(),
    });
    const own = await read(named, agent);
    expect(own.data.agentUserId).toBe(agent);
    expect(own.data.sourceProposalId).toBe(own.id);
    vi.mocked(auditLog).mockClear();
    const persons = await read(named);
    expect(persons.data).not.toHaveProperty("agentUserId");
  });
});

it("the manager of the space approves what a colleague asks there", async () => {
  await expectHandedOver("link/create", link(), MANAGER);
});

it("a pod admin approves a command, and a view of any space", async () => {
  await expectHandedOver(
    "command/execute",
    { data: { command: "ls" } },
    POD_ADMIN
  );
  vi.mocked(auditLog).mockClear();
  await expectHandedOver(
    "view/update",
    { data: { id: THEIR_VIEW, name: "New" } },
    POD_ADMIN
  );
});

it("a project's board follows the space, not whoever made it", async () => {
  const board = async (maker: string, space: string, project: string) => {
    const id = randomUUID();
    await q(
      `insert into views (id, user_id, workspace_id, project_id, type, name) values ($1, $2, $3, $4, 'whiteboard', 'Board')`,
      [id, maker, space, project]
    );
    return { data: { id, name: "New" } };
  };
  await expectHandedOver("view/update", await board(MANAGER, OURS, MY_PROJECT));
  vi.mocked(auditLog).mockClear();
  // Theirs by hand, in a space where they no longer write.
  await expectRefused("view/update", await board(MAKER, THEIRS, THEIR_PROJECT));
});

describe("a change that no door of the pod asks for", () => {
  it("each says what to do instead", () => {
    for (const [door, instead] of Object.entries(NOT_HANDED_OVER)) {
      expect(Object.hasOwn(HANDED_OVER, door), door).toBe(false);
      expect(instead).toMatch(/^[A-Z].+ itself\.$|^[A-Z].+ page\.$/);
    }
  });

  it.each([
    ["view/delete", { id: MY_VIEW }],
    ["profile/update", { id: randomUUID(), displayName: "New" }],
    ["profile/delete", { id: randomUUID() }],
    ["entity_facet/attach", { entityId: RECORD, profileSlug: "lead" }],
    ["entity_facet/update", { id: randomUUID(), status: "won" }],
    ["entity_facet/detach", { id: randomUUID() }],
    ["relation/expose", { ...relation().data, type: "visible_to" }],
  ])("%s is handed over on nobody's yes", async (door, data) => {
    for (const who of [MAKER, POD_ADMIN])
      await expectRefused(door, { data }, who);
    const { id } = await waiting(door, { data });
    await expect((await as(MAKER)).approve({ proposalId: id })).rejects.toThrow(
      NOT_HANDED_OVER[door]
    );
  });
});
