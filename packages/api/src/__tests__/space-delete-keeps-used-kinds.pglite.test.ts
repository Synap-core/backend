/**
 * Deleting a space keeps every kind something outside it still uses
 * (`keepKindsUsedElsewhere`), through BOTH hard-delete paths on PGlite: the
 * repository door (`WorkspaceRepository.delete`) and the purge
 * (`purgeWorkspaceOwingFacts`).
 *
 * The derived DDL has no foreign keys, so the ones that did the damage, and the
 * slug seats the move must respect, are added here as the baseline has them.
 * Negative control: drop the `keepKindsUsedElsewhere` call and the kept kinds
 * are gone.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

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
    eventRepository: { append: async () => undefined },
  };
});

import { ProfileRepository, WorkspaceRepository } from "@synap/database";
import { pgliteAllTablesDdl } from "./pglite-ddl.js";
import { purgeWorkspaceOwingFacts } from "../services/workspace-purge.js";

const M0502 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0502_event_outbox.sql"
  ),
  "utf8"
);

const OWNER = "owner-1";
const OTHER = "other-1";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function space(owner = OWNER): Promise<string> {
  const id = randomUUID();
  await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
    id,
    `Space ${id}`,
    owner,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [id, owner]
  );
  return id;
}

/** A kind `home` installed, with one base field. */
async function kind(
  home: string,
  slug: string,
  over: { scope?: string; profileKind?: string; parent?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, origin, owner_kind, owner_id, parent_profile_id)
     values ($1, $2, $2, $3, $4, $5, $6, 'template', 'workspace', $8, $7)`,
    [
      id,
      slug,
      over.scope ?? "workspace",
      home,
      over.profileKind ?? "kind",
      over.profileKind === "role" ? "workspace" : "pod",
      over.parent ?? null,
      home,
    ]
  );
  await q(
    `insert into property_defs (id, slug, profile_id, value_type) values ($1, 'stage', $2, 'string')`,
    [randomUUID(), id]
  );
  return id;
}

async function record(
  profileId: string,
  workspaceId: string | null,
  userId = OWNER
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, profile_id)
     select $1::uuid, $2::text, $3::uuid, slug, 'A record', id from profiles where id = $4`,
    [id, userId, workspaceId, profileId]
  );
  return id;
}

const grant = (profileId: string, workspaceId: string) =>
  q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
    [profileId, workspaceId]
  );

const kindRow = async (id: string) =>
  (
    await q<{ workspace_id: string; scope: string; owner_id: string }>(
      `select workspace_id, scope, owner_id from profiles where id = $1`,
      [id]
    )
  )[0];

const kindOfRecord = async (id: string) =>
  (
    await q<{ profile_id: string | null }>(
      `select profile_id from entities where id = $1`,
      [id]
    )
  )[0]!.profile_id;

const fieldsOf = async (id: string) =>
  (
    await q<{ slug: string }>(
      `select slug from property_defs where profile_id = $1`,
      [id]
    )
  ).map((r) => r.slug);

const listedIn = async (workspaceId: string, userId = OWNER) =>
  (
    await new ProfileRepository(h.db as never).getAccessibleProfiles(
      userId,
      workspaceId
    )
  ).map((p) => p.id);

const viaRepository = (id: string) =>
  new WorkspaceRepository(
    h.db as never,
    { append: async () => undefined } as never
  ).delete(id, OWNER);
