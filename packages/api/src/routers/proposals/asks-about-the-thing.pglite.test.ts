/**
 * An approval that changes a thing, or acts as the thing's own person, asks
 * whoever approves for their right on THE THING, by its own row: the rule of
 * the door that changes it directly. Being the one to answer the request says
 * nothing of it.
 *
 * Real: the approve and revise doors, the review ladder, the executors, the
 * doors they replay and the tables. Stood in for: the event log and the
 * presence proof.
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
  CLEANUP_ACTION_REVERSIBLE,
  CLEANUP_ACTION_SUBJECT_KIND,
  stableItemRef,
} from "@synap-core/types/pod-hygiene";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { SAYS_ANOTHER_ACT } from "../../services/proposals/request-door.js";
import { buildRuleLoopCallers } from "../../utils/rule-loop-callers.js";
import { buildRuleMetadata } from "../../services/rules/index.js";
import { proposalsRouter } from "../proposals.js";
import { skillsRouter } from "../skills.js";
import {
  applyCleanupPack,
  NOT_THE_PACKS_PERSON,
} from "./executors/pod-hygiene.js";

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
/** In TEAM: ADMIN manages, MATE writes, READER only reads. */
const [ADMIN, MATE, READER, AGENT] = ids(4) as [string, string, string, string];
/** A pod admin, with no seat in TEAM. */
const [BOSS, POD_ADMIN_SPACE] = ids(2) as [string, string];
/** Each person's own space, where their own requests are theirs to answer. */
const [TEAM, READERS_OWN, MATES_OWN] = ids(3) as [string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What a link's ON CONFLICT names.
  await h.client!.exec(linksUniqueEdgeDdl());
  // And what a playbook's tie to its automation names.
  await h.client!.exec(
    `create unique index on playbook_automations (playbook_id, automation_id)`
  );
  for (const [id, type, maker] of [
    [ADMIN, "human", null],
    [MATE, "human", null],
    [READER, "human", null],
    [BOSS, "human", null],
    [AGENT, "agent", MATE],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, maker]
    );
  for (const [id, name, owner] of [
    [TEAM, "Team", ADMIN],
    [READERS_OWN, "Mine", READER],
    [MATES_OWN, "Mate's", MATE],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, owner]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_SPACE, BOSS]
  );
  for (const [space, user, role] of [
    [POD_ADMIN_SPACE, BOSS, "owner"],
    [TEAM, ADMIN, "owner"],
    [TEAM, MATE, "editor"],
    [TEAM, READER, "viewer"],
    [READERS_OWN, READER, "owner"],
    [MATES_OWN, MATE, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
});

const inserted = async (sql: string, params: unknown[]) => {
  const id = randomUUID();
  await q(sql, [id, ...params]);
  return id;
};
const project = (person: string, space: string | null) =>
  inserted(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, $3, 'Before', 'active')`,
    [person, space]
  );
const session = (person: string, space: string | null) =>
  inserted(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1, $2, $3, 'Work', 'active')`,
    [person, space]
  );
const skill = (person: string) =>
  inserted(
    `insert into skills (id, user_id, workspace_id, name, scope, kind, code) values ($1, $2, $3, 'Book', 'workspace', 'instruction', 'Text')`,
    [person, TEAM]
  );

