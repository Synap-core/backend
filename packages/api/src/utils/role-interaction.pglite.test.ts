/**
 * INTERACTION ACTS answered by a person's team role (founder, 29 Dec 2026:
 * "viewer can only view, member can interact"), on PGlite: every
 * @synap/database table from the Drizzle schema (`pgliteAllTablesDdl`), then
 * the REAL migrations 0505 and 0597 (the five default rows, Member's acts).
 *
 * Driven through real doors where they are cheap: a channel post
 * (`channels.narrate` as a person, which asks the same gate every post door
 * calls) and a comment (`postComment`, the one door the router, MCP and Hub
 * share), counting the rows written. `session.start` and `ask.answer` are
 * asked through the helper (and, for the answer, the session door's own
 * place read).
 *
 * Pinned:
 *  - a space VIEWER is refused a post and a comment, and NOTHING is written;
 *    a pod member who is a space viewer is a viewer there (nearest seat wins);
 *  - a pod MEMBER with no space seat posts and comments (pod seat → Member row);
 *  - a space EDITOR and the space OWNER post and comment;
 *  - an AI acting for a viewer is refused too;
 *  - a custom role on the Viewer base with `message.post` going ahead posts,
 *    and still may not comment (an act it does not name takes its base's);
 *  - session.start / ask.answer: viewer never; member, editor, owner go ahead;
 *    no seat at all is allowed (reach decides alone).
 *
 * Stubbed: the tRPC auth middlewares, the realtime emit, the event append.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
    eventRepository: { append: async () => undefined },
  };
});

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

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  UNCHOSEN_VIEWERS,
  UNCHOSEN_VIEWER_CHOICES,
  type UnchosenViewers,
} from "@synap-core/types/grants";
import { router } from "../trpc.js";
import { crudProcedures } from "../routers/channels/crud.js";
import { postComment } from "../services/comments/comments.js";
import {
  assertRoleMayAnswerSession,
  assertRoleMayInteract,
  assertRoleMayPostToChannel,
  roleMayNotInteract,
} from "./role-interaction.js";

const OWNER = "rina-owner";
const EDITOR = "eddie-editor";
const VIEWER = "vera-viewer"; // a space viewer, and a pod member
const MEMBER = "pat-member"; // a pod member with no space seat
const POSTER = "polly-poster"; // a space viewer whose role may post
const STRANGER = "sam-no-seat";
const SEATED = "sol-seated"; // a space editor, seated Viewer on two projects
const OLD_SEAT = "olga-old-seat"; // a space viewer whose seat points to no role
const LISTENER = "lou-listens"; // a space editor who never comments on one project
const PROJECT_MEMBER = "mia-project-member"; // a space editor, seated Member on a project
const AGENT = "scout-for-vera";
const WS = randomUUID();
const SESSION = randomUUID();
const SHARED_DOC = randomUUID();
const PROJECT = randomUUID();
const PROJECT_DOC = randomUUID();
const POINTED_PROJECT = randomUUID(); // SEATED's seat points to the Viewer row there, to none on PROJECT
const POINTED_DOC = randomUUID();
const POINTED_RECORD = randomUUID();
const PROJECT_RECORD = randomUUID();

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Uuid = ReturnType<typeof randomUUID>;
const CHANNEL: Record<string, Uuid> = {};
const OWN_DOC: Record<string, Uuid> = {};

const narrate = (userId: string) =>
  router({ narrate: crudProcedures.narrate }).createCaller({
    userId,
    authenticated: true,
    workspaceId: WS,
  } as never);

const messageCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from messages`))
      .rows[0]!.n
  );

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  for (const id of [
    OWNER,
    EDITOR,
    VIEWER,
    MEMBER,
    POSTER,
    STRANGER,
    LISTENER,
    SEATED,
    OLD_SEAT,
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$1,'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,$1,'agent',$3)`,
    [AGENT, `${AGENT}@x.test`, VIEWER]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1,'Jobs',$2)`, [
    WS,
    OWNER,
  ]);
  const { rows } = await q<{ id: string }>(
    `insert into grant_roles (scope, name, permissions, for_people, base, acts, came_from)
     values ('pod', 'Poster', ARRAY['entity.*.read']::text[], true, 'viewer', '{"message.post":"goes_ahead"}'::jsonb, 'person')
     returning id`
  );
  const [viewerRow] = (
    await q<{ id: string }>(
      `select id from grant_roles where system_key = 'viewer'`
    )
  ).rows;
  for (const [user, role, teamRoleId] of [
    [OWNER, "owner", null],
    [EDITOR, "editor", null],
    // Chosen: one from before team roles is a Member (`roles-update-day`).
    [VIEWER, "viewer", viewerRow!.id],
    [POSTER, "viewer", rows[0]!.id],
  ] as const)
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), WS, user, role, teamRoleId]
    );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "member"],
    [MEMBER, "member"],
  ] as const)
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), user, role]
    );
  // One run channel and one own document per person, in the space (the
  // member's own with no space: the pod seat answers).
  for (const who of [OWNER, EDITOR, VIEWER, MEMBER, POSTER]) {
    const space = who === MEMBER ? null : WS;
    CHANNEL[who] = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title)
       values ($1,$2,$3,'run','active','Run')`,
      [CHANNEL[who], who, space]
    );
    OWN_DOC[who] = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
       values ($1,$2,$3,'Plan','markdown',1,1)`,
      [OWN_DOC[who], who, space]
    );
  }
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
     values ($1,$2,$3,'Shared','markdown',1,1)`,
    [SHARED_DOC, OWNER, WS]
  );
  // A project with a record and its document, and an editor of the space whose
  // role on that project never comments.
  for (const [project, doc, record] of [
    [PROJECT, PROJECT_DOC, PROJECT_RECORD],
    [POINTED_PROJECT, POINTED_DOC, POINTED_RECORD],
  ] as const) {
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site')`,
      [project, OWNER, WS]
    );
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
       values ($1,$2,$3,'Site notes','markdown',1,1)`,
      [doc, OWNER, WS]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, title, type, document_id) values ($1,$2,$3,'Site','note',$4)`,
      [record, OWNER, WS, doc]
    );
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
      [randomUUID(), OWNER, record, project]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id)
     values ($1,$2,$3,'editor',null),
            ($4,$2,$5,'viewer',null)`,
    [randomUUID(), WS, SEATED, randomUUID(), OLD_SEAT]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role, team_role_id)
     values ($1,$2,$3,'viewer',null),
            ($4,$5,$3,'viewer',(select id from grant_roles where system_key = 'viewer'))`,
    [randomUUID(), PROJECT, SEATED, randomUUID(), POINTED_PROJECT]
  );
  const { rows: listens } = await q<{ id: string }>(
    `insert into grant_roles (scope, name, permissions, for_people, base, acts, came_from)
     values ('pod', 'Listener', ARRAY['entity.*.read','entity.*.update']::text[], true, 'editor', '{"comment.create":"never"}'::jsonb, 'person')
     returning id`
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), WS, LISTENER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
    [randomUUID(), PROJECT, LISTENER, listens[0]!.id]
  );
  // A space editor chosen Member on a project: that role is written on the seat.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), WS, PROJECT_MEMBER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role, team_role_id)
     values ($1,$2,$3,'viewer',(select id from grant_roles where system_key = 'member'))`,
    [randomUUID(), PROJECT, PROJECT_MEMBER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal) values ($1,$2,$3,'Plan the jobs')`,
    [SESSION, VIEWER, WS]
  );
}, 120_000);

const post = (who: string) =>
  narrate(who).narrate({
    channelId: CHANNEL[who]!,
    content: `hello from ${who}`,
    role: "user",
  });
const comment = (who: string, documentId = SHARED_DOC) =>
  postComment({
    userId: who,
    anchor: { kind: "document", documentId },
    content: `comment by ${who}`,
  });

describe("a space viewer only views: a post and a comment are refused, nothing is written", () => {
  it("is refused a channel post, in words, and no message is written", async () => {
    const before = await messageCount();
    await expect(post(VIEWER)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("message.post"),
    });
    expect(await messageCount()).toBe(before);
  });

  it("is refused a comment, and no message is written", async () => {
    const before = await messageCount();
    await expect(comment(VIEWER)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("comment.create"),
    });
    expect(await messageCount()).toBe(before);
  });

  it("is a viewer even with a pod member seat: the nearest seat (the space's) wins", async () => {
    const { rows } = await q<{ pod_role: string }>(
      `select pod_role from pod_members where user_id = $1`,
      [VIEWER]
    );
    expect(rows[0]!.pod_role).toBe("member");
    expect(await codeOf(post(VIEWER))).toBe("FORBIDDEN");
  });

  it("an AI acting for the viewer is refused the post", async () => {
    await expect(
      assertRoleMayPostToChannel(AGENT, CHANNEL[VIEWER]!)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      assertRoleMayInteract(AGENT, "message.post", { workspaceId: WS })
    ).rejects.toMatchObject({ message: roleMayNotInteract("message.post") });
  });
});

describe("a member and above interact", () => {
  it("a pod MEMBER with no space seat posts and comments (pod seat → the Member row)", async () => {
    const before = await messageCount();
    expect(await codeOf(post(MEMBER))).toBe("OK");
    expect(await codeOf(comment(MEMBER, OWN_DOC[MEMBER]))).toBe("OK");
    expect(await messageCount()).toBe(before + 2);
  });

  it("a space EDITOR posts and comments", async () => {
    expect(await codeOf(post(EDITOR))).toBe("OK");
    expect(await codeOf(comment(EDITOR))).toBe("OK");
  });

  it("the space OWNER posts and comments", async () => {
    expect(await codeOf(post(OWNER))).toBe("OK");
    expect(await codeOf(comment(OWNER))).toBe("OK");
  });

  it("a custom role on the Viewer base with message.post going ahead posts, but may not comment", async () => {
    expect(await codeOf(post(POSTER))).toBe("OK");
    await expect(comment(POSTER)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("comment.create"),
    });
  });
});

describe("session.start and ask.answer: the helper's answer per seat", () => {
  it("a viewer never; a member, an editor and an owner go ahead; no seat is left to reach", async () => {
    for (const act of ["session.start", "ask.answer"] as const) {
      await expect(
        assertRoleMayInteract(VIEWER, act, { workspaceId: WS })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleMayNotInteract(act),
      });
      await expect(
        assertRoleMayInteract(AGENT, act, { workspaceId: WS })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      for (const who of [MEMBER, EDITOR, OWNER])
        await assertRoleMayInteract(who, act, {
          workspaceId: who === MEMBER ? null : WS,
        });
      await assertRoleMayInteract(STRANGER, act, { workspaceId: null });
    }
  });

  it("answering a session asks at the session's own space", async () => {
    await expect(
      assertRoleMayAnswerSession(VIEWER, SESSION)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("ask.answer"),
    });
    await assertRoleMayAnswerSession(EDITOR, SESSION);
    // A session that is not found is left to the door's own refusal.
    await assertRoleMayAnswerSession(VIEWER, randomUUID());
  });
});

describe("a role on a project that never comments", () => {
  it("is refused on the project's record and on its document, a reply too; elsewhere it comments", async () => {
    const onRecord = (who: string) =>
      postComment({
        userId: who,
        anchor: { kind: "entity", entityId: PROJECT_RECORD },
        content: `about the site, ${who}`,
      });
    // Somebody else opens the threads.
    const { rootId } = await comment(EDITOR, PROJECT_DOC);
    expect(await codeOf(onRecord(EDITOR))).toBe("OK");
    const before = await messageCount();
    for (const refused of [
      comment(LISTENER, PROJECT_DOC),
      onRecord(LISTENER),
      postComment({ userId: LISTENER, parentId: rootId, content: "me too" }),
    ])
      await expect(refused).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleMayNotInteract("comment.create"),
      });
    expect(await messageCount()).toBe(before);
    expect(await codeOf(comment(LISTENER))).toBe("OK");
  });
});

describe("a Member chosen on a project takes part there", () => {
  it("comments on the project's document and record, and posts, as the space's role would let them; a Viewer chosen there is refused", async () => {
    expect(await codeOf(comment(PROJECT_MEMBER, PROJECT_DOC))).toBe("OK");
    expect(
      await codeOf(
        assertRoleMayInteract(PROJECT_MEMBER, "message.post", {
          workspaceId: WS,
          projectId: PROJECT,
        })
      )
    ).toBe("OK");
    // The control: the same space editor, chosen Viewer on the other project.
    expect(await codeOf(comment(SEATED, POINTED_DOC))).toBe("FORBIDDEN");
  });
});

/** Runs `check` under each answer the switch for unchosen viewers can give. */
async function underEachAnswer(
  check: (until: UnchosenViewers) => Promise<void>
): Promise<void> {
  const now = UNCHOSEN_VIEWERS.until;
  try {
    for (const until of UNCHOSEN_VIEWER_CHOICES) {
      UNCHOSEN_VIEWERS.until = until;
      await check(until);
    }
  } finally {
    UNCHOSEN_VIEWERS.until = now;
  }
}