const viaPurge = async (id: string) => {
  await purgeWorkspaceOwingFacts({ workspaceId: id, userId: OWNER });
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await h.client!.exec(`
    alter table profiles add foreign key (workspace_id) references workspaces(id) on delete cascade;
    alter table profiles add foreign key (parent_profile_id) references profiles(id) on delete set null;
    alter table entities add foreign key (profile_id) references profiles(id) on delete set null;
    alter table entity_facets add foreign key (entity_id) references entities(id) on delete cascade;
    alter table entity_facets add foreign key (profile_id) references profiles(id) on delete restrict;
    alter table relation_defs add foreign key (workspace_id) references workspaces(id) on delete cascade;
    alter table property_defs add foreign key (profile_id) references profiles(id) on delete cascade;
    alter table property_defs add foreign key (workspace_id) references workspaces(id) on delete cascade;
    alter table property_defs add foreign key (relation_def_id) references relation_defs(id) on delete set null;
    alter table property_defs add foreign key (target_profile_id) references profiles(id) on delete set null;
    alter table space_access add foreign key (workspace_id) references workspaces(id) on delete cascade;
    create unique index on profiles (slug) where scope in ('system', 'shared');
    create unique index on profiles (slug, workspace_id) where scope = 'workspace';
    create unique index on relation_defs (slug, workspace_id);
  `);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from entity_facets; delete from entities; delete from playbooks; delete from views; delete from workspaces; delete from workspace_members; delete from profiles;`
  );
});

describe.each([
  ["the repository door", viaRepository],
  ["the purge", viaPurge],
])("deleting a space through %s", (_name, remove) => {
  it("keeps the kinds used elsewhere, with their fields and records, and drops its own", async () => {
    const doomed = await space();
    const other = await space();
    const recorded = await kind(doomed, "deal");
    const granted = await kind(doomed, "invoice", { scope: "shared" });
    const own = await kind(doomed, "scratch");
    const outside = await record(recorded, other);
    await grant(granted, doomed);
    await grant(granted, other);
    await record(own, doomed);

    await remove(doomed);

    expect(
      await q(`select id from workspaces where id = $1`, [doomed])
    ).toEqual([]);
    expect(await kindRow(own)).toBeUndefined();
    for (const id of [recorded, granted]) {
      expect(await kindRow(id)).toMatchObject({
        workspace_id: other,
        owner_id: other,
      });
      expect(await fieldsOf(id)).toEqual(["stage"]);
    }
    expect(await kindOfRecord(outside)).toBe(recorded);
    expect((await listedIn(other)).sort()).toEqual([recorded, granted].sort());
  });

  it("keeps a pod-wide record's kind, in a space of the record's owner", async () => {
    const doomed = await space();
    await space(OTHER);
    const mine = await space();
    const used = await kind(doomed, "deal");
    const podWide = await record(used, null);

    await remove(doomed);

    expect((await kindRow(used))?.workspace_id).toBe(mine);
    expect(await kindOfRecord(podWide)).toBe(used);
    expect(await listedIn(mine)).toEqual([used]);
  });

  it("refuses, changing nothing, when no space can take a used kind", async () => {
    const doomed = await space();
    const used = await kind(doomed, "deal");
    const podWide = await record(used, null);

    await expect(remove(doomed)).rejects.toMatchObject({
      name: "ConflictError",
      message: expect.stringContaining('"deal"'),
    });

    expect((await kindRow(used))?.workspace_id).toBe(doomed);
    expect(await kindOfRecord(podWide)).toBe(used);
  });
});

describe("what counts as used elsewhere, and where the kind goes", () => {
  it("several spaces: the kind is shared, so each still lists it", async () => {
    const doomed = await space();
    const b = await space(OTHER);
    const c = await space();
    const used = await kind(doomed, "deal");
    await record(used, b, OTHER);
    await record(used, c);

    await viaRepository(doomed);

    expect((await kindRow(used))?.scope).toBe("shared");
    expect(await listedIn(b, OTHER)).toEqual([used]);
    expect(await listedIn(c)).toEqual([used]);
  });

  it("a space whose own kind has that slug keeps its own beside the moved one", async () => {
    const doomed = await space();
    const other = await space();
    const used = await kind(doomed, "deal");
    const twin = await kind(other, "deal");
    const outside = await record(used, other);

    await viaRepository(doomed);

    expect(await kindRow(twin)).toMatchObject({ scope: "workspace" });
    expect(await kindRow(used)).toMatchObject({
      workspace_id: other,
      scope: "shared",
    });
    expect(await kindOfRecord(outside)).toBe(used);
  });

  it("another space's playbook, view and field each keep a kind", async () => {
    const doomed = await space();
    const other = await space();
    const worked = await kind(doomed, "deal");
    const viewed = await kind(doomed, "invoice");
    const extended = await kind(doomed, "quote");
    const own = await kind(doomed, "scratch");
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, subject_profile)
       values ($1, $2, $3, 'Work it', 'Go', '{"profileSlug": "deal"}'::jsonb)`,
      [randomUUID(), other, OWNER]
    );
    await q(
      `insert into views (id, workspace_id, user_id, type, category, name, scope_profile_ids)
       values ($1, $2, $3, 'table', 'structured', 'All', array[$4]::uuid[])`,
      [randomUUID(), other, OWNER, viewed]
    );
    await q(
      `insert into property_defs (id, slug, profile_id, workspace_id, value_type) values ($1, 'extra', $2, $3, 'string')`,
      [randomUUID(), extended, other]
    );

    await viaRepository(doomed);

    expect((await listedIn(other)).sort()).toEqual(
      [worked, viewed, extended].sort()
    );
    expect((await fieldsOf(extended)).sort()).toEqual(["extra", "stage"]);
    expect(await kindRow(own)).toBeUndefined();
  });

  it("a kept kind keeps its parent, its field's target and that field's relation type", async () => {
    const doomed = await space();
    const other = await space();
    const parent = await kind(doomed, "work");
    const target = await kind(doomed, "account");
    const used = await kind(doomed, "deal", { parent });
    const relation = randomUUID();
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values ($1, 'for_account', 'For', $2, $3)`,
      [relation, doomed, OWNER]
    );
    await q(
      `insert into property_defs (id, slug, profile_id, value_type, target_profile_id, relation_def_id)
       values ($1, 'account', $2, 'entity_id', $3, $4)`,
      [randomUUID(), used, target, relation]
    );
    await record(used, other);

    await viaRepository(doomed);

    expect((await listedIn(other)).sort()).toEqual(
      [parent, target, used].sort()
    );
    expect(
      await q(
        `select target_profile_id, relation_def_id from property_defs where slug = 'account'`
      )
    ).toEqual([{ target_profile_id: target, relation_def_id: relation }]);
    expect(
      await q(`select workspace_id from relation_defs where id = $1`, [
        relation,
      ])
    ).toEqual([{ workspace_id: other }]);
  });

  it("a worn role moves only to a space it is already granted to", async () => {
    const doomed = await space();
    const other = await space();
    const person = await kind(other, "person");
    const role = await kind(doomed, "client", { profileKind: "role" });
    const wearer = await record(person, null);
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id) values ($1, $2, $3, $4)`,
      [randomUUID(), wearer, role, OWNER]
    );

    await expect(viaRepository(doomed)).rejects.toThrow('"client"');

    await grant(role, other);
    await viaRepository(doomed);
    expect((await kindRow(role))?.workspace_id).toBe(other);
  });
});
