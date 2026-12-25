/**
 * One of Synap's own skills refreshes with the software while nobody edited
 * it. One a person edited is theirs: a new text of Synap's waits on Updates,
 * like a marketplace skill's. Driven through the real start
 * (`ensureSystemSkills`), list, plan and apply over PGlite; only the files
 * shipped with the software are stubbed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  shipped: {} as Record<string, string>,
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
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ allowed: true }),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../skills/skill-write-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertMayChangeSkill: async () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
}));
vi.mock("./pod-owner.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePodOwnerUserId: async () => OWNER,
}));
vi.mock(
  "../../routers/hub-protocol/rest/skills.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadSkillPackagesFromDisk: () => [
      {
        slug: "synap",
        files: Object.entries(h.shipped).map(([path, content]) => ({
          path,
          content,
        })),
      },
    ],
  })
);

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import type { Context } from "../../types/context.js";
import {
  applyPackageUpdate,
  undoPackageUpdate,
} from "../package-updates/apply.js";
import {
  getPackageUpdatePlan,
  listPackageUpdates,
} from "../package-updates/plan.js";
import { ensureSystemSkills } from "./ensure-system-skills.js";
import {
  detachStandaloneConfigSource,
  reconcileStandaloneConfigsToTemplates,
} from "./reconcile-standalone-configs-to-templates.js";

const OWNER = "0b0b0b0b-0000-4000-8000-000000000001";
const SLUG = "system/synap/tone";
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const v = (n: number) =>
  `# Tone\n\nfirst line\n\nmiddle\n\nSynap's line, version ${n}`;
const mine = (n: number) => v(n).replace("first line", "my first line");

const skill = async () =>
  (
    await q<{ id: string; name: string; body: string }>(
      `select id, name, body from skills where slug = $1`,
      [SLUG]
    )
  ).rows[0]!;
const edit = (body: string) =>
  q(`update skills set body = $1 where slug = $2`, [body, SLUG]);
/** A pod start on software that ships this text. */
const start = async (body: string) => {
  h.shipped = { "tone.md": body };
  await ensureSystemSkills();
  await reconcileStandaloneConfigsToTemplates({
    receipt: { source: "automatic" },
  });
};
const waiting = async () =>
  (await listPackageUpdates()).updates.find(
    (u) => u.slug === SLUG && u.needs !== "nothing"
  );
const body = async () =>
  (await getPackageUpdatePlan(SLUG)).rows[0]!.fields.find(
    (f) => f.key === "body"
  )!;
const person = () =>
  ({ db, authenticated: true, userId: OWNER }) as unknown as Context;
