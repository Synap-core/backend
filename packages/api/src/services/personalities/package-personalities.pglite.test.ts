/**
 * The personalities a MARKETPLACE TEMPLATE brings (founder, 26 Dec 2026,
 * option A: "The install approval covers it. One card showing each
 * personality's full words. Marketplace templates only, pod-wide. An API key
 * install never writes one."), through the real writer
 * (`installPackagePersonalities`) on the real table (migrations 0471 + 0506:
 * its origin check, its partial unique indexes, the seeded lenses):
 *
 *   - a new slug is added POD-WIDE, origin `package`, with its words, its
 *     skills and where it came from;
 *   - a slug the pod already holds is NEVER revived, overwritten or beaten:
 *     a person's own, a live pod-wide one, an archived one: skipped and said;
 *   - the same package again leaves its own row as it is;
 *   - an approval writes only the words its card showed;
 *   - only a pod admin's install writes; a malformed entry is counted.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    getRequestGrant: () => null,
  };
});
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "admin",
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { installPackagePersonalities } from "./personalities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(
    resolve(HERE, `../../../../database/migrations/${name}`),
    "utf8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

interface Row {
  scope: string;
  owner_user_id: string | null;
  origin: string;
  name: string;
  instructions: string;
  skills: string[];
  archived_at: string | null;
  metadata: Record<string, unknown>;
}
const rowsOf = (slug: string) =>
  q<Row>(
    `SELECT scope, owner_user_id, origin, name, instructions, skills, archived_at, metadata
       FROM personalities WHERE slug = $1 ORDER BY scope`,
    [slug]
  );

const REVIEWER = {
  slug: "pack-reviewer",
  name: "Reviewer",
  instructions: "Read every change twice. Say what breaks, then why.",
  skills: ["review-checklist", "rules/no-silent-fallback"],
};

const install = (
  personalities: unknown,
  over: Partial<Parameters<typeof installPackagePersonalities>[0]> = {}
) =>
  installPackagePersonalities({
    personalities,
    packageSlug: "dev-pack",
    packageVersion: "1.0.0",
    actorUserId: "admin",
    ...over,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The real table: its origin check and its partial unique indexes.
  await h.client!.exec(`DROP TABLE personalities`);
  await h.client!.exec(`DROP TABLE agent_personalities`);
  await h.client!.exec(migration("0471_personalities.sql"));
  await h.client!.exec(migration("0506_personalities_one_object.sql"));
  // A person's own, and an archived pod-wide one.
  await q(
    `INSERT INTO personalities (slug, name, instructions, scope, owner_user_id, origin)
       VALUES ('alice-coach', 'Alice''s coach', 'Mine.', 'person', 'alice', 'person')`
  );
  await q(
    `INSERT INTO personalities (slug, name, instructions, scope, origin, archived_at)
       VALUES ('old-scout', 'Old scout', 'Retired words.', 'pod', 'person', now())`
  );
}, 60_000);

describe("a template's personalities, installed", () => {
  it("adds a new one pod-wide, origin package, with its words and where it came from", async () => {
    const out = await install([REVIEWER]);
    expect(out).toEqual({
      added: [{ slug: "pack-reviewer", name: "Reviewer" }],
      skipped: [],
    });
    const [row, ...more] = await rowsOf("pack-reviewer");
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      scope: "pod",
      owner_user_id: null,
      origin: "package",
      name: "Reviewer",
      instructions: REVIEWER.instructions,
      skills: REVIEWER.skills,
      archived_at: null,
      metadata: { package: { slug: "dev-pack", version: "1.0.0" } },
    });
  });

  it("the same package again leaves its own row as it is", async () => {
    const out = await install([
      { ...REVIEWER, instructions: "Changed in a later version." },
    ]);
    expect(out).toEqual({
      added: [],
      skipped: [
        { slug: "pack-reviewer", name: "Reviewer", reason: "already-here" },
      ],
    });
    expect((await rowsOf("pack-reviewer"))[0]!.instructions).toBe(
      REVIEWER.instructions
    );
  });
});

describe("a slug the pod already holds is never revived, overwritten or beaten", () => {
  it("a person's own: skipped, and no pod-wide row is added beside it", async () => {
    const out = await install([
      { slug: "alice-coach", name: "Coach", instructions: "Theirs." },
    ]);
    expect(out.added).toEqual([]);
    expect(out.skipped).toEqual([
      { slug: "alice-coach", name: "Coach", reason: "taken" },
    ]);
    const rows = await rowsOf("alice-coach");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scope: "person",
      owner_user_id: "alice",
      instructions: "Mine.",
    });
  });

  it("an archived one: skipped, and it stays archived with its words", async () => {
    const out = await install([
      { slug: "old-scout", name: "Scout", instructions: "New words." },
    ]);
    expect(out.skipped).toEqual([
      { slug: "old-scout", name: "Scout", reason: "taken" },
    ]);
    const [row] = await rowsOf("old-scout");
    expect(row!.archived_at).not.toBeNull();
    expect(row!.instructions).toBe("Retired words.");
    expect(row!.origin).toBe("person");
  });

  it("a live pod-wide one (a seeded lens): skipped, untouched", async () => {
    const [before] = await rowsOf("critic");
    expect(before, "the seeded lens is there").toBeDefined();
    const out = await install([
      { slug: "critic", name: "Critic", instructions: "Be nice." },
    ]);
    expect(out.skipped).toEqual([
      { slug: "critic", name: "Critic", reason: "taken" },
    ]);
    expect(await rowsOf("critic")).toEqual([before]);
  });
});

describe("who and what an install may write", () => {
  it("an approval writes only the words its card showed", async () => {
    const shownPlanner = {
      slug: "pack-planner",
      name: "Planner",
      instructions: "Plan in three steps.",
    };
    const out = await install(
      [
        shownPlanner,
        { slug: "pack-writer", name: "Writer", instructions: "Changed since." },
      ],
      {
        shown: [
          shownPlanner,
          { slug: "pack-writer", name: "Writer", instructions: "As shown." },
        ],
      }
    );
    expect(out.added).toEqual([{ slug: "pack-planner", name: "Planner" }]);
    expect(out.skipped).toEqual([
      { slug: "pack-writer", name: "Writer", reason: "not-shown" },
    ]);
    expect(await rowsOf("pack-writer")).toEqual([]);
  });

  it("a request whose card showed none writes none", async () => {
    const out = await install(
      [{ slug: "pack-unseen", name: "Unseen", instructions: "x" }],
      { shown: [] }
    );
    expect(out.added).toEqual([]);
    expect(await rowsOf("pack-unseen")).toEqual([]);
  });

  it("only a pod admin's install writes", async () => {
    const out = await install(
      [{ slug: "pack-member", name: "Member", instructions: "x" }],
      { actorUserId: "bob" }
    );
    expect(out).toEqual({
      added: [],
      skipped: [
        { slug: "pack-member", name: "Member", reason: "not-pod-admin" },
      ],
    });
    expect(await rowsOf("pack-member")).toEqual([]);
  });

  it("a malformed entry is counted and left out; the rest is added", async () => {
    const out = await install([
      { slug: "Not A Slug", name: "Bad" },
      { slug: "pack-ok", name: "Fine" },
    ]);
    expect(out).toEqual({
      added: [{ slug: "pack-ok", name: "Fine" }],
      skipped: [],
      malformed: 1,
    });
  });
});
