/**
 * THE DAY A POD GETS TEAM ROLES: nobody already on it loses anything, and a
 * role chosen from then on counts.
 *
 * On PGlite: every @synap/database table, a pod's seats as they were (they
 * point to no role), then the REAL migrations 0505, 0597 and 0607, then the
 * real functions and the real permission gate.
 *
 *  - a viewer nobody chose is what the one line `UNCHOSEN_VIEWERS` says, run
 *    here through its three answers: `as_before`, they post, comment and
 *    answer in a space, and a change they make or a session they start is
 *    filed for review; `views`, they only view; `members`, they are a Member,
 *    whose session starts;
 *  - a Viewer chosen now only views: each of those is refused, nothing filed;
 *  - such a seat on a project limits nothing; a chosen one does;
 *  - a Viewer at the pod only views wherever no nearer seat answers;
 *  - every new seat says its role was chosen, through its real writer;
 *  - an open invite from before makes a seat nobody chose either;
 *  - one's own conversation with one's AI, and one's own record in no space,
 *    stay one's own;
 *  - a default row marked by the migration alone counts as not edited.
 *
 * Mocked: the connection (PGlite), the event log and its delivery, the audit
 * line.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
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
  dispatchOwed: vi.fn(async () => 0),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../trpc.js")>();
  return {
    ...actual,
    protectedProcedure: actual.t.procedure,
    workspaceProcedure: actual.t.procedure,
  };
});
vi.mock("./chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("./audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("./split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GrantRoleRepository,
  isUnchosenViewer,
  ProjectMemberRepository,
  roleAnswerOf,
  teamRoleOf,
  WorkspaceMemberRepository,
} from "@synap/database";
import {
  INTERACTION_ROLE_ACTS,
  UNCHOSEN_VIEWERS,
} from "@synap-core/types/grants";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { messagingProcedures } from "../routers/channels/messaging.js";
import { router } from "../trpc.js";
import {
  assertMayGiveProjectSeat,
  ROLE_WIDER_THAN_GIVER,
} from "../services/team-roles.js";
import {
  assertInviteStillGives,
  INVITE_ROLE_NOT_GIVEN,
} from "../services/invite-team-role.js";
import { createFocusSession } from "../services/focus-sessions/create-session.js";
import {
  checkPermissionOrPropose,
  ROLE_NEVER_DOES,
} from "./permission-check.js";
import { recordDeleteAnswer } from "./record-delete-answer.js";
import {
  assertRoleMayInteract,
  assertRoleMayPostToChannel,
} from "./role-interaction.js";

const OWNER = randomUUID();
/** Viewers from before: one holds a seat at the pod, one in the space alone. */
const OLD = randomUUID();
const OLD_SPACE_ONLY = randomUUID();
/** A Viewer chosen after the update. */
const CHOSEN = randomUUID();
/** An editor from before; maker of the project, with no seat on it. */
const MAKER = randomUUID();
const SPACE = randomUUID();
const PROJECT = randomUUID();

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
): Promise<T[]> => (await h.client!.query<T>(sql, params)).rows;

const events = { append: async () => undefined } as never;
const seatOf = async (userId: string) =>
  (
    await q<{ role: string; key: string | null }>(
      `select m.role, r.system_key as key from workspace_members m
       left join grant_roles r on r.id = m.team_role_id
       where m.user_id = $1 and m.workspace_id = $2`,
      [userId, SPACE]
    )
  )[0];

async function person(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [id, `${id}@x.test`]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, OLD, OLD_SPACE_ONLY, CHOSEN, MAKER])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Clients', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [id, role] of [
    [OWNER, "owner"],
    [OLD, "viewer"],
    [OLD_SPACE_ONLY, "viewer"],
    [MAKER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [SPACE, id, role]
    );
  for (const [id, role] of [
    [OWNER, "owner"],
    [OLD, "member"],
    [MAKER, "member"],
  ])
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, $2)`,
      [id, role]
    );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site')`,
    [PROJECT, MAKER, SPACE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints)
     values (gen_random_uuid(), 'note', 'Note', 'kind', 'system', 'workspace', true, '{}'::jsonb)`
  );
  // The update.
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(migration(file));
  // After it: a Viewer is chosen, through the seat's one repository.
  await new WorkspaceMemberRepository(h.db as never, events).add(
    { workspaceId: SPACE, userId: CHOSEN, role: "viewer" },
    OWNER
  );
}, 120_000);

const change = (userId: string) =>
  checkPermissionOrPropose({
    userId,
    workspaceId: SPACE,
    subjectType: "entity",
    action: "create",
    source: "user",
    data: { type: "note", title: "A note" },
  });
// Requests that wait: a write that went ahead leaves a receipt of its own
// (`permission-check.ts`, the dotted `<subject>.<action>` row), which is no request.
const filed = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from proposals where status = 'pending'`
    )
  )[0]!.n;