/** A request, filed where its approver may answer it. */
async function asked(
  door: string,
  targetId: string,
  data: Record<string, unknown>,
  by: { person: string; agent?: string; space: string | null }
) {
  const [targetType, proposalType] = door.split("/") as [string, string];
  return inserted(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, agent_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, $8, now(), now())`,
    [
      targetType,
      proposalType,
      targetId,
      JSON.stringify({ sourceId: by.person, data }),
      by.space,
      by.person,
      by.agent ?? null,
    ]
  );
}
/** From the request's own page, which says which version it shows. */
const approve = async (userId: string, proposalId: string) => {
  const [row] = await q<{ n: number }>(
    `select jsonb_array_length(revision_history) as n from proposals where id = $1`,
    [proposalId]
  );
  return proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: null,
    } as never)
    .approve({ proposalId, expectedRevision: row!.n });
};
const statusOf = async (id: string) =>
  (
    await q<{ v: string }>(`select status as v from proposals where id = $1`, [
      id,
    ])
  )[0]!.v;
const projectNow = async (id: string) =>
  (await q(`select name, status from projects where id = $1`, [id]))[0];

const RENAME = (id: string) => ({ id, name: "After" });
const BEFORE = { name: "Before", status: "active" };

describe("a project", () => {
  const CHANGES: Array<[string, (id: string) => Record<string, unknown>]> = [
    ["project/update", RENAME],
    ["project/archive", () => ({})],
    [
      "project/instantiate_from_playbook",
      (id) => ({ id, playbookId: randomUUID() }),
    ],
  ];

  it.each(CHANGES)(
    "%s: refused on somebody else's, in no space or where they only read",
    async (door, data) => {
      for (const space of [null, TEAM]) {
        const id = await project(MATE, space);
        const request = await asked(door, id, data(id), {
          person: READER,
          space: READERS_OWN,
        });
        await expect(approve(READER, request)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(await projectNow(id)).toEqual(BEFORE);
        expect(await statusOf(request)).not.toBe("approved");
      }
    }
  );

  it("the space's admin approves a teammate's change to it", async () => {
    const id = await project(MATE, TEAM);
    const request = await asked("project/update", id, RENAME(id), {
      person: MATE,
      agent: AGENT,
      space: TEAM,
    });
    await approve(ADMIN, request);
    expect(await projectNow(id)).toMatchObject({ name: "After" });
  });

  it("its own person approves theirs, asked through their agent, in no space", async () => {
    const [renamed, archived] = [
      await project(MATE, null),
      await project(MATE, null),
    ];
    const by = { person: MATE, agent: AGENT, space: null };
    await approve(
      MATE,
      await asked("project/update", renamed, RENAME(renamed), by)
    );
    await approve(MATE, await asked("project/archive", archived, {}, by));
    expect(await projectNow(renamed)).toMatchObject({ name: "After" });
    expect(await projectNow(archived)).toMatchObject({ status: "archived" });
  });

  it("is not moved into a space where its approver only reads", async () => {
    const id = await project(READER, null);
    const request = await asked(
      "project/update",
      id,
      { id, homeWorkspaceId: TEAM },
      { person: READER, space: null }
    );
    await expect(approve(READER, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      await q(`select workspace_id from projects where id = $1`, [id])
    ).toEqual([{ workspace_id: null }]);
  });

  it("nor by who decides where it is, into a space where only its person writes", async () => {
    const id = await project(MATE, TEAM);
    const move = () =>
      asked(
        "project/update",
        id,
        { id, homeWorkspaceId: MATES_OWN },
        { person: MATE, agent: AGENT, space: TEAM }
      );
    const home = () =>
      q(`select workspace_id as space from projects where id = $1`, [id]);
    const request = await move();
    await expect(approve(ADMIN, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await home()).toEqual([{ space: TEAM }]);
    expect(await statusOf(request)).not.toBe("approved");

    // Its person writes in both.
    await approve(MATE, await move());
    expect(await home()).toEqual([{ space: MATES_OWN }]);
  });
});

it("a project is made out of a session by whoever may change that session", async () => {
  const made = () => q(`select id from projects where name = 'Work'`);
  const id = await session(MATE, TEAM);
  const by = (person: string, space: string) =>
    asked(
      "project/spawn_from_session",
      randomUUID(),
      { sessionId: id },
      { person, space }
    );
  await expect(
    approve(READER, await by(READER, READERS_OWN))
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await made()).toEqual([]);
  await approve(MATE, await by(MATE, TEAM));
  expect(await made()).toHaveLength(1);
});

describe("deleting asks for the right to delete, where the thing is kept", () => {
  const left = async (table: string, id: string) =>
    (await q(`select id from ${table} where id = $1`, [id])).length;
  const relation = async () => {
    const ends = [];
    for (const title of ["One", "Two"])
      ends.push(
        await inserted(
          `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'note', $4, '{}')`,
          [MATE, TEAM, title]
        )
      );
    return inserted(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5, 'relates_to')`,
      [MATE, TEAM, ...ends]
    );
  };

  it.each([
    ["project/delete", "projects", () => project(MATE, TEAM)],
    ["skill/delete", "skills", () => skill(MATE)],
    ["relation/delete", "relations", relation],
  ])(
    "%s: the owner of its space, whoever made it; not somebody who only writes there",
    async (door, table, make) => {
      const id = await make();
      // Asked by the agent of whoever made it, who writes there.
      const own = await asked(
        door,
        id,
        { id },
        { person: MATE, agent: AGENT, space: TEAM }
      );
      await expect(approve(MATE, own)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await left(table, id)).toBe(1);
      // Nor from a space of theirs, where they may delete.
      const elsewhere = await asked(
        door,
        id,
        { id },
        { person: MATE, space: MATES_OWN }
      );
      await expect(approve(MATE, elsewhere)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await left(table, id)).toBe(1);

      const again = await asked(
        door,
        id,
        { id },
        { person: MATE, agent: AGENT, space: TEAM }
      );
      await approve(ADMIN, again);
      expect(await left(table, id)).toBe(0);
    }
  );

  it("a project in no space: its own person", async () => {
    const id = await project(MATE, null);
    const by = { person: MATE, agent: AGENT, space: null };
    await approve(MATE, await asked("project/delete", id, { id }, by));
    expect(await left("projects", id)).toBe(0);
  });

  it("a conversation with the outside: somebody who writes in its space, not who only sees it", async () => {
    const id = await inserted(
      `insert into channels (id, user_id, workspace_id, channel_type, external_source, external_id, context_object_type, context_object_id) values ($1, $2, $3, 'external', 'mail', 'x', 'entity', $4)`,
      [MATE, TEAM, randomUUID()]
    );
    // Its person added them both: they see it.
    for (const member of [READER, ADMIN])
      await q(
        `insert into channel_members (channel_id, member_id, member_kind) values ($1, $2, 'human')`,
        [id, member]
      );
    const request = await asked(
      "channel/delete_external",
      id,
      { id, channelId: id },
      { person: READER, space: READERS_OWN }
    );
    await expect(approve(READER, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await left("channels", id)).toBe(1);
    await approve(
      ADMIN,
      await asked(
        "channel/delete_external",
        id,
        { id, channelId: id },
        { person: MATE, agent: AGENT, space: TEAM }
      )
    );
    expect(await left("channels", id)).toBe(0);
  });
});

