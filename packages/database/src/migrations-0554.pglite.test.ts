/**
 * REAL-POSTGRES (PGlite) test for migration 0554: skill and rule versions (C1).
 *
 * Pinned:
 *   - 0554 runs TWICE on a pre-0554 `skills` table (no `revision`); the
 *     backfill makes one version per existing skill at revision 1, equal to the
 *     skill's own revision and content hash, and a rerun adds none;
 *   - each content column (name, description, body, code, category, scope,
 *     status, approved, metadata) raises `revision` by one and adds EXACTLY one
 *     row, written through the real Drizzle writer; two edits give N, N+1;
 *   - a write that changes no content column (`updated_at`, `proven_at`,
 *     `topics`, the same body again) adds no row and keeps the revision;
 *   - a caller cannot set `revision` itself;
 *   - the door context (`setSkillVersionContext`) lands on the row, and does
 *     not leak past its transaction;
 *   - `skill_versions` is append-only (UPDATE and DELETE raise 23514) and
 *     deleting the skill cascades;
 *   - TRIPWIRE: every `.update(skills)` / `.insert(skills)` site in the API is
 *     in the declared set below, so a new writer is looked at (the trigger
 *     covers it either way; the point is that nobody adds one unseen).
 * Plus DB-free parity: the baseline and REQUIRED_COLUMNS carry what 0554 adds.
 *
 * NOT covered: the whole migration chain (PGlite lacks the baseline's
 * extensions; CI's `migrate` step runs it on real Postgres).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import { skills, skillVersions } from "./schema/skills.js";
import { ddlFor } from "./services/lifecycle/__tests__/lifecycle-pglite.js";
import { setSkillVersionContext } from "./utils/skill-version-context.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(
  resolve(HERE, "../migrations/0554_skill_versions.sql"),
  "utf8"
);
const BASELINE = readFileSync(
  resolve(HERE, "../migrations/0000_baseline_schema.sql"),
  "utf8"
);

async function sqlState(p: PromiseLike<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.code ?? err.cause?.code ?? `no-code: ${String(e)}`;
  }
}

let pg: PGlite;
let db: ReturnType<typeof drizzle>;
const q = async <T>(text: string, params: unknown[] = []) =>
  (await pg.query<T>(text, params)).rows;
const versionsOf = (id: string) =>
  q<{ revision: number; content_hash: string }>(
    `select revision, content_hash from skill_versions where skill_id = $1 order by revision`,
    [id]
  );

async function newSkill(over: Partial<typeof skills.$inferInsert> = {}) {
  const [row] = await db
    .insert(skills)
    .values({
      userId: "person-1",
      name: "A rule",
      kind: "instruction",
      code: "",
      body: "v1",
      slug: `rules/${randomUUID()}`,
      ...over,
    })
    .returning();
  return row!;
}

let legacyIds: string[] = [];

beforeAll(async () => {
  pg = new PGlite();
  db = drizzle(pg);
  // PRE-0554 shape: the Drizzle DDL minus `revision`.
  await pg.exec(ddlFor(skills));
  await pg.exec(`alter table "skills" drop column "revision";`);
  legacyIds = [randomUUID(), randomUUID()];
  for (const [i, id] of legacyIds.entries()) {
    await pg.query(
      `insert into skills (id, user_id, name, code, kind, body, metadata) values ($1, 'person-1', $2, '', 'instruction', $3, '{"strength":"must"}')`,
      [id, `legacy ${i}`, `legacy body ${i}`]
    );
  }
  await pg.exec(MIGRATION);
  await pg.exec(MIGRATION); // idempotent
});

describe("0554 parity (DB-free)", () => {
  it("the baseline carries the column and the table", () => {
    expect(BASELINE).toContain(
      'ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "revision"'
    );
    expect(BASELINE).toContain('EXISTS "skill_versions"');
  });
  it("REQUIRED_COLUMNS names what 0554 adds", () => {
    const by = REQUIRED_COLUMNS.filter(
      (c) => c.addedBy === "0554_skill_versions.sql"
    ).map((c) => `${c.table}.${c.column}`);
    expect(by.sort()).toEqual([
      "skill_versions.content_hash",
      "skills.revision",
    ]);
  });
});

describe("0554 backfill", () => {
  it("one version per existing skill, equal to the skill's revision and hash", async () => {
    for (const id of legacyIds) {
      const v = await versionsOf(id);
      expect(v.map((r) => r.revision)).toEqual([1]);
      const [s] = await q<{ revision: number; h: string }>(
        `select revision, skill_content_hash(skills) as h from skills where id = $1`,
        [id]
      );
      expect(s!.revision).toBe(1);
      expect(v[0]!.content_hash).toBe(s!.h);
    }
  });
});

describe("the trigger writes the versions", () => {
  it("an insert leaves revision 1 with one row", async () => {
    const s = await newSkill();
    expect(s.revision).toBe(1);
    expect((await versionsOf(s.id)).map((r) => r.revision)).toEqual([1]);
  });

  const EDITS: Array<[string, Partial<typeof skills.$inferInsert>]> = [
    ["name", { name: "renamed" }],
    ["description", { description: "new description" }],
    ["body", { body: "v2" }],
    ["code", { code: "return 1" }],
    ["category", { category: "rules" }],
    ["scope", { scope: "user" }],
    ["status", { status: "inactive" }],
    ["approved", { approved: true }],
    ["metadata", { metadata: { strength: "never" } }],
  ];
  it.each(EDITS)(
    "a change of %s raises the revision by one, one row",
    async (_c, patch) => {
      const s = await newSkill();
      const [after] = await db
        .update(skills)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(skills.id, s.id))
        .returning();
      expect(after!.revision).toBe(2);
      const v = await versionsOf(s.id);
      expect(v.map((r) => r.revision)).toEqual([1, 2]);
      expect(v[1]!.content_hash).not.toBe(v[0]!.content_hash);
    }
  );

  it("two edits give N and N+1 with no gap, each row holds its own snapshot", async () => {
    const s = await newSkill({ body: "one" });
    await db.update(skills).set({ body: "two" }).where(eq(skills.id, s.id));
    await db.update(skills).set({ body: "three" }).where(eq(skills.id, s.id));
    const rows = await db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, s.id))
      .orderBy(skillVersions.revision);
    expect(rows.map((r) => [r.revision, r.body])).toEqual([
      [1, "one"],
      [2, "two"],
      [3, "three"],
    ]);
  });

  it("a write that changes no content column makes no row", async () => {
    const s = await newSkill();
    await db
      .update(skills)
      .set({ updatedAt: new Date(), provenAt: new Date(), topics: ["x"] })
      .where(eq(skills.id, s.id));
    await db.update(skills).set({ body: "v1" }).where(eq(skills.id, s.id));
    const [row] = await db.select().from(skills).where(eq(skills.id, s.id));
    expect(row!.revision).toBe(1);
    expect((await versionsOf(s.id)).length).toBe(1);
  });

  it("a caller cannot set the revision itself", async () => {
    const s = await newSkill();
    await pg.query(`update skills set revision = 99 where id = $1`, [s.id]);
    const [row] = await db.select().from(skills).where(eq(skills.id, s.id));
    expect(row!.revision).toBe(1);
    expect((await versionsOf(s.id)).length).toBe(1);
  });
});

describe("the door context", () => {
  it("lands on the row, and does not leak past its transaction", async () => {
    const s = await newSkill();
    const sessionId = randomUUID();
    const proposalId = randomUUID();
    await db.transaction(async (tx) => {
      await setSkillVersionContext(tx, {
        authorId: "person-9",
        actorAgentId: "agent-3",
        sessionId,
        proposalId,
        reason: "tighten wording",
      });
      await tx.update(skills).set({ body: "ctx" }).where(eq(skills.id, s.id));
    });
    await db.update(skills).set({ body: "after" }).where(eq(skills.id, s.id));
    const rows = await db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, s.id))
      .orderBy(skillVersions.revision);
    expect(rows[1]).toMatchObject({
      authorId: "person-9",
      actorAgentId: "agent-3",
      sessionId,
      proposalId,
      reason: "tighten wording",
    });
    expect(rows[2]).toMatchObject({
      authorId: "person-1",
      sessionId: null,
      reason: null,
    });
  });
});

describe("skill_versions is append-only", () => {
  it("refuses UPDATE and DELETE while the skill exists; the skill's delete cascades", async () => {
    const s = await newSkill();
    expect(
      await sqlState(
        db.execute(
          sql`update skill_versions set name = 'x' where skill_id = ${s.id}`
        )
      )
    ).toBe("23514");
    expect(
      await sqlState(
        db.execute(sql`delete from skill_versions where skill_id = ${s.id}`)
      )
    ).toBe("23514");
    expect((await versionsOf(s.id)).length).toBe(1);
    await db.delete(skills).where(eq(skills.id, s.id));
    expect((await versionsOf(s.id)).length).toBe(0);
  });
});

describe("TRIPWIRE: the writers of `skills`", () => {
  // Every file that writes `skills` through Drizzle. The trigger versions each
  // of them; a NEW writer fails here so it is read once (does it set a content
  // column? does it know a session or reason to hand over via
  // `setSkillVersionContext`?) and then added.
  const DECLARED = [
    "routers/external/skills.ts",
    "routers/hub-protocol/rest/agent-skills.ts",
    "routers/playbooks.ts",
    "routers/proposals/executors/skill.ts",
    "routers/skills.ts",
    "services/capabilities/ensure-synap-core.ts",
    "services/capabilities/ensure-system-skills.ts",
    "services/capabilities/execute-capability.ts",
    // Which package it came with, and "leave it off", in `metadata`: each is
    // a version of the skill (0554 counts the whole of `metadata`).
    "services/capabilities/guides-left-off.ts",
    // Its home and scope only, on a person's own tick: no content column.
    "services/capabilities/open-skill-everywhere.ts",
    "services/capabilities/set-skill-approved.ts",
    // Scope and agents only, on a person's own tick: no content column.
    "services/package-updates/skill-reach.ts",
    "services/reversibility/safe-revert.ts",
    "services/rules/create.ts",
    "services/rules/update.ts",
    // A run's two counters, in `metadata`, merged in SQL over the row as it is
    // now (no content column): each is a version, as the counter writes it
    // replaced in `routers/skills.ts` and `routers/external/skills.ts` were.
    "services/skills/count-a-run.ts",
    "services/skills/update-skill-governed.ts",
    // A worker's rule follows its goal to another project (its key and scope,
    // in `metadata`): the move says why.
    "services/tracks/goal-move-apply.ts",
  ];
  const API_SRC = resolve(HERE, "../../api/src");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return f === "node_modules" ? [] : walk(p);
      return /\.ts$/.test(f) && !/\.test\.ts$|__tests__/.test(p) ? [p] : [];
    });
  const WRITE = /\.(update|insert)\(\s*skills\s*\)/;

  it("non-vacuity: the scan sees the known writers", () => {
    const found = walk(API_SRC)
      .filter((p) => WRITE.test(readFileSync(p, "utf8")))
      .map((p) => p.slice(API_SRC.length + 1));
    expect(found.length).toBeGreaterThanOrEqual(5);
  });

  it("every file writing `skills` is declared (or its writes were declared away)", () => {
    const found = walk(API_SRC)
      .filter((p) => WRITE.test(readFileSync(p, "utf8")))
      .map((p) => p.slice(API_SRC.length + 1));
    const undeclared = found.filter((f) => !DECLARED.includes(f));
    expect(undeclared).toEqual([]);
  });
});
