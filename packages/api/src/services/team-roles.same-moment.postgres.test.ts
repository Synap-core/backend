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
const ROUNDS = 25;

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