describe("a request about a thing kept elsewhere", () => {
  /** Asked for the mate, who may; its yes is somebody else's, elsewhere. */
  const from = { person: MATE, agent: AGENT, space: READERS_OWN };
  const record = () =>
    inserted(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'note', 'Deal', '{}')`,
      [MATE, TEAM]
    );

  const view = () =>
    inserted(
      `insert into views (id, user_id, workspace_id, type, name) values ($1, $2, $3, 'table', 'View')`,
      [MATE, TEAM]
    );

  it.each(["attach", "detach"])(
    "surface/%s: not on the yes of somebody who does not decide there",
    async (action) => {
      const surface = { type: "view", id: await view() };
      const anchor = { kind: "entity", id: await record() };
      const request = await asked(
        `surface/${action}`,
        surface.id,
        { anchor, surface },
        from
      );
      await expect(approve(READER, request)).rejects.toThrow(
        /no seat in the space this one writes in/
      );
      expect(await statusOf(request)).not.toBe("approved");
    }
  );

  it("surface/create: nor is a body made there", async () => {
    // For an object of the request's own space, its body kept in the team's.
    const request = await asked(
      "surface/create",
      randomUUID(),
      {
        anchor: { kind: "workspace", id: READERS_OWN },
        body: "document",
        name: "Brief",
        surfaceId: randomUUID(),
        spec: {},
        bodyWorkspaceId: TEAM,
      },
      from
    );
    await expect(approve(READER, request)).rejects.toThrow(
      /no seat in the space this one writes in/
    );
    expect(await statusOf(request)).not.toBe("approved");
  });

  it("the space a project would use is one its person sees", async () => {
    const hidden = await inserted(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Hidden', $2, '{}'::jsonb)`,
      [READER]
    );
    const id = await project(MATE, null);
    const request = await asked(
      "link/create",
      randomUUID(),
      {},
      { person: MATE, agent: AGENT, space: null }
    );
    await q(`update proposals set data = $2::jsonb where id = $1`, [
      request,
      JSON.stringify({
        requestId: randomUUID(),
        sourceId: MATE,
        targetType: "link",
        changeType: "create",
        data: {
          title: "Uses",
          fromType: "project",
          fromId: id,
          toType: "workspace",
          toId: hidden,
          linkType: "uses",
        },
      }),
    ]);
    await expect(approve(MATE, request)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await q(`select id from links where from_id = $1`, [id])).toEqual(
      []
    );
  });
});

