/**
 * `session.unblocked` names the closed session only when the person waiting may
 * open it: the same rule as the goal and entity blockers. Real: the unblock
 * rule, the dependency reads and the session access rule on PGlite. Only the
 * notification write is captured.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  created: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client);
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("@synap/events", () => ({
  registerReactor: () => {},
}));

vi.mock("../NotificationService.js", () => ({
  NotificationService: {
    create: async (input: Record<string, unknown>) => {
      h.created.push(input);
      return "n-1";
    },
  },
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { hearUnblock } from "../../__tests__/hear-unblock.js";
import { DELIVERED_REASON } from "../../services/links/blocked-by-waits.js";

const WAITER = "user-waiter";
const OTHER = "user-other";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(userId: string, title: string, status: string) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, title, status, created_at, updated_at)
     values ($1, $2, null, $3, $4, $5, now(), now())`,
    [id, userId, title, title, status]
  );
  return id;
}

/**
 * Closes the session `Launch` waited on. `released`: the delivery already
 * released the link (it may run before the notice), so only the notice's own
 * rule decides what is named.
 */
async function closeBlockerOf(blockerOwner: string, released = false) {
  const blocker = await session(blockerOwner, "Price the plans", "closed");
  const waiting = await session(WAITER, "Launch", "active");
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at)
     values (gen_random_uuid(), 'session', $1, 'session', $2, 'blocked_by', now())`,
    [waiting, blocker]
  );
  if (released) {
    await q(
      `update links set state = 'released', release_reason = $1, released_at = now()
       where from_id = $2`,
      [DELIVERED_REASON.session, waiting]
    );
  }
  await hearUnblock({
    subjectType: "focus_session",
    action: "closed",
    subjectId: blocker,
    userId: blockerOwner,
    workspaceId: null,
    data: { sessionId: blocker },
  } as never);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email) values ($1, 'w@x.test'), ($2, 'o@x.test')`,
    [WAITER, OTHER]
  );
  // Both are people of the pod: a session with no space is read by one.
  const space = randomUUID();
  await q(`insert into workspaces (id, name, owner_id) values ($1,'A',$2)`, [
    space,
    WAITER,
  ]);
  for (const user of [WAITER, OTHER]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [space, user]
    );
  }
});

beforeEach(() => {
  h.created.length = 0;
});

describe("the blocker's name in session.unblocked", () => {
  it("is said when the person waiting may open the session", async () => {
    await closeBlockerOf(WAITER);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      userId: WAITER,
      data: { blockerTitle: "Price the plans" },
    });
  });

  it("is the fallback words when they may not", async () => {
    await closeBlockerOf(OTHER, true);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      userId: WAITER,
      data: { blockerTitle: "A blocking session" },
    });
  });
});
