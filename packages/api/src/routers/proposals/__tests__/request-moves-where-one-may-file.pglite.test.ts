/**
 * A request moves only between spaces where whoever moves it may approve it
 * (where it is) and may file one (where it goes), and where its person may
 * file one too.
 *
 * Driven through the app's own door (`proposals.revise` with a space), on
 * PGlite: the review ladder, the write floor of a space and the revision are
 * real. A transaction runs on the one connection (see the mock).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (
      sql: string,
      params?: unknown[]
    ) => Promise<{ rows: Array<Record<string, unknown>> }>;
  },
  opening: undefined as Promise<unknown> | undefined,
}));

vi.mock("@synap/database", async (importOriginal) => {
  // First: reading the package may ask for this mock again.
  const actual = await importOriginal<Record<string, unknown>>();
  h.opening ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const schema = await import("@synap/database/schema");
    const client = new PGlite();
    h.client = client as unknown as typeof h.client;
    const db = drizzle(client, { schema });
    // PGlite is one connection: a revision reads who may decide through the
    // global handle while its transaction is open, which would wait for itself.
    return Object.assign(db, {
      transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
    });
  })();
  const db = await h.opening;
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../proposals.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const [MAKER, MANAGER, ADMIN, AGENT] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
/** Where the requests are filed, and one space per seat the maker has. */
const HOME = randomUUID();
const THERE = {
  none: randomUUID(),
  viewer: randomUUID(),
  editor: randomUUID(),
  admin: randomUUID(),
};
const POD_ADMIN = randomUUID();
/** A colleague of the maker's in HOME, who owns a space the maker writes in. */
const [COLLEAGUE, THEIRS] = [randomUUID(), randomUUID()];
/** A space where only its admins approve, the maker an editor there. */
const STRICT = randomUUID();

const seat = (space: string, person: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), space, person, role]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const person of [MAKER, MANAGER, ADMIN, COLLEAGUE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      person,
      `${person}@test.test`,
    ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, `${AGENT}@test.test`, MAKER]
  );
  for (const space of [HOME, ...Object.values(THERE)]) {
    await q(`insert into workspaces (id, owner_id, name) values ($1,$2,$3)`, [
      space,
      MANAGER,
      `Space ${space}`,
    ]);
    await seat(space, MANAGER, "owner");
  }
  await q(
    `insert into workspaces (id, owner_id, name, system_slug) values ($1,$2,'Pod admin','pod-admin')`,
    [POD_ADMIN, ADMIN]
  );
  await seat(POD_ADMIN, ADMIN, "owner");
  await seat(HOME, MAKER, "editor");
  for (const role of ["viewer", "editor", "admin"] as const)
    await seat(THERE[role], MAKER, role);
  // The pod admin writes in one of them.
  await seat(THERE.admin, ADMIN, "editor");
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$2,'Theirs')`,
    [THEIRS, COLLEAGUE]
  );
  await seat(THEIRS, COLLEAGUE, "owner");
  await seat(THEIRS, MAKER, "editor");
  await seat(HOME, COLLEAGUE, "editor");
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Strict',$3::jsonb)`,
    [
      STRICT,
      MANAGER,
      JSON.stringify({
        aiGovernance: { proposalApprovalPolicy: "admins_only" },
      }),
    ]
  );
  await seat(STRICT, MANAGER, "owner");
  await seat(STRICT, MAKER, "editor");
});

