/**
 * "Everybody in the space" is whoever the space rule itself lets in: a
 * conversation counts as read by everybody only when no other reader is missed
 * (founder decision eff3f76e, 2026-12-26). The REAL `channelsEverybodyReads`
 * and `userVisibleWhere` on PGlite, one other person on the pod at a time.
 * Rows hold:
 *   - in a space open to the pod, whoever the space rule lets in is counted;
 *   - with no space, everybody on the pod and in a project is;
 *   - an agent is not one more person.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { and, eq } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { db, userVisibleWhere } from "@synap/database";
import { channelsEverybodyReads } from "@synap/database/channel-visibility";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = randomUUID(); // has the conversation, owns every space
const OTHER = randomUUID(); // the one other person, or agent
const OPEN = randomUUID(); // open to the pod
const JOINABLE = randomUUID(); // open to the pod, the other way of saying it
const CLOSED = randomUUID(); // its members' only
const ELSEWHERE = randomUUID(); // closed too, not the one asked about
const CHAT = randomUUID(); // OWNER's, with somebody outside

const user = (id: string, type = "human") =>
  q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
    id,
    `${id}@x.test`,
    type,
  ]);
const seat = (space: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
    [randomUUID(), space, OTHER]
  );
const inTheProject = (role: string) =>
  q(
    `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
    [randomUUID(), randomUUID(), OTHER, role]
  );
const onThePod = () =>
  q(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
    [randomUUID(), OTHER]
  );

const JOINED_NOTHING = "signed in, joined nothing";

/** What makes OTHER somebody on this pod, each on its own. */
const WAYS: Array<[string, () => Promise<unknown>]> = [
  ["a seat in another space", () => seat(ELSEWHERE)],
  ["a member of the pod", onThePod],
  ["in a project", () => inTheProject("viewer")],
  ["a guest of a project", () => inTheProject("guest")],
  [JOINED_NOTHING, async () => undefined],
];

const goesInto = async (workspaceId: string | null) =>
  (
    await channelsEverybodyReads(db, [CHAT], {
      workspaceId,
      knownReader: OWNER,
    })
  ).has(CHAT);

/** The space rule's own answer. */
const otherReads = async (space: string) =>
  (
    await db
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(
        and(
          eq(schema.workspaces.id, space),
          userVisibleWhere(schema.workspaces.id, OTHER)
        )
      )
  ).length > 0;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await user(OWNER);
  for (const [id, visibility] of [
    [OPEN, "pod_visible"],
    [JOINABLE, "pod_joinable"],
    [CLOSED, "members"],
    [ELSEWHERE, "members"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'x', $2, $3::jsonb)`,
      [id, OWNER, JSON.stringify({ workspaceVisibility: visibility })]
    );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, external_source, external_id, metadata)
     values ($1, $2, $3, 'external', 'active', 'linkedin', 'chat', '{}'::jsonb)`,
    [CHAT, OWNER, OPEN]
  );
}, 120_000);

afterEach(async () => {
  await h.client!.exec(
    "delete from workspace_members; delete from project_members; delete from pod_members;"
  );
  await q(`delete from users where id = $1`, [OTHER]);
});

describe("everybody in a space", () => {
  it("is the owner alone when nobody else is on the pod", async () => {
    for (const space of [OPEN, JOINABLE, CLOSED, null])
      expect(await goesInto(space)).toBe(true);
  });

  it.each(WAYS)(
    "open to the pod, with %s: as the space rule says",
    async (_, join) => {
      await user(OTHER);
      await join();
      for (const space of [OPEN, JOINABLE])
        expect(await goesInto(space)).toBe(!(await otherReads(space)));
      // They have no seat in it: its own members are still OWNER alone.
      expect(await goesInto(CLOSED)).toBe(true);
    }
  );

  it("open to the pod: a member of the pod counts, a guest does not", async () => {
    await user(OTHER);
    await inTheProject("guest");
    expect(await goesInto(OPEN)).toBe(true);
    await onThePod();
    expect(await goesInto(OPEN)).toBe(false);
  });

  it("closed: somebody with a seat in it counts", async () => {
    await user(OTHER);
    await seat(CLOSED);
    expect(await goesInto(CLOSED)).toBe(false);
  });

  it.each(WAYS.filter(([way]) => way !== JOINED_NOTHING))(
    "in no space, %s counts",
    async (_, join) => {
      await user(OTHER);
      await join();
      expect(await goesInto(null)).toBe(false);
    }
  );

  it("in no space, a person who joined nothing does not count, also when the pod holds an agent", async () => {
    // A person with no seat is no reader of the pod (founder, 26 Dec 2026). The
    // pod's people are listed by asking each person's row: one agent on the pod
    // must not make everybody a reader.
    const agent = randomUUID();
    await user(OTHER);
    await user(agent, "agent");
    try {
      expect(await goesInto(null)).toBe(true);
    } finally {
      await q(`delete from users where id = $1`, [agent]);
    }
  });

  it("an agent is not one more person", async () => {
    await user(OTHER, "agent");
    for (const space of [OPEN, CLOSED, null])
      expect(await goesInto(space)).toBe(true);
  });
});
