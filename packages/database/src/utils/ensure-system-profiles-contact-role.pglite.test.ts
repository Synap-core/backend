/**
 * `contact` is a role a person wears, on a new pod from its first start. On a
 * pod that holds it as a kind (every pod first started before this), it becomes
 * the role only when nobody used or edited it. Real `ensureSystemProfiles()`,
 * PGlite, one pod per case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ddlFor,
  makeLifecyclePglite,
} from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";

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
});

beforeEach(async () => {
  pglite = await makeLifecyclePglite();
  await pglite.pg.exec(ddlFor(schema.views));
  h.db = pglite.db;
  await start();
}, 120_000);
afterEach(async () => pglite?.pg.close());

/** The row as every earlier version seeded it. */
const asSeededBefore = async () => {
  await q(
    `update profiles set profile_kind = 'kind', applicable_kinds = null,
            entity_scope = 'pod' where slug = 'contact'`
  );
  return contact();
};
const record = async (over: { deleted?: boolean } = {}) => {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, profile_id, type, title, properties, deleted_at)
     values ($1, 'u1', $2, 'contact', 'Ana', '{"email":"ana@x.test"}', $3)`,
    [id, (await contact()).id, over.deleted ? new Date() : null]
  );
};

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
    const r = await start();
    expect(r.status).toBe("exists");
    expect(await everything()).toEqual(before);
  });
});

describe("contact on a pod that holds it as a kind", () => {
  it("untouched and unused: it becomes the role, the same row with the same fields", async () => {
    const old = await asSeededBefore();
    const { links } = await everything();
    const r = await start();
    expect(r.keptAsKind).toBeUndefined();
    const now = await contact();
    expect(now).toMatchObject({
      id: old.id,
      profile_kind: "role",
      applicable_kinds: ["person"],
      entity_scope: "workspace",
      display_name: old.display_name,
      ui_hints: old.ui_hints,
    });
    expect((await everything()).links).toEqual(links);
  });

  const uses: Array<[string, () => Promise<unknown>]> = [
    ["a record", () => record()],
    ["a deleted record", () => record({ deleted: true })],
    [
      "a view over it",
      async () =>
        q(
          `insert into views (id, user_id, name, type, category, scope_profile_ids)
           values ($1, 'u1', 'My contacts', 'table', 'structured', array[$2::uuid])`,
          [randomUUID(), (await contact()).id]
        ),
    ],
  ];
  const edits: Array<[string, () => Promise<unknown>]> = [
    [
      "renamed",
      () =>
        q(`update profiles set display_name = 'Client' where slug = 'contact'`),
    ],
    [
      "another icon",
      () =>
        q(
          `update profiles set ui_hints = ui_hints || '{"icon":"star"}' where slug = 'contact'`
        ),
    ],
    [
      "a field added",
      async () =>
        q(
          `insert into profile_properties (profile_id, property_def_id, required, display_order)
           select $1, id, false, 9 from property_defs where slug = 'website' limit 1`,
          [(await contact()).id]
        ),
    ],
    [
      "a field taken off",
      async () =>
        q(
          `delete from profile_properties where profile_id = $1 and property_def_id in
             (select id from property_defs where slug = 'phone')`,
          [(await contact()).id]
        ),
    ],
  ];
  for (const [why, cases] of [
    ["in-use", uses],
    ["edited", edits],
  ] as const)
    for (const [name, change] of cases)
      it(`${name}: nothing changes, and the start says so`, async () => {
        await asSeededBefore();
        await change();
        const before = await everything();
        const r = await start();
        expect(r.keptAsKind).toEqual([{ profileSlug: "contact", why }]);
        expect(await everything()).toEqual(before);
      });
});
