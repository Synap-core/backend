/**
 * WHICH PLAYBOOKS A CRITERION IS OFFERED, through the real door
 * (`tracks.criterionPlaybooks`) on PGlite: the real matcher, the real read
 * floor, the real write floor and the real scorecard. Nothing is stubbed.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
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
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { tracksRouter } from "../../../routers/tracks.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const VIEWER = "22222222-2222-4222-8222-222222222222";
const HOME = randomUUID();
const PRIVATE = randomUUID();
const PROJECT = randomUUID();
const PAGE_KIND = randomUUID();
const PAGE = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function playbook(
  name: string,
  over: {
    workspaceId?: string | null;
    description?: string;
    metadata?: unknown;
    subject?: unknown;
    scope?: string;
    status?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, description, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, subject_profile, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'is-agent', 'Do it', 1, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $8::jsonb, $9::jsonb, now(), now())`,
    [
      id,
      name,
      over.description ?? null,
      OWNER,
      over.workspaceId === undefined ? HOME : over.workspaceId,
      over.status ?? "active",
      over.scope ?? "session",
      over.subject ? JSON.stringify(over.subject) : null,
      JSON.stringify(over.metadata ?? {}),
    ]
  );
  return id;
}

async function goal(
  statement: string,
  snapshot: unknown = {},
  over: { projectId?: string; playbookId?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, playbook_id, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Goal', $4::jsonb, '1', 'active', $5::jsonb, $6, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      over.projectId ?? PROJECT,
      OWNER,
      JSON.stringify(snapshot),
      JSON.stringify([
        { key: "live", statement, check: { kind: "human" } },
        { key: "other", statement: "Zzz qqq", check: { kind: "human" } },
      ]),
      over.playbookId ?? null,
    ]
  );
  return id;
}

const ask = (userId: string, id: string, criterionKey = "live") =>
  tracksRouter
    .createCaller({ userId, authenticated: true } as never)
    .criterionPlaybooks({ id, criterionKey });

let landing: string;
let review: string;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Viewer', 'human')`,
    [OWNER, VIEWER]
  );
  for (const id of [HOME, PRIVATE]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      id.slice(0, 6),
      OWNER,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, OWNER]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
    [randomUUID(), HOME, VIEWER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Website', 'active', now(), now())`,
    [PROJECT, OWNER, HOME]
  );
  await q(
    `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active) values ($1, 'webpage', 'Web page', $2, $3, true)`,
    [PAGE_KIND, HOME, OWNER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1, $2, $3, 'webpage', $4, 'Our page', '{}'::jsonb)`,
    [PAGE, OWNER, HOME, PAGE_KIND]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, workspace_id, created_at) values ($1, 'project', $2, 'entity', $3, 'targets', $4, $5, now())`,
    [randomUUID(), PROJECT, PAGE, OWNER, HOME]
  );
  landing = await playbook("Publish the landing page", {
    description: "Write, check and publish a landing page on the address.",
    subject: { profileSlug: "webpage" },
  });
  review = await playbook("Outside review");
}, 180_000);

describe("tracks.criterionPlaybooks", () => {
  it("what the goal's template names comes first, then what the words match", async () => {
    const template = await playbook("Landing goal", {
      scope: "project",
      metadata: { goal: { movedBy: { live: ["Outside review"] } } },
    });
    const id = await goal("The landing page is published on its address.", {
      playbookId: template,
    });
    const read = await ask(OWNER, id);
    expect(read.playbooks.map((p) => [p.id, p.why])).toEqual([
      [review, "declared"],
      [landing, "suggested"],
    ]);
    // Named for one check, never for another.
    expect((await ask(OWNER, id, "other")).playbooks).toEqual([]);
  });

  it("starts about the goal's subject, in the playbook's space", async () => {
    const id = await goal("The landing page is published on its address.");
    const [found] = (await ask(OWNER, id)).playbooks;
    expect(found).toMatchObject({
      id: landing,
      subjectId: PAGE,
      workspaceId: HOME,
      blocked: null,
      runs: { ended: 0, checked: 0 },
    });
  });

  it("one that works on another kind of record does not start from here", async () => {
    await playbook("Send the quarterly invoice", {
      subject: { profileSlug: "invoice" },
    });
    const template = await playbook("Billing goal", {
      scope: "project",
      metadata: { goal: { movedBy: { live: ["Send the quarterly invoice"] } } },
    });
    const id = await goal("Money arrives.", { playbookId: template });
    expect((await ask(OWNER, id)).playbooks).toEqual([
      // No such kind in this space: there is no record to choose.
      expect.objectContaining({
        blocked: "record",
        subjectId: null,
        record: null,
      }),
    ]);
  });

  it("the kind of record a start must name, and where a new one is kept; none for a playbook kept for one record", async () => {
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active, entity_scope) values
         ($1, 'house', 'House', $3, $4, true, 'workspace'), ($2, 'visitor', 'Visitor', $3, $4, true, 'pod')`,
      [randomUUID(), randomUUID(), HOME, OWNER]
    );
    await playbook("Visit a house", { subject: { profileSlug: "house" } });
    await playbook("Greet a visitor", { subject: { profileSlug: "visitor" } });
    await playbook("Repair that house", {
      subject: { profileSlug: "house", entityId: randomUUID() },
    });
    const template = await playbook("Visits goal", {
      scope: "project",
      metadata: {
        goal: {
          movedBy: {
            live: ["Visit a house", "Greet a visitor", "Repair that house"],
          },
        },
      },
    });
    const id = await goal("Visits happen.", { playbookId: template });
    const read = (await ask(OWNER, id)).playbooks;
    expect(read.map((p) => [p.name, p.blocked, p.record])).toEqual([
      [
        "Visit a house",
        "record",
        { kind: "house", scope: "workspace", role: false },
      ],
      [
        "Greet a visitor",
        "record",
        { kind: "visitor", scope: "pod", role: false },
      ],
      ["Repair that house", "record", null],
    ]);
    // Who may not start there is told that, not asked for a record.
    const theirs = (await ask(VIEWER, id)).playbooks;
    expect(theirs.map((p) => [p.blocked, p.record])).toEqual([
      ["no_access", null],
      ["no_access", null],
      ["no_access", null],
    ]);
  });

  it("one shared word is no match: none fits, said as an empty list", async () => {
    const id = await goal("Every page loads fast.");
    expect((await ask(OWNER, id)).playbooks).toEqual([]);
  });

  it("a reader of the space may not start, and is never told of a playbook they cannot see", async () => {
    await playbook("Secret launch plan", { workspaceId: PRIVATE });
    const template = await playbook("Launch goal", {
      scope: "project",
      metadata: {
        goal: { movedBy: { live: ["Secret launch plan", "Outside review"] } },
      },
    });
    const id = await goal("Launch happens.", { playbookId: template });
    const mine = await ask(OWNER, id);
    expect(mine.playbooks.map((p) => p.name)).toEqual([
      "Secret launch plan",
      "Outside review",
    ]);
    expect(mine.playbooks.map((p) => p.blocked)).toEqual([null, null]);
    const theirs = await ask(VIEWER, id);
    expect(theirs.playbooks.map((p) => [p.name, p.blocked])).toEqual([
      ["Outside review", "no_access"],
    ]);
    expect(JSON.stringify(theirs)).not.toContain("Secret");
    // That there is one more is said, without its name.
    expect(theirs.missing).toEqual([
      { name: null, space: null, install: null },
    ]);
  });

  it("counts the reader's own ended runs, and how many were checked", async () => {
    const done = randomUUID();
    for (const [id, user] of [
      [done, OWNER],
      [randomUUID(), OWNER],
      [randomUUID(), VIEWER],
    ]) {
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, playbook_id, goal, status, criteria, closed_at, created_at) values ($1, $2, $3, $4, 'Run', 'closed', '[{"key":"ok","statement":"Ok","check":{"kind":"human"}}]'::jsonb, now(), now())`,
        [id, user, HOME, review]
      );
    }
    await q(
      `insert into session_evaluations (id, session_id, criterion_key, verdict, evaluator_kind, attempt, created_at) values ($1, $2, 'ok', 'pass', 'human', 1, now())`,
      [randomUUID(), done]
    );
    const template = await playbook("Review goal", {
      scope: "project",
      metadata: { goal: { movedBy: { live: ["Outside review"] } } },
    });
    const id = await goal("Somebody agrees.", { playbookId: template });
    expect((await ask(OWNER, id)).playbooks[0]!.runs).toEqual({
      ended: 2,
      checked: 1,
    });
  });

  it("a playbook of another space, shared with the goal's: a member of the goal's space only can start it, there", async () => {
    const member = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'c@x.test', 'Member', 'human')`,
      [member]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), HOME, member]
    );
    const shared = await playbook("Shared from elsewhere", {
      workspaceId: PRIVATE,
    });
    await q(
      `insert into space_access (object_type, object_id, workspace_id, granted_by, granted_at) values ('playbook', $1, $2, $3, now())`,
      [shared, HOME, OWNER]
    );
    const template = await playbook("Sharing goal", {
      scope: "project",
      metadata: { goal: { movedBy: { live: ["Shared from elsewhere"] } } },
    });
    const id = await goal("Sharing works.", { playbookId: template });
    expect((await ask(member, id)).playbooks).toEqual([
      expect.objectContaining({
        id: shared,
        workspaceId: HOME,
        blocked: null,
      }),
    ]);
  });

  it("a project in no space: a pod-wide playbook has nowhere to run, and that is the reason given", async () => {
    const loose = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
       values ($1, $2, null, 'Loose', 'active', now(), now())`,
      [loose, OWNER]
    );
    await playbook("Pod wide method", { workspaceId: null });
    const template = await playbook("Loose goal", {
      scope: "project",
      metadata: {
        goal: { movedBy: { live: ["Pod wide method", "Outside review"] } },
      },
    });
    const id = await goal(
      "It is true.",
      { playbookId: template },
      { projectId: loose }
    );
    // One with a home of its own still runs there.
    expect(
      (await ask(OWNER, id)).playbooks.map((p) => [
        p.name,
        p.workspaceId,
        p.blocked,
      ])
    ).toEqual([
      ["Pod wide method", null, "no_space"],
      ["Outside review", HOME, null],
    ]);
  });

  it("the playbook the goal itself follows is the goal's, never 'named for this check'", async () => {
    const id = await goal("Something else.", {}, { playbookId: review });
    expect((await ask(OWNER, id)).playbooks.map((p) => [p.id, p.why])).toEqual([
      [review, "goal"],
    ]);
  });

  it("a run that passed only the goal's check was checked", async () => {
    const own = await playbook("Checked by the goal");
    const template = await playbook("Checked goal", {
      scope: "project",
      metadata: { goal: { movedBy: { live: ["Checked by the goal"] } } },
    });
    const id = await goal("Somebody agrees again.", { playbookId: template });
    const run = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, playbook_id, track_id, goal, status, criteria, closed_at, created_at) values ($1, $2, $3, $4, $5, 'Run', 'closed', $6::jsonb, now(), now())`,
      [
        run,
        OWNER,
        HOME,
        own,
        id,
        JSON.stringify([
          {
            key: "live",
            statement: "Somebody agrees again.",
            check: { kind: "human" },
            required: false,
            fromGoal: id,
          },
        ]),
      ]
    );
    await q(
      `insert into session_evaluations (id, session_id, criterion_key, verdict, evaluator_kind, attempt, created_at) values ($1, $2, 'live', 'pass', 'human', 1, now())`,
      [randomUUID(), run]
    );
    expect((await ask(OWNER, id)).playbooks[0]!.runs).toEqual({
      ended: 1,
      checked: 1,
    });
  });

  it("a goal the reader cannot see, or a check it does not have, is not found", async () => {
    const id = await goal("Anything at all.");
    await expect(ask(randomUUID(), id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(ask(OWNER, id, "nope")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