it("an agent joins a room on the yes of somebody who writes in its space", async () => {
  const room = await inserted(
    `insert into channels (id, user_id, workspace_id, channel_type, title) values ($1, $2, $3, 'agent_collab', 'Room')`,
    [ADMIN, TEAM]
  );
  const request = await asked(
    "a2ai/join",
    room,
    { channelId: room, agentUserId: AGENT },
    { person: READER, space: READERS_OWN }
  );
  await expect(approve(READER, request)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(
    await q(`select 1 from channel_members where channel_id = $1`, [room])
  ).toEqual([]);
});

describe("a request changes the thing its row names", () => {
  it.each([
    ["under its data", (id: string) => ({ data: RENAME(id) })],
    ["beside its data", (id: string) => ({ id, data: { name: "After" } })],
  ])("another one named %s: nothing applies", async (_where, payload) => {
    const [shown, other] = [
      await project(MATE, TEAM),
      await project(MATE, TEAM),
    ];
    const request = await asked("project/update", shown, RENAME(shown), {
      person: MATE,
      space: TEAM,
    });
    await q(`update proposals set data = $2::jsonb where id = $1`, [
      request,
      JSON.stringify({ sourceId: MATE, ...payload(other) }),
    ]);
    await expect(approve(MATE, request)).rejects.toThrow(SAYS_ANOTHER_ACT);
    for (const id of [shown, other])
      expect(await projectNow(id)).toEqual(BEFORE);
    expect(await statusOf(request)).toBe("pending");
  });
});

describe("a cleanup pack tidies its own person's things", () => {
  const ASK = {
    key: "logo",
    label: "Pick a logo",
    owner: "human",
    status: "pending",
    owedSince: "2026-08-01T00:00:00Z",
  };
  const askOf = (person: string) =>
    inserted(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, updated_at) values ($1, $2, 'Work', 'closed', $3::jsonb, '{}'::jsonb, '2026-09-01')`,
      [person, JSON.stringify([ASK])]
    );
  const askItem = (id: string) => ({
    ref: stableItemRef("withdraw_ask", id, "logo"),
    action: "withdraw_ask",
    subject: {
      kind: CLEANUP_ACTION_SUBJECT_KIND.withdraw_ask,
      id,
      name: "Pick a logo",
    },
    slot: { key: "logo" },
    evidence: { createdAt: "2026-08-01T00:00:00.000Z", lastActivityAt: null },
    reversible: CLEANUP_ACTION_REVERSIBLE.withdraw_ask,
    risk: "low",
    snapshot: { updatedAt: "2026-09-01T00:00:00.000Z" },
    origin: "scan",
  });
  /** The reader approves a pack of theirs holding these. */
  const applied = async (data: Record<string, unknown>) => {
    const pack = await inserted(
      `insert into proposals (id, status, target_type, proposal_type, target_id, data, created_by, subject_user_id) values ($1, 'pending', 'pod_hygiene', 'cleanup_pack', $2, $3::jsonb, $2, $2)`,
      [READER, JSON.stringify(data)]
    );
    const { outcomes } = await applyCleanupPack({
      proposal: { id: pack, subjectUserId: READER, data },
      userId: READER,
      input: { proposalId: pack },
    } as never);
    return outcomes.map((o) => [o.subjectId, o.outcome, o.reason]);
  };

  it("a request that waits: theirs ends, another's stays", async () => {
    const waiting = (person: string) =>
      asked("project/update", randomUUID(), {}, { person, space: null });
    const [mine, theirs] = [await waiting(READER), await waiting(MATE)];
    // The way an older pack names a request.
    const items = [mine, theirs].map((id, i) => ({
      ref: `$item${i}`,
      action: "expire_proposal",
      targetId: id,
      label: "Old",
      reason: "Its moment passed",
    }));
    expect((await applied({ items }))[1]).toEqual([
      theirs,
      "refused",
      NOT_THE_PACKS_PERSON,
    ]);
    expect(await statusOf(mine)).toBe("expired");
    expect(await statusOf(theirs)).toBe("pending");
  });

  it("an ask: theirs is withdrawn, another's stays", async () => {
    const [mine, theirs] = [await askOf(READER), await askOf(MATE)];
    const outcomes = await applied({
      schema: 3,
      origin: "scan",
      items: [mine, theirs].map(askItem),
    });
    expect(outcomes[1]).toEqual([theirs, "refused", NOT_THE_PACKS_PERSON]);
    const retired = async (id: string) =>
      (
        await q<{ v: string | null }>(
          `select expected_outputs->0->>'retiredAt' as v from focus_sessions where id = $1`,
          [id]
        )
      )[0]!.v;
    expect(await retired(mine)).not.toBeNull();
    expect(await retired(theirs)).toBeNull();
  });
});

it("a plan goes on in a space already there only for somebody who writes in it", async () => {
  const makes = async (userId: string) =>
    buildRuleLoopCallers({
      database: (await h.init()) as never,
      userId,
      workspaceId: null,
      auditSource: "rule_loop_approval",
      skillAuthor: { agentUserId: null, personApproved: true },
      sourceProposalId: randomUUID(),
    }).workspaceCaller.create({
      ref: "team",
      name: "Team",
      relationDefs: [{ slug: "backs", displayName: "Backs" }],
    });
  const types = () => q(`select slug from relation_defs where slug = 'backs'`);
  await expect(makes(READER)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await types()).toEqual([]);
  expect(await makes(MATE)).toMatchObject({ id: TEAM, linked: true });
  expect(await types()).toHaveLength(1);
});

describe("a revision does not make a request a plan, nor a plan something else", () => {
  const STEP = { op: "create_entity", profileSlug: "note", title: "Call" };
  const stored = async (door: string, data: Record<string, unknown>) => {
    const id = await asked(
      door,
      randomUUID(),
      {},
      { person: MATE, space: TEAM }
    );
    await q(`update proposals set data = $2::jsonb where id = $1`, [
      id,
      JSON.stringify({ sourceId: MATE, ...data }),
    ]);
    return id;
  };
  const revise = async (proposalId: string, data: Record<string, unknown>) =>
    proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId: MATE,
        workspaceId: null,
      } as never)
      .revise({ proposalId, data });
  const dataOf = async (id: string) =>
    (await q(`select data from proposals where id = $1`, [id]))[0]!.data;

  it.each([
    [
      "one change gains no steps",
      "capability/run",
      { parameters: { q: "news" } },
      [STEP],
    ],
    [
      "nor does one that keeps its change apart",
      "project/update",
      { data: { name: "After" } },
      [STEP],
    ],
    [
      "a plan does not lose its steps",
      "entity/capture.graph",
      { source: "capture", operations: [STEP] },
      [],
    ],
  ])("%s", async (_what, door, data, operations) => {
    const id = await stored(door, data);
    const before = await dataOf(id);
    await expect(revise(id, { operations })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await dataOf(id)).toEqual(before);
  });
});

describe("an automation of a plan lands where its approver writes", () => {
  /** A step that runs a playbook of `home`. */
  const step = async (home: string, named?: string) => ({
    op: "create_automation",
    name: "Radar every Monday",
    triggerType: "manual",
    flowDefinition: {
      nodes: [
        {
          id: "step",
          type: "playbook_run",
          data: {
            playbookId: await inserted(
              `insert into playbooks (id, name, goal_template, created_by, workspace_id) values ($1, 'Radar', 'Look around', $2, $3)`,
              [MATE, home]
            ),
          },
        },
      ],
      edges: [],
    },
    ...(named ? { workspaceId: named } : {}),
  });
  const plan = async (person: string, space: string | null, op: object) => {
    const id = await asked(
      "entity/capture.graph",
      randomUUID(),
      {},
      { person, space }
    );
    await q(`update proposals set data = $2::jsonb where id = $1`, [
      id,
      JSON.stringify({ source: "capture", sourceId: person, operations: [op] }),
    ]);
    return id;
  };
  const landed = () => q(`select workspace_id as space from automations`);
  beforeEach(async () => {
    await h.client!.exec(`delete from automations;`);
  });

  it.each([
    ["the space it names, asked in their own", TEAM, READERS_OWN, MATES_OWN],
    ["the space it names, asked in none", TEAM, null, null],
    ["the space its playbook runs in, naming none", undefined, null, null],
  ])("%s", async (_where, named, readers, mates) => {
    const op = await step(TEAM, named);
    // The step is left out of the plan, and the request keeps why.
    const request = await plan(READER, readers, op);
    expect(await approve(READER, request)).toMatchObject({ created: 0 });
    expect(await landed()).toEqual([]);
    expect(
      await q(
        `select data->'materialized'->'receipt' as steps from proposals where id = $1`,
        [request]
      )
    ).toMatchObject([
      {
        steps: [
          {
            op: "create_automation",
            state: "skipped",
            reason: expect.any(String),
          },
        ],
      },
    ]);
    await approve(MATE, await plan(MATE, mates, op));
    expect(await landed()).toEqual([{ space: TEAM }]);
  });

  it("whose space it is writes there, listed as a member or not", async () => {
    const space = await inserted(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Unlisted', $2, '{}'::jsonb)`,
      [MATE]
    );
    await approve(MATE, await plan(MATE, null, await step(space, space)));
    expect(await landed()).toEqual([{ space }]);
  });
});

