/**
 * A role GIVEN and the same role EDITED at the same moment: one comes before
 * the other, never between its check and its write. Two real connections, so
 * it runs on the migrated PostgreSQL behind DATABASE_URL, as
 * `identity-lock.postgres.test.ts` does (PGlite is one connection, and cannot
 * show it). It makes its own people, space and roles, and takes them away.
 * Skipped where no database answers, except in CI, where it must run.
 *
 * The case has no valid outcome in which both succeed: the giver holds a
 * narrow role (they may not give the wide one), and the editor does not manage
 * the space it is given in (they may not widen it once it is held there).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import { db, drizzleSql, type SQL } from "@synap/database";
import { grantRolesRouter } from "../routers/grant-roles.js";

const OWNER = randomUUID();
const EDITOR = randomUUID(); // a pod admin with no seat in SPACE
const GIVER = randomUUID(); // an admin of SPACE on a narrow role
const SPACE = randomUUID();
const NARROW = ["entity.job.read", "document.read", "document.delete"];
/** A few: the two tests above it hold the overlap for certain; this one races. */
const ROUNDS = 5;

const q = async <T = Record<string, unknown>>(query: SQL) =>
  (await db.execute(query)) as unknown as T[];
const answers = await db
  .execute(drizzleSql`select 1`)
  .then(() => true)
  .catch(() => false);
const as = (userId: string) =>
  grantRolesRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