describe("a viewer from before", () => {
  it.each([
    ["with a seat at the pod", OLD],
    ["in the space alone", OLD_SPACE_ONLY],
  ])("%s posts, comments, starts and answers", async (_who, id) => {
    for (const act of INTERACTION_ROLE_ACTS)
      await expect(
        assertRoleMayInteract(id, act, { workspaceId: SPACE })
      ).resolves.toBeUndefined();
  });

  it("has a change to a record filed, neither done nor refused", async () => {
    const before = await filed();
    expect(await change(OLD)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
    expect(await filed()).toBe(before + 1);
  });

  it("a session they start through the real door: filed, refused, or started, as the line says", async () => {
    const start = (goal: string) =>
      createFocusSession({ userId: OLD, workspaceId: SPACE, goal }).then(
        (r) => r.status as string,
        (err: { code?: string }) => err.code
      );
    const was = UNCHOSEN_VIEWERS.until;
    try {
      UNCHOSEN_VIEWERS.until = "as_before";
      const before = await filed();
      expect(await start("Read the plan of the launch")).toBe("proposed");
      expect(await filed()).toBe(before + 1);
      UNCHOSEN_VIEWERS.until = "views";
      expect(await start("Read the plan of the review")).toBe("FORBIDDEN");
      // A refusal files nothing: it is its own line, so a count that moves is read here.
      expect(await filed(), "the refused start filed something").toBe(
        before + 1
      );
      UNCHOSEN_VIEWERS.until = "members";
      expect(await start("Read the plan of the party")).toBe("created");
      // Started outright: it files nothing. What was filed is named when it does.
      expect(
        await filed(),
        JSON.stringify(
          await q(
            `select target_type, proposal_type, status from proposals order by created_at`
          )
        )
      ).toBe(before + 1);
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
  });
});

describe("a Viewer chosen now", () => {
  it("only views: no post, comment, session or answer", async () => {
    for (const act of INTERACTION_ROLE_ACTS)
      await expect(
        assertRoleMayInteract(CHOSEN, act, { workspaceId: SPACE })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("has a change refused in words, nothing filed", async () => {
    const before = await filed();
    expect(await change(CHOSEN)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DOES,
    });
    expect(await filed()).toBe(before);
  });
});

describe("a seat says whether its role was chosen", () => {
  it("a new seat points to its default row; one from before to none", async () => {
    expect(await seatOf(CHOSEN)).toEqual({ role: "viewer", key: "viewer" });
    expect(await seatOf(OLD)).toEqual({ role: "viewer", key: null });
  });

  it("choosing Viewer for somebody from before counts from then on", async () => {
    const someone = await person();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
      [SPACE, someone]
    );
    expect(
      (await teamRoleOf(h.db, someone, { workspaceId: SPACE }))?.role.systemKey
    ).toBe("member");
    await new WorkspaceMemberRepository(h.db as never, events).updateRole(
      { workspaceId: SPACE, userId: someone, newRole: "viewer" },
      OWNER
    );
    expect(
      (await teamRoleOf(h.db, someone, { workspaceId: SPACE }))?.role.systemKey
    ).toBe("viewer");
  });

  it("a project seat from before limits nothing, a chosen one does", async () => {
    const at = { workspaceId: SPACE, projectId: PROJECT };
    const [before, chosen] = [await person(), await person()];
    for (const id of [before, chosen])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
        [SPACE, id]
      );
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
      [PROJECT, before]
    );
    await new ProjectMemberRepository(h.db as never, events).add(
      { projectId: PROJECT, userId: chosen, role: "viewer" },
      OWNER
    );
    for (const act of ["message.post", "comment.create"] as const) {
      const said = async (id: string) =>
        act === "message.post"
          ? (await roleAnswerOf(h.db, "message.post", id, at))?.answer
          : (await roleAnswerOf(h.db, "comment.create", id, at))?.answer;
      expect(await said(before)).toBe("goes_ahead");
      expect(await said(chosen)).toBe("never");
    }
  });

  it("added to a project with no role chosen, they hold the Member row there", async () => {
    const someone = await person();
    await new ProjectMemberRepository(h.db as never, events).add(
      { projectId: PROJECT, userId: someone, role: "member" },
      OWNER
    );
    expect(
      await q(
        `select m.role, r.system_key as key from project_members m
         join grant_roles r on r.id = m.team_role_id where m.user_id = $1`,
        [someone]
      )
    ).toEqual([{ role: "viewer", key: "member" }]);
    expect(
      (
        await roleAnswerOf(h.db, "message.post", someone, {
          workspaceId: SPACE,
          projectId: PROJECT,
        })
      )?.answer
    ).toBe("goes_ahead");
  });

  it("an open invite from before makes a seat nobody chose, until somebody does", async () => {
    const invite = { role: "viewer" as const, teamRoleId: null };
    const someone = await person();
    await new WorkspaceMemberRepository(h.db as never, events).add(
      {
        workspaceId: SPACE,
        userId: someone,
        role: invite.role,
        unchosen: isUnchosenViewer(invite),
      },
      OWNER
    );
    expect(await seatOf(someone)).toEqual({ role: "viewer", key: null });
    expect(isUnchosenViewer({ role: "viewer", teamRoleId: randomUUID() })).toBe(
      false
    );
    expect(isUnchosenViewer({ role: "editor", teamRoleId: null })).toBe(false);
  });

  it("an open viewer invite from before is measured as what its seat will do", async () => {
    const from = (invitedBy: string) =>
      assertInviteStillGives({
        type: "workspace",
        role: "viewer",
        teamRoleId: null,
        workspaceId: SPACE,
        invitedBy,
      });
    const was = UNCHOSEN_VIEWERS.until;
    try {
      // Its seat posts and comments: more than a Viewer may give.
      UNCHOSEN_VIEWERS.until = "as_before";
      await expect(from(CHOSEN)).rejects.toMatchObject({
        cause: { reasonCode: INVITE_ROLE_NOT_GIVEN },
      });
      await expect(from(MAKER)).resolves.toBeUndefined();
      // Its seat only views.
      UNCHOSEN_VIEWERS.until = "views";
      await expect(from(CHOSEN)).resolves.toBeUndefined();
      // Its seat is a Member's.
      UNCHOSEN_VIEWERS.until = "members";
      await expect(from(CHOSEN)).rejects.toMatchObject({
        cause: { reasonCode: INVITE_ROLE_NOT_GIVEN },
      });
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
  });

  it("the one line, through its three answers, in a space and on a project", async () => {
    const onProject = await person();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
      [SPACE, onProject]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
      [PROJECT, onProject]
    );
    const says = async () => [
      (await roleAnswerOf(h.db, "message.post", OLD, { workspaceId: SPACE }))
        ?.answer,
      (
        await roleAnswerOf(h.db, "message.post", onProject, {
          workspaceId: SPACE,
          projectId: PROJECT,
        })
      )?.answer,
      (await roleAnswerOf(h.db, "message.post", CHOSEN, { workspaceId: SPACE }))
        ?.answer,
    ];
    const was = UNCHOSEN_VIEWERS.until;
    try {
      UNCHOSEN_VIEWERS.until = "as_before";
      expect(await says()).toEqual(["goes_ahead", "goes_ahead", "never"]);
      UNCHOSEN_VIEWERS.until = "views";
      expect(await says()).toEqual(["never", "never", "never"]);
      UNCHOSEN_VIEWERS.until = "members";
      expect(await says()).toEqual(["goes_ahead", "goes_ahead", "never"]);
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
  });
});

describe("a Viewer at the pod", () => {
  it("only views in a space they have no seat in; a Member takes part; a nearer seat answers first", async () => {
    const [reads, takesPart] = [await person(), await person()];
    for (const id of [reads, takesPart])
      await q(
        `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
        [id]
      );
    const roles = new GrantRoleRepository(h.db as never);
    const viewer = (await roles.lock({ systemKey: "viewer" }, "share"))!;
    expect(
      await roles.assignToSeat({ kind: "pod", userId: reads }, viewer)
    ).toEqual({ seatRole: "member" });
    const says = async (id: string) =>
      Promise.all(
        INTERACTION_ROLE_ACTS.map((act) =>
          assertRoleMayInteract(id, act, { workspaceId: SPACE }).then(
            () => "goes_ahead",
            () => "never"
          )
        )
      );
    expect(new Set(await says(reads))).toEqual(new Set(["never"]));
    expect(new Set(await says(takesPart))).toEqual(new Set(["goes_ahead"]));
    await new WorkspaceMemberRepository(h.db as never, events).add(
      { workspaceId: SPACE, userId: reads, role: "editor" },
      OWNER
    );
    expect(new Set(await says(reads))).toEqual(new Set(["goes_ahead"]));
  });
});

describe("what is one's own", () => {
  const channel = async (type: string, owner: string) => {
    const id = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title) values ($1, $2, $3, $4, 'active', 'C')`,
      [id, owner, SPACE, type]
    );
    return id;
  };

  it("a Viewer talks with their AI in a conversation of their own, not in a room", async () => {
    const own = await channel("thread", CHOSEN);
    await expect(
      assertRoleMayPostToChannel(CHOSEN, own)
    ).resolves.toBeUndefined();
    await expect(
      assertRoleMayPostToChannel(CHOSEN, await channel("group", CHOSEN))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Somebody else is in it: a room like any other.
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(), $1, $2, 'human', 'member')`,
      [own, OLD]
    );
    await expect(assertRoleMayPostToChannel(CHOSEN, own)).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
  });

  it("a Viewer takes back their message and their reaction, and adds neither new words nor a new one", async () => {
    const room = await channel("group", OWNER);
    const said = async () => {
      const id = randomUUID();
      await q(
        `insert into messages (id, channel_id, role, user_id, content) values ($1, $2, 'user', $3, 'hi')`,
        [id, room, CHOSEN]
      );
      return id;
    };
    const as = router({
      update: messagingProcedures.updateMessage,
      remove: messagingProcedures.deleteMessage,
      react: messagingProcedures.toggleReaction,
    }).createCaller({ userId: CHOSEN, authenticated: true } as never);
    const messageId = await said();
    await q(
      `insert into message_reactions (id, message_id, user_id, emoji) values (gen_random_uuid(), $1, $2, 'ok')`,
      [messageId, CHOSEN]
    );
    const refused = { code: "FORBIDDEN" };
    await expect(
      as.update({ messageId, content: "new words" })
    ).rejects.toMatchObject(refused);
    await expect(
      as.react({ messageId, emoji: "no", on: true })
    ).rejects.toMatchObject(refused);
    await expect(
      as.react({ messageId, emoji: "ok", on: false })
    ).resolves.toEqual({ action: "removed" });
    await as.remove({ messageId });
    const [left] = await q<{ deleted_at: Date | null; content: string }>(
      `select deleted_at, content from messages where id = $1`,
      [messageId]
    );
    expect(left!.deleted_at).not.toBeNull();
    expect(left!.content).not.toBe("new words");
  });

  it("their own record in no space is theirs to delete, wherever it is homed; another's is not", async () => {
    const record = async (owner: string) => {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, title, type, workspace_id, home_workspace_id, properties, system_data)
         values ($1, $2, 'N', 'note', null, $3, '{}'::jsonb, '{}'::jsonb)`,
        [id, owner, SPACE]
      );
      return id;
    };
    const asked = async (owner: string) =>
      (
        await recordDeleteAnswer(CHOSEN, {
          workspaceId: null,
          entityId: await record(owner),
        })
      )?.answer ?? null;
    expect(await asked(CHOSEN)).toBeNull();
    expect(await asked(OWNER)).toBe("never");
  });

  it("a project's maker gives a co-owner's seat with no seat of their own; another editor does not", async () => {
    await expect(
      assertMayGiveProjectSeat(MAKER, PROJECT, "owner")
    ).resolves.toBeUndefined();
    const editor = await person();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
      [SPACE, editor]
    );
    await expect(
      assertMayGiveProjectSeat(editor, PROJECT, "owner")
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ROLE_WIDER_THAN_GIVER).toBeTruthy();
  });
});

describe("a default row counts as edited only when somebody edited it", () => {
  const editor = async () =>
    (await teamRoleOf(h.db, MAKER, { workspaceId: SPACE }))!.role;
  const mark = (at: string) =>
    q(
      `update grant_roles set permissions = array['entity.*.read'], edited_at = ${at} where system_key = 'editor'`
    );

  it("a mark as old as the row is no edit; a later one is", async () => {
    try {
      await mark("created_at");
      expect((await editor()).edited).toBe(false);
      expect((await editor()).permissions.length).toBeGreaterThan(1);
      await mark("created_at + interval '1 minute'");
      expect((await editor()).edited).toBe(true);
      expect((await editor()).permissions).toEqual(["entity.*.read"]);
    } finally {
      await q(
        `update grant_roles set edited_at = null where system_key = 'editor'`
      );
    }
  });
});