describe("a rule is changed by whoever writes where it is kept", () => {
  const TEAMS = { kind: "workspace" as const, workspaceId: TEAM };
  /** The mate's, kept in the team's space; without a rule blob it is prose. */
  const rule = (prose = false) =>
    inserted(
      `insert into skills (id, user_id, workspace_id, kind, scope, category, name, description, body, status, approved, metadata)
       values ($1, $2, $3, 'instruction', 'workspace', 'rule', 'Be kind', 'Be kind', 'Be kind', 'active', true, $4::jsonb)`,
      [
        MATE,
        TEAM,
        JSON.stringify(
          prose
            ? {}
            : {
                rule: buildRuleMetadata({
                  intent: "Be kind",
                  scope: TEAMS,
                  behaviours: [],
                }),
              }
        ),
      ]
    );
  const now = async (id: string) =>
    (
      await q(
        `select body, workspace_id as space, metadata->>'strength' as strength from skills where id = $1`,
        [id]
      )
    )[0];
  const POD_WIDE = { kind: "pod" as const };
  const podWide = async (prose = false) => {
    const id = await rule(prose);
    await q(
      `update skills set scope = 'pod', workspace_id = null where id = $1`,
      [id]
    );
    return id;
  };
  const AS_IT_WAS = { body: "Be kind", space: TEAM, strength: null };
  const edit = async (
    userId: string,
    id: string,
    fields: Record<string, unknown>
  ) =>
    skillsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId,
        // The space they look from.
        workspaceId: userId === BOSS ? null : TEAM,
      } as never)
      .updateRule({ id, ...fields } as never);
  const REWORDED = { intent: "Be brief" };
  const FIRMER = { intent: "Be kind", scope: TEAMS, strength: "must" };

  it("directly: somebody who only reads there asks, though the edit names their own space", async () => {
    const id = await rule();
    const result = await edit(READER, id, {
      ...REWORDED,
      scope: { kind: "workspace", workspaceId: READERS_OWN },
    });
    expect(result).toMatchObject({ status: "proposed" });
    // Asked of the people of the rule's space, saying where it would go.
    expect(
      await q(
        `select workspace_id as space, data->'data'->'scope'->>'workspaceId' as goes from proposals where target_id = $1`,
        [id]
      )
    ).toEqual([{ space: TEAM, goes: READERS_OWN }]);
    expect(await now(id)).toEqual(AS_IT_WAS);
  });

  it("directly: whoever writes there changes it, and takes it only where they write too", async () => {
    const id = await rule();
    expect(
      await edit(MATE, id, {
        ...REWORDED,
        scope: { kind: "workspace", workspaceId: READERS_OWN },
      })
    ).toMatchObject({ status: "denied" });
    expect(await now(id)).toEqual(AS_IT_WAS);
    expect(await edit(ADMIN, id, { ...REWORDED, scope: TEAMS })).toMatchObject({
      status: "updated",
    });
    expect(await now(id)).toMatchObject({ body: "Be brief", space: TEAM });
    expect(
      await edit(MATE, id, {
        ...REWORDED,
        scope: { kind: "workspace", workspaceId: MATES_OWN },
      })
    ).toMatchObject({ status: "updated" });
    expect(await now(id)).toMatchObject({ space: MATES_OWN });
  });

  it("directly, the strength of a prose one", async () => {
    const id = await rule(true);
    expect(await edit(READER, id, FIRMER)).toMatchObject({
      status: "proposed",
    });
    expect(await now(id)).toEqual(AS_IT_WAS);
    expect(await edit(ADMIN, id, FIRMER)).toMatchObject({ status: "updated" });
    expect(await now(id)).toMatchObject({ strength: "must" });
  });

  const asks = (id: string, data: Record<string, unknown>) =>
    asked(
      "rule/update",
      id,
      { id, automationIds: [], ...data },
      { person: MATE, agent: AGENT, space: TEAM }
    );

  it("approved: changed where it is kept, not taken where its approver does not write", async () => {
    const id = await rule();
    const away = await asks(id, {
      ...REWORDED,
      scope: { kind: "workspace", workspaceId: MATES_OWN },
    });
    await expect(approve(ADMIN, away)).rejects.toThrow();
    expect(await now(id)).toEqual(AS_IT_WAS);
    await approve(ADMIN, await asks(id, { ...REWORDED, scope: TEAMS }));
    expect(await now(id)).toMatchObject({ body: "Be brief", space: TEAM });
  });

  it("approved, the strength of a prose one: by somebody of its space, not from another", async () => {
    const id = await rule(true);
    const elsewhere = await asked(
      "rule/update",
      id,
      { id, automationIds: [], ...FIRMER },
      { person: READER, space: READERS_OWN }
    );
    await expect(approve(READER, elsewhere)).rejects.toThrow();
    expect(await now(id)).toEqual(AS_IT_WAS);
    await approve(ADMIN, await asks(id, FIRMER));
    expect(await now(id)).toMatchObject({ strength: "must" });
  });

  it.each([
    ["its words", false, { intent: "Be brief" }],
    ["the strength of a prose one", true, { ...FIRMER }],
  ])(
    "for the whole pod, %s: a pod admin at once; a member's edit asks a pod admin, and so does its own person's unless it only takes away",
    async (_what, prose, fields) => {
      const id = await podWide(prose);
      const was = await now(id);
      const asPod = { ...fields, scope: POD_WIDE };
      expect(await edit(READER, id, asPod)).toMatchObject({
        status: "proposed",
      });
      const [request] = await q<{ id: string; space: string | null }>(
        `select id, workspace_id as space from proposals where target_id = $1`,
        [id]
      );
      expect(request!.space).toBeNull();
      expect(await now(id)).toEqual(was);

      // On a pod admin's list, theirs to decide; whoever asked only sees it.
      const seenBy = async (userId: string) => {
        const caller = proposalsRouter.createCaller({
          db: await h.init(),
          authenticated: true,
          userId,
          workspaceId: null,
        } as never);
        const { items } = await caller.list({ status: "pending", limit: 50 });
        return items
          .filter((p) => p.id === request!.id)
          .map((p) => p.viewerCanReview);
      };
      expect(await seenBy(BOSS)).toEqual([true]);
      expect(await seenBy(READER)).toEqual([false]);
      expect(await seenBy(ADMIN)).toEqual([]);
      await expect(approve(READER, request!.id)).rejects.toThrow();
      expect(await now(id)).toEqual(was);

      await approve(BOSS, request!.id);
      expect(await now(id)).not.toEqual(was);
      // A pod admin at once; its own person at once when nothing is added:
      // the same words, a weaker strength.
      for (const [person, strength] of [
        [MATE, "guidance"],
        [BOSS, "must"],
      ] as const) {
        const words = (await now(id))!.body as string;
        expect(
          await edit(person, id, { intent: words, scope: POD_WIDE, strength })
        ).toMatchObject({ status: "updated" });
        // Guidance is the absence of the word.
        expect(await now(id)).toMatchObject({
          strength: strength === "must" ? strength : null,
        });
      }
    }
  );

  it("made the whole pod's: a pod admin decides, whoever's it is and whoever manages its space", async () => {
    const id = await rule();
    const widened = { ...REWORDED, scope: POD_WIDE };
    const scopeOf = async () =>
      (await q(`select scope, body from skills where id = $1`, [id]))[0];
    const was = await scopeOf();
    for (const person of [MATE, ADMIN]) {
      await h.client!.exec(`delete from proposals;`);
      expect(await edit(person, id, widened)).toMatchObject({
        status: "proposed",
      });
      expect(await scopeOf()).toEqual(was);
    }
    const [request] = await q<{ id: string; space: string | null }>(
      `select id, workspace_id as space from proposals where target_id = $1`,
      [id]
    );
    expect(request!.space).toBeNull();
    await expect(approve(ADMIN, request!.id)).rejects.toThrow();
    // Filed where the rule is kept, its space's yes is not enough either.
    await expect(approve(ADMIN, await asks(id, widened))).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    expect(await scopeOf()).toEqual(was);

    await approve(BOSS, request!.id);
    expect(await scopeOf()).toEqual({ scope: "pod", body: "Be brief" });
  });

  it("for the whole pod: a request that does not say so is not applied by a member's own yes", async () => {
    const id = await podWide();
    const was = await now(id);
    const request = await asked(
      "rule/update",
      id,
      { id, automationIds: [], ...REWORDED, scope: POD_WIDE },
      { person: READER, space: null }
    );
    await expect(approve(READER, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await now(id)).toEqual(was);
  });
});