describe.skipIf(!answers && !process.env.CI)(
  "a role given and edited at once",
  () => {
    const made: string[] = [];
    const people = [OWNER, EDITOR, GIVER];
    let ownPodAdmin: string | null = null;
    const addPerson = (id: string) =>
      q(
        drizzleSql`insert into users (id, email, name, user_type) values (${id}, ${`${id}@x.test`}, 'P', 'human')`
      );
    const addSpace = (id: string, slug: string | null) =>
      q(
        drizzleSql`insert into workspaces (id, name, system_slug, owner_id, settings) values (${id}, ${id}, ${slug}, ${OWNER}, '{}'::jsonb)`
      );
    const addSeat = (space: string, who: string, role: string, held?: string) =>
      q(
        drizzleSql`insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by) values (gen_random_uuid(), ${space}, ${who}, ${role}, ${held ?? null}, ${OWNER})`
      );

    beforeAll(async () => {
      for (const id of people) await addPerson(id);
      // A pod has one admin space: the one that is there, or one of our own.
      const [there] = await q<{ id: string }>(
        drizzleSql`select id from workspaces where system_slug = 'pod-admin'`
      );
      if (!there) await addSpace((ownPodAdmin = randomUUID()), "pod-admin");
      const podAdmin = there?.id ?? ownPodAdmin!;
      await addSpace(SPACE, null);
      await addSeat(podAdmin, OWNER, "owner");
      await addSeat(podAdmin, EDITOR, "admin");
      await addSeat(SPACE, OWNER, "owner");
      const lead = await as(OWNER).create({
        name: `Lead ${SPACE}`,
        grant: { permissions: NARROW },
        forPeople: true,
      });
      made.push(lead.id);
      await addSeat(SPACE, GIVER, lead.base!, lead.id);
    });
    afterAll(async () => {
      if (!answers) return;
      const ids = (list: string[]) =>
        drizzleSql.join(
          list.map((id) => drizzleSql`${id}`),
          drizzleSql`, `
        );
      await q(
        drizzleSql`delete from workspace_members where user_id in (${ids(people)})`
      );
      if (made.length > 0)
        await q(drizzleSql`delete from grant_roles where id in (${ids(made)})`);
      await q(
        drizzleSql`delete from workspaces where id in (${ids([SPACE, ...(ownPodAdmin ? [ownPodAdmin] : [])])})`
      );
      await q(drizzleSql`delete from users where id in (${ids(people)})`);
    });

    /** A role as narrow as the giver's, and somebody of SPACE to give it to. */
    const crew = async () => {
      const role = await as(OWNER).create({
        name: `Crew ${randomUUID()}`,
        grant: { permissions: NARROW },
        forPeople: true,
      });
      made.push(role.id);
      const target = randomUUID();
      people.push(target);
      await addPerson(target);
      await addSeat(SPACE, target, "viewer");
      return { id: role.id, base: role.base!, target };
    };

    /**
     * `first` holds its transaction open on the role; `second` starts, and is
     * released only once the database says it waits for the first, or once it
     * ended without waiting. The overlap is certain, never a matter of timing.
     */
    async function heldThen<T>(first: SQL[], second: () => Promise<T>) {
      let release!: () => void;
      const released = new Promise<void>((done) => (release = done));
      let holds!: (pid: number) => void;
      const holding = new Promise<number>((done) => (holds = done));
      const holder = db.transaction(async (tx) => {
        for (const step of first) await tx.execute(step);
        const [me] = (await tx.execute(
          drizzleSql`select pg_backend_pid() as pid`
        )) as unknown as Array<{ pid: number }>;
        holds(me!.pid);
        await released;
      });
      // A first step that fails ends the wait for it too.
      const pid = await Promise.race([holding, holder.then(() => -1)]);
      let ended = false;
      const result = second().then(
        () => "went through" as const,
        (err: unknown) => err
      );
      void result.then(() => (ended = true));
      let waited = false;
      try {
        for (const until = Date.now() + 20_000; Date.now() < until;) {
          const [blocked] = await q(
            drizzleSql`select pid from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`
          );
          waited = !!blocked;
          if (waited || ended) break;
          await new Promise((done) => setTimeout(done, 25));
        }
      } finally {
        release();
        await holder;
      }
      return { waited, result: await result };
    }

    it("a role being edited is given only once the edit is done, as it then is", async () => {
      const { id, target } = await crew();
      const { waited, result } = await heldThen(
        // An edit that has written, and not committed yet.
        [
          drizzleSql`update grant_roles set permissions = array_append(permissions, 'entity.deal.read') where id = ${id}`,
        ],
        () =>
          as(GIVER).give({
            roleId: id,
            userId: target,
            at: { kind: "space", workspaceId: SPACE },
          })
      );
      expect(waited).toBe(true);
      expect(result).toMatchObject({ code: "FORBIDDEN" });
    });

    it("a role being given is edited only once it is given, where it then is held", async () => {
      const { id, base, target } = await crew();
      const { waited, result } = await heldThen(
        // A give that has written, and not committed yet.
        [
          drizzleSql`select id from grant_roles where id = ${id} for share`,
          drizzleSql`update workspace_members set team_role_id = ${id}, role = ${base} where user_id = ${target} and workspace_id = ${SPACE}`,
        ],
        () =>
          as(EDITOR).update({
            id,
            name: `Crew ${id}`,
            grant: { permissions: [...NARROW, "entity.deal.read"] },
          })
      );
      // Any edit waits, at its write at the latest: the refusal is the proof
      // that it looked again after the wait.
      expect(waited).toBe(true);
      expect(result).toMatchObject({ code: "FORBIDDEN" });
    });

    it("exactly one of the two goes through, every time", async () => {
      const outcomes: string[] = [];
      for (let i = 0; i < ROUNDS; i++) {
        const { id } = await as(OWNER).create({
          name: `Crew ${i} ${SPACE}`,
          grant: { permissions: NARROW },
          forPeople: true,
        });
        made.push(id);
        const target = randomUUID();
        people.push(target);
        await addPerson(target);
        await addSeat(SPACE, target, "viewer");
        const [given, edited] = await Promise.allSettled([
          as(GIVER).give({
            roleId: id,
            userId: target,
            at: { kind: "space", workspaceId: SPACE },
          }),
          as(EDITOR).update({
            id,
            name: `Crew ${i} ${SPACE}`,
            grant: { permissions: [...NARROW, "entity.deal.read"] },
          }),
        ]);
        outcomes.push(`${given.status}/${edited.status}`);
        // A refusal is the check's own, never a broken write.
        for (const r of [given, edited])
          if (r.status === "rejected")
            expect(r.reason).toMatchObject({ code: "FORBIDDEN" });
      }
      expect(outcomes.filter((o) => o === "fulfilled/fulfilled")).toEqual([]);
      expect(outcomes.filter((o) => o === "rejected/rejected")).toEqual([]);
      expect(outcomes).toHaveLength(ROUNDS);
    });
  }
);
