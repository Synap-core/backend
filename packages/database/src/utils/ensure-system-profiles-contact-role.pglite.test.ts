/**
 * `contact` is a role a person wears, on a new pod from its first start. A pod
 * that holds it as a kind (every pod first started before this) keeps it: no
 * start turns it. Real `ensureSystemProfiles()`, PGlite, one pod per case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import { ensureSystemProfiles } from "./ensure-system-profiles.js";

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
const q = async <T = Record<string, any>>(text: string, params?: unknown[]) =>
  (await pglite.pg.query<T>(text, params)).rows;
const contact = async () =>
  (await q(`select * from profiles where slug = 'contact'`))[0]!;
const start = async () => {
  const r = await ensureSystemProfiles();
  expect(r.error, r.error).toBeUndefined();
  return r;
};
/** Everything a start may write about types and records. */
const everything = async () => ({
  profiles: await q(`select * from profiles order by slug, id`),
  links: await q(
    `select * from profile_properties order by profile_id, property_def_id`
  ),
  entities: await q(`select * from entities order by id`),
  facets: await q(`select * from entity_facets order by id`),
});

beforeEach(async () => {
  pglite = await makeLifecyclePglite();
  h.db = pglite.db;
  await start();
}, 120_000);
afterEach(async () => pglite?.pg.close());

describe("contact on a new pod", () => {
  it("is a role on person from the first start, with its fields", async () => {
    const row = await contact();
    expect(row).toMatchObject({
      profile_kind: "role",
      applicable_kinds: ["person"],
      entity_scope: "workspace",
      scope: "system",
    });
    const fields = await q<{ slug: string }>(
      `select d.slug from profile_properties l
         join property_defs d on d.id = l.property_def_id
        where l.profile_id = $1`,
      [row.id]
    );
    expect(fields.map((f) => f.slug)).toEqual(
      expect.arrayContaining(["role", "companyId"])
    );
  });

  it("a second start changes nothing", async () => {
    const before = await everything();
    expect((await start()).status).toBe("exists");
    expect(await everything()).toEqual(before);
  });
});

describe("a pod that holds contact as a kind keeps it at every start", () => {
  const cases: Array<[string, () => Promise<unknown>]> = [
    ["unused and as it was seeded", async () => undefined],
    [
      "with a record",
      async () =>
        q(
          `insert into entities (id, user_id, profile_id, type, title, properties)
           values ($1, 'u1', $2, 'contact', 'Ana', '{"email":"ana@x.test"}')`,
          [randomUUID(), (await contact()).id]
        ),
    ],
    [
      "renamed",
      () =>
        q(`update profiles set display_name = 'Client' where slug = 'contact'`),
    ],
  ];
  for (const [name, change] of cases)
    it(name, async () => {
      // The row as every earlier version seeded it.
      await q(
        `update profiles set profile_kind = 'kind', applicable_kinds = null,
                entity_scope = 'pod' where slug = 'contact'`
      );
      await change();
      const before = await everything();
      await start();
      await start();
      expect(await everything()).toEqual(before);
      expect((await contact()).profile_kind).toBe("kind");
    });
});