const answer = async (choice: "mine" | "catalog" | "combine") =>
  applyPackageUpdate(person(), {
    slug: SLUG,
    expectedVersion: (await getPackageUpdatePlan(SLUG)).latestVersion!,
    choices: { [`${(await skill()).id}:body`]: choice },
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);
beforeEach(async () => {
  await h.client!.exec(
    `delete from skill_versions; delete from skills; delete from events;`
  );
  await start(v(1));
});

describe("one of Synap's own skills", () => {
  it("nobody edited follows the software, with nothing to answer", async () => {
    for (const n of [2, 3]) {
      await start(v(n));
      expect((await skill()).body).toBe(v(n));
      expect(await waiting()).toBeUndefined();
    }
  });

  it("a person edited keeps their words, and asks nothing while Synap's text is the same", async () => {
    await edit(mine(1));
    await start(v(1));
    expect((await skill()).body).toBe(mine(1));
    expect(await waiting()).toBeUndefined();
  });

  it("edited, a new text waits; both can be combined", async () => {
    await edit(mine(1));
    await start(v(1));
    await start(v(2));
    expect((await skill()).body).toBe(mine(1));
    expect(await waiting()).toMatchObject({ kind: "skill", needs: "choice" });
    expect(await body()).toMatchObject({
      state: "both",
      base: v(1),
      desired: v(2),
      merged: mine(2),
    });
    await answer("combine");
    expect((await skill()).body).toBe(mine(2));
    expect(await waiting()).toBeUndefined();
    // Still theirs at the next one.
    await start(v(3));
    expect((await skill()).body).toBe(mine(2));
    expect(await waiting()).toBeDefined();
  });

  it("edited before this release and changed by it: it waits too, whether or not the old text is known", async () => {
    for (const known of [true, false]) {
      await h.client!.exec(`delete from skill_versions; delete from skills;`);
      await start(v(1));
      const { id } = await skill();
      if (known)
        await q(
          `insert into skill_versions (skill_id, revision, content_hash, name, description, body, metadata) select id, 1, 'x', name, description, body, metadata from skills where id = $1`,
          [id]
        );
      await edit(mine(1));
      await start(v(2));
      expect((await skill()).body).toBe(mine(1));
      expect(await body()).toMatchObject({
        state: "both",
        base: known ? v(1) : null,
      });
    }
  });

  it("a history that starts at the person's first edit: that edit is never taken for Synap's text", async () => {
    const first = v(1).replace("middle", "my middle");
    await edit(first);
    // As an edit saves it: the person's words, beside the hash they replaced.
    await q(
      `insert into skill_versions (skill_id, revision, content_hash, name, description, body, metadata) select id, 1, 'x', name, description, body, metadata from skills where slug = $1`,
      [SLUG]
    );
    await edit(mine(1).replace("middle", "my middle"));
    await start(v(2));
    const asked = await body();
    expect(asked).toMatchObject({ state: "both", base: null });
    expect(asked.merged).toBeUndefined();
    expect((await skill()).body).toContain("my middle");
  });

  it("a history that starts after a rename: the person's name is never taken for Synap's", async () => {
    await q(`update skills set name = 'My tone' where slug = $1`, [SLUG]);
    await q(
      `insert into skill_versions (skill_id, revision, content_hash, name, description, body, metadata) select id, 1, 'x', name, description, body, metadata from skills where slug = $1`,
      [SLUG]
    );
    for (const n of [2, 3]) {
      await start(v(n));
      expect(await skill()).toMatchObject({ name: "My tone", body: v(1) });
      expect(await waiting()).toBeDefined();
    }
  });

  it("a no is not asked again until Synap changes it again", async () => {
    await edit(mine(1));
    await start(v(1));
    await start(v(2));
    await answer("mine");
    await start(v(2));
    expect((await skill()).body).toBe(mine(1));
    expect(await waiting()).toBeUndefined();
    expect(await body()).toMatchObject({ state: "yours", saidNo: true });
    await start(v(3));
    expect(await waiting()).toBeDefined();
  });

  it("Synap's text taken, it is nobody's edit any more: it follows the software again", async () => {
    await edit(mine(1));
    await start(v(1));
    await start(v(2));
    const done = await answer("catalog");
    expect((await skill()).body).toBe(v(2));
    await start(v(3));
    expect((await skill()).body).toBe(v(3));
    expect(await waiting()).toBeUndefined();
    expect(done.status).toBe("applied");
  });

  it("an answer can be undone", async () => {
    await edit(mine(1));
    await start(v(1));
    await start(v(2));
    const done = await answer("catalog");
    if (done.status !== "applied") throw new Error("not applied");
    await undoPackageUpdate(person(), done.receipt!.id);
    expect((await skill()).body).toBe(mine(1));
    await start(v(3));
    expect((await skill()).body).toBe(mine(1));
  });

  it("with its updates stopped, it is left alone and never listed", async () => {
    await edit(mine(1));
    await start(v(1));
    await detachStandaloneConfigSource({
      kind: "skill",
      id: (await skill()).id,
      userId: OWNER,
    });
    await start(v(2));
    expect((await skill()).body).toBe(mine(1));
    expect((await listPackageUpdates()).updates.map((u) => u.slug)).toEqual([]);
  });

  it("a rename alone is an edit", async () => {
    await q(`update skills set name = 'My tone' where slug = $1`, [SLUG]);
    await start(v(2));
    expect(await skill()).toMatchObject({ name: "My tone", body: v(1) });
  });
});