describe("a chosen Viewer only views; a viewer seat nobody chose the role of follows the switch", () => {
  it("a space editor whose Viewer role was chosen on a project neither comments nor posts there; elsewhere they do", async () => {
    const before = await messageCount();
    await expect(comment(SEATED, POINTED_DOC)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("comment.create"),
    });
    await expect(
      assertRoleMayInteract(SEATED, "message.post", {
        workspaceId: WS,
        projectId: POINTED_PROJECT,
      })
    ).rejects.toMatchObject({ message: roleMayNotInteract("message.post") });
    expect(await messageCount()).toBe(before);
    expect(await codeOf(comment(SEATED))).toBe("OK");
  });

  it("an unchosen viewer seat, on a project or in the space, comments and posts as the switch says", () =>
    underEachAnswer(async (until) => {
      const expected = until === "views" ? "FORBIDDEN" : "OK";
      for (const [who, doc, projectId] of [
        [SEATED, PROJECT_DOC, PROJECT],
        [OLD_SEAT, SHARED_DOC, null],
      ] as const) {
        expect(await codeOf(comment(who, doc)), who).toBe(expected);
        expect(
          await codeOf(
            assertRoleMayInteract(who, "message.post", {
              workspaceId: WS,
              projectId,
            })
          ),
          who
        ).toBe(expected);
      }
      expect(await codeOf(comment(SEATED, POINTED_DOC))).toBe("FORBIDDEN");
    }));
});
