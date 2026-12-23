/**
 * The ORDER in which the doors that may move a project take their locks, on a
 * REAL Postgres with real connections (PGlite has one, so it cannot show a
 * wait): the project tree first, then the rows. An update that took the row
 * and then the tree, beside a delete that takes the tree and then the row,
 * is a deadlock.
 *
 *   - each door, blocked on the tree by another connection, has written
 *     nothing yet;
 *   - a plain rename does not wait for the tree;
 *   - an update and a delete of one project at the same moment both end.
 *
 * An approval replays through these same create and update doors. Needs a live
 * Postgres: probed once, reported SKIPPED (never passed) when there is none.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db, eq, projects, sql, users } from "@synap/database";
import { registerProjectsRoutes } from "../../routers/hub-protocol/rest/projects.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { createProjectGoverned } from "./create-project.js";
import { deleteProjectGoverned } from "./delete-project.js";
import { PROJECT_TREE_LOCK_KEY } from "./project-parent.js";
import { updateProjectGoverned } from "./update-project.js";

const dbAvailable = await sql`select 1`.then(
  () => true,
  () => false
);

const U = randomUUID();
const RUN = U.slice(0, 8);

async function project(name: string): Promise<string> {
  const id = randomUUID();
  await db
    .insert(projects)
    .values({ id, userId: U, name: `${name} ${RUN}`, slug: id } as never);
  return id;
}

async function purge(id: string, name: string): Promise<number> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", U);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerProjectsRoutes(app);
  const res = await app.request(`/projects/${id}/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: `${name} ${RUN}` }),
  });
  return res.status;
}

/** Hold the tree on another connection while `look` runs. */
async function whileTreeIsHeld<T>(
  look: (holderPid: number) => Promise<T>
): Promise<T> {
  const holder = await sql.reserve();
  try {
    await holder`begin`;
    await holder`select pg_advisory_xact_lock(hashtext(${PROJECT_TREE_LOCK_KEY}))`;
    const [row] = await holder<
      { pid: number }[]
    >`select pg_backend_pid() as pid`;
    return await look(row!.pid);
  } finally {
    await holder`rollback`;
    holder.release();
  }
}

/** The tables a door has already written when it starts to wait for the tree. */
async function writtenWhileWaiting(holderPid: number): Promise<string[]> {
  for (let i = 0; i < 200; i++) {
    const waiting = await sql<{ pid: number }[]>`
      select pid from pg_stat_activity
       where ${holderPid}::int = any(pg_blocking_pids(pid))`;
    if (waiting.length > 0) {
      const rows = await sql<{ t: string }[]>`
        select distinct relation::regclass::text as t from pg_locks
         where pid = ${waiting[0]!.pid} and granted
           and mode = 'RowExclusiveLock'`;
      return rows.map((r) => r.t);
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error("the door never waited for the tree");
}

// Never gated: the probe ran, so the skips below are honest.
describe("project tree lock order: live-PG gate", () => {
  it("probed the database", () => {
    expect(typeof dbAvailable).toBe("boolean");
  });
});

describe.skipIf(!dbAvailable)("project tree lock order (live pool)", () => {
  beforeAll(async () => {
    await db.insert(users).values({
      id: U,
      email: `${U}@synap.test`,
      name: "Tree lock test",
      userType: "human",
      emailVerified: false,
      kratosIdentityId: null,
      timezone: "UTC",
      locale: "en",
    } as never);
  });
  afterAll(async () => {
    await sql`delete from links where from_type = 'project' and to_type = 'project' and created_by = ${U}`;
    await db.delete(projects).where(eq(projects.userId, U));
    await db.delete(users).where(eq(users.id, U));
  });

  it("create, update, delete and purge wait for the tree before they write a row", async () => {
    const [parent, moved, gone, purged] = [
      await project("Parent"),
      await project("Moved"),
      await project("Gone"),
      await project("Purged"),
    ];
    const doors: Array<[string, () => Promise<unknown>]> = [
      [
        "create",
        () =>
          createProjectGoverned({
            userId: U,
            door: "trpc",
            name: `Born ${RUN}`,
            parentProjectId: parent,
          }),
      ],
      [
        "update",
        () =>
          updateProjectGoverned({
            id: moved,
            userId: U,
            phase: "build",
            parentProjectId: parent,
          }),
      ],
      ["delete", () => deleteProjectGoverned({ id: gone, userId: U })],
      ["purge", () => purge(purged, "Purged")],
    ];
    const written: Record<string, string[]> = {};
    const ended: Record<string, unknown> = {};
    for (const [name, door] of doors) {
      let running: Promise<unknown> | undefined;
      written[name] = await whileTreeIsHeld((pid) => {
        running = door();
        running.catch(() => undefined);
        return writtenWhileWaiting(pid);
      });
      // The tree is free again: the door ends.
      ended[name] = await running;
    }
    expect(written).toEqual({ create: [], update: [], delete: [], purge: [] });
    expect(ended).toMatchObject({
      create: { status: "created" },
      update: { status: "updated" },
      delete: { status: "deleted" },
      purge: 200,
    });
  });

  it("a plain rename does not wait for the tree", async () => {
    const id = await project("Plain");
    const outcome = await whileTreeIsHeld(() =>
      Promise.race([
        updateProjectGoverned({ id, userId: U, phase: "ship" }).then(
          (r) => r.status
        ),
        new Promise((done) => setTimeout(() => done("waited"), 10_000)),
      ])
    );
    expect(outcome).toBe("updated");
  });

  it("an update and a delete of one project at the same moment both end", async () => {
    const parent = await project("Race parent");
    for (let round = 0; round < 10; round++) {
      const id = await project(`Race ${round}`);
      const [moved, deleted] = await Promise.allSettled([
        updateProjectGoverned({ id, userId: U, parentProjectId: parent }),
        deleteProjectGoverned({ id, userId: U }),
      ]);
      expect(deleted).toMatchObject({ value: { status: "deleted" } });
      // The update came first, or found the project gone; never a deadlock.
      if (moved.status === "rejected") {
        expect(["NOT_FOUND", "FORBIDDEN"]).toContain(moved.reason.code);
      }
      const left =
        await sql`select 1 from links where from_id = ${id} and link_type = 'serves'`;
      expect(left).toHaveLength(0);
    }
  });
});