/** A new note the maker asked for, or their agent. */
async function filed(
  by: "person" | "agent" = "person",
  space: string = HOME
): Promise<string> {
  const [id, note] = [randomUUID(), randomUUID()];
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, agent_user_id)
     values ($1,$2,'entity',$3,'create',$4::jsonb,'pending',$5,$5,$6)`,
    [
      id,
      space,
      note,
      JSON.stringify({
        targetType: "entity",
        targetId: note,
        changeType: "create",
        sourceId: by === "agent" ? AGENT : MAKER,
        data: { id: note, title: "A plan", profileSlug: "note" },
      }),
      MAKER,
      by === "agent" ? AGENT : null,
    ]
  );
  return id;
}
const as = (userId: string, agentUserId?: string) =>
  proposalsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);
const move = (userId: string, proposalId: string, workspaceId: string) =>
  as(userId).revise({ proposalId, data: {}, workspaceId });
/** What a refused move answers. */
const refusal = (moved: Promise<unknown>) =>
  moved.then(
    () => "moved",
    (e: { code: string; message: string }) => [e.code, e.message]
  );
const spaceOf = async (id: string) =>
  (await q(`select workspace_id from proposals where id = $1`, [id])).rows[0]!
    .workspace_id;

describe("a request moves only where its person may file one", () => {
  it.each([
    ["person", "none"],
    ["person", "viewer"],
    ["agent", "none"],
    ["agent", "viewer"],
  ] as const)(
    "filed by the %s: not to a space where theirs is the seat: %s",
    async (by, role) => {
      const id = await filed(by);
      await expect(move(MAKER, id, THERE[role])).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await spaceOf(id)).toBe(HOME);
    }
  );

  it.each([
    ["person", "editor"],
    ["person", "admin"],
    ["agent", "editor"],
    ["agent", "admin"],
  ] as const)(
    "filed by the %s: to a space where theirs is the seat: %s",
    async (by, role) => {
      const id = await filed(by);
      await expect(move(MAKER, id, THERE[role])).resolves.toEqual({
        success: true,
      });
      expect(await spaceOf(id)).toBe(THERE[role]);
    }
  );

  it("whoever moves it, its person must be able to file there too", async () => {
    for (const role of ["none", "viewer"] as const) {
      const id = await filed();
      await expect(move(MANAGER, id, THERE[role])).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await spaceOf(id)).toBe(HOME);
    }
    const id = await filed();
    await expect(move(MANAGER, id, THERE.editor)).resolves.toEqual({
      success: true,
    });
    expect(await spaceOf(id)).toBe(THERE.editor);
  });

  it("a pod admin moves it where they may file one, and nowhere else", async () => {
    const id = await filed();
    // Its person may file there; the pod admin has no seat.
    await expect(move(ADMIN, id, THERE.editor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await spaceOf(id)).toBe(HOME);
    await expect(move(ADMIN, id, THERE.admin)).resolves.toEqual({
      success: true,
    });
    expect(await spaceOf(id)).toBe(THERE.admin);
  });

  it("is refused in the words of a space that does not exist", async () => {
    const id = await filed();
    const nowhere = await refusal(move(MAKER, id, randomUUID()));
    expect(nowhere).toEqual(["FORBIDDEN", expect.any(String)]);
    expect(await refusal(move(MAKER, id, THERE.none))).toEqual(nowhere);
    expect(await refusal(move(MAKER, id, THERE.viewer))).toEqual(nowhere);
    expect(await refusal(move(MANAGER, id, THERE.none))).toEqual(nowhere);
    expect(await refusal(move(ADMIN, id, THERE.editor))).toEqual(nowhere);
  });
});

describe("a request leaves a space only by whoever may approve it there", () => {
  it("somebody who may not approve it there does not move it, its maker does", async () => {
    const id = await filed();
    await expect(move(COLLEAGUE, id, THEIRS)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await spaceOf(id)).toBe(HOME);
    // The two spaces are the maker's to file in: they move it there.
    await expect(move(MAKER, id, THEIRS)).resolves.toEqual({ success: true });
    expect(await spaceOf(id)).toBe(THEIRS);
  });

  it("where only the admins approve, its maker does not move it, an admin does", async () => {
    for (const by of ["person", "agent"] as const) {
      const id = await filed(by, STRICT);
      await expect(move(MAKER, id, THERE.admin)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await spaceOf(id)).toBe(STRICT);
      await expect(move(MANAGER, id, THERE.admin)).resolves.toEqual({
        success: true,
      });
      expect(await spaceOf(id)).toBe(THERE.admin);
    }
  });

  it("an agent, who never approves, revises it and does not move it", async () => {
    const id = await filed("agent");
    const agent = as(MAKER, AGENT);
    await expect(
      agent.revise({ proposalId: id, data: {}, workspaceId: THERE.editor })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await spaceOf(id)).toBe(HOME);
    await expect(agent.revise({ proposalId: id, data: {} })).resolves.toEqual({
      success: true,
    });
  });

  it("the space it is in, sent back, is no move", async () => {
    const id = await filed();
    // The pod admin has no seat in it, and revises it.
    await expect(move(ADMIN, id, HOME)).resolves.toEqual({ success: true });
    expect(await spaceOf(id)).toBe(HOME);
  });
});
