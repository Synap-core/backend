/**
 * In a space, having asked for a request counts with a seat that may WRITE
 * there: one who only reads asks, and somebody who writes decides. Refusing
 * one's own is always theirs.
 *
 * Real: the tables, the review ladder with both readers of its facts, the
 * approve and refuse doors. Stood in for: the presence proof.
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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../proposals.js";
import {
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
} from "./review-authority.js";

const [OWNER, EDITOR, VIEWER, NAMED, POD_ADMIN, VIEWERS_AGENT, EDITORS_AGENT] =
  Array.from({ length: 7 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
const [SPACE, NAMED_SPACE, POD_ADMIN_SPACE, PROJECT, READ_PROJECT, SESSION] =
  Array.from({ length: 6 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, creator] of [
    [OWNER, "human", null],
    [EDITOR, "human", null],
    [VIEWER, "human", null],
    [NAMED, "human", null],
    [POD_ADMIN, "human", null],
    [VIEWERS_AGENT, "agent", VIEWER],
    [EDITORS_AGENT, "agent", EDITOR],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, creator]
    );
  for (const [id, owner, slug] of [
    [SPACE, OWNER, null],
    [NAMED_SPACE, NAMED, null],
    [POD_ADMIN_SPACE, POD_ADMIN, "pod-admin"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Space', $2, $3, '{}'::jsonb)`,
      [id, owner, slug]
    );
  for (const [space, user, role] of [
    [SPACE, OWNER, "owner"],
    [SPACE, EDITOR, "editor"],
    [SPACE, VIEWER, "viewer"],
    [POD_ADMIN_SPACE, POD_ADMIN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  for (const [project, role] of [
    [PROJECT, "editor"],
    [READ_PROJECT, "viewer"],
  ]) {
    await q(
      `insert into projects (id, workspace_id, user_id, name, status) values ($1, $2, $3, 'Launch', 'active')`,
      [project, SPACE, OWNER]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), project, VIEWER, role]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, status, title, goal) values ($1, $2, $3, 'active', 'Mine', 'Mine')`,
    [SESSION, VIEWER, SPACE]
  );
}, 120_000);

interface Asked {
  id: string;
  workspaceId: string | null;
  projectId: string | null;
  data: Record<string, unknown>;
  agentUserId: string | null;
  subjectUserId: string;
  targetType: string;
  targetId: string;
  sessionId: null;
  proposalType: string;
}
/** A request somebody made themselves, or through their agent. */
const asked = (
  person: string,
  kind: string,
  over: Partial<Asked> = {}
): Asked => {
  const [targetType, proposalType] = kind.split("/") as [string, string];
  return {
    id: randomUUID(),
    workspaceId: SPACE,
    projectId: null,
    data: { sourceId: over.agentUserId ?? person },
    agentUserId: null,
    subjectUserId: person,
    targetType,
    targetId: randomUUID(),
    sessionId: null,
    proposalType,
    ...over,
  };
};

/** One request, and the same on a page of them: one answer. */
async function may(userId: string, row: Asked) {
  const one = async (purpose: "approve" | "reject") =>
    (
      await computeCanReviewApproval({
        proposal: row,
        userId,
        roster: true,
        purpose,
        actingAgentUserId: null,
      })
    ).allowed;
  const page = await resolveViewerReviewVerdicts({
    userId,
    roster: true,
    actingAgentUserId: null,
    rows: [row],
  });
  const approve = await one("approve");
  expect(page.get(row.id)!.viewerCanReview, "the page says the same").toBe(
    approve
  );
  return { approve, refuse: await one("reject") };
}
const APPROVES = { approve: true, refuse: true };
const REFUSES_ONLY = { approve: false, refuse: true };

describe.each([
  "document/create",
  "entity/create",
  "knowledgeKey/create",
  "tool/create",
])("%s, asked for by somebody who only reads the space", (kind) => {
  it.each([
    ["themselves", null],
    ["through their agent", VIEWERS_AGENT],
  ])("%s: theirs to refuse, not to approve", async (_how, agentUserId) => {
    const row = asked(VIEWER, kind, { agentUserId });
    expect(await may(VIEWER, row)).toEqual(REFUSES_ONLY);
    expect(await may(OWNER, row)).toEqual(APPROVES);
    expect(await may(POD_ADMIN, row)).toEqual(APPROVES);
  });
});

describe("somebody who may write there approves their own, as ever", () => {
  it.each([
    ["asked themselves (they ask first)", null],
    ["asked by their agent", EDITORS_AGENT],
  ])("an editor, %s", async (_how, agentUserId) => {
    expect(
      await may(EDITOR, asked(EDITOR, "document/create", { agentUserId }))
    ).toEqual(APPROVES);
  });

  it("the owner by name, who has no member's row", async () => {
    expect(
      await may(
        NAMED,
        asked(NAMED, "document/create", { workspaceId: NAMED_SPACE })
      )
    ).toEqual(APPROVES);
  });

  it("a writer of the project, for what is filed into it only", async () => {
    const into = { projectId: PROJECT };
    expect(await may(VIEWER, asked(VIEWER, "document/create", into))).toEqual(
      APPROVES
    );
    expect(await may(VIEWER, asked(VIEWER, "tool/create", into))).toEqual(
      REFUSES_ONLY
    );
    expect(
      await may(
        VIEWER,
        asked(VIEWER, "document/create", { projectId: READ_PROJECT })
      )
    ).toEqual(REFUSES_ONLY);
  });

  it("the person of the session it changes", async () => {
    const change = (targetId: string) =>
      asked(VIEWER, "focus_session/update", { targetId });
    expect(await may(VIEWER, change(SESSION))).toEqual(APPROVES);
  });

  it("a request in no space, and a message from one's own account", async () => {
    expect(
      await may(VIEWER, asked(VIEWER, "document/create", { workspaceId: null }))
    ).toEqual(APPROVES);
    expect(
      await may(VIEWER, asked(VIEWER, "messaging/messaging.external.send"))
    ).toEqual(APPROVES);
  });
});

it("at the approve door: a page a reader asked for is made on a writer's yes", async () => {
  const row = asked(VIEWER, "document/create", {
    data: {
      sourceId: VIEWER,
      data: { title: "Plan", type: "markdown", content: "# Plan" },
    },
  });
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, now(), now())`,
    [
      row.id,
      row.targetType,
      row.proposalType,
      row.targetId,
      JSON.stringify(row.data),
      SPACE,
      VIEWER,
    ]
  );
  const as = async (userId: string) =>
    proposalsRouter.createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: SPACE,
    } as never);
  await expect(
    (await as(VIEWER)).approve({ proposalId: row.id })
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(
    await q(`select id from documents where id = $1`, [row.targetId])
  ).toEqual([]);
  const [still] = await q<{ status: string }>(
    `select status from proposals where id = $1`,
    [row.id]
  );
  expect(still!.status).toBe("pending");
  await (await as(VIEWER)).reject({ proposalId: row.id });
  const [refused] = await q<{ status: string }>(
    `select status from proposals where id = $1`,
    [row.id]
  );
  expect(refused!.status).toBe("rejected");
});
