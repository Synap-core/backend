/**
 * A template property DECLARES the relation it creates (`properties[].relation`,
 * a relation_def slug), and both provisioning doors turn it into
 * `property_defs.relation_def_id` — the column the property sync reads. On
 * PGlite, through the REAL `createWorkspaceFromDefinition` and
 * `reconcileWorkspaceFromDefinition`.
 *
 * Pinned:
 *  - the create door writes the declared relation on a new space;
 *  - the reconcile writes it on an existing space, and a re-apply is a pure
 *    read (nothing reported, no second relation def);
 *  - a slug declared only in `relationDefs` resolves in the reconcile (its
 *    pass runs after the relation-def steps);
 *  - a slug that resolves nowhere is REFUSED with a reason and a message, and
 *    nothing is written; so is a non-entity_id property;
 *  - a changed declaration re-points the def (`replaced`); a property that
 *    stops declaring keeps what it holds;
 *  - the hard-coded seeder's mappings are untouched by a reconcile.
 *
 * The sync half (a value of such a property creates the link) is pinned in
 * `@synap/api` `utils/property-relation-sync.declared-relation.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { createWorkspaceFromDefinition } from "./create-workspace-from-definition.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import { seedPropertyRelationMappings } from "./seed-property-relation-mappings.js";
import { applySystemPropertyRelations } from "./apply-system-property-relations.js";
import { SYSTEM_PROPERTY_RELATIONS } from "../definitions/system-property-relations.js";
import { DEFAULT_RELATION_DEFS } from "./default-relation-defs.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000bb";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one these doors write.
      }
    }
  }
  await h.client!.exec(`
    create unique index if not exists profile_properties_link
      on profile_properties (profile_id, property_def_id);
    create unique index if not exists relation_defs_slug_pod_unique
      on relation_defs (slug) where workspace_id is null;
    create unique index if not exists relation_defs_slug_workspace_unique
      on relation_defs (slug, workspace_id) where workspace_id is not null;
    create unique index if not exists profile_relations_pk
      on profile_relations (source_profile_id, target_profile_id, relation_def_id);
  `);
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
}, 120_000);

/** One space's template: a post kind pointing at a campaign kind. */
function template(
  tag: string,
  postProps: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
) {
  const post = `${tag}-post`;
  const campaign = `${tag}-campaign`;
  return {
    workspaceName: `Space ${tag}`,
    profiles: [
      { slug: post, displayName: "Post", properties: postProps },
      {
        slug: campaign,
        displayName: "Campaign",
        properties: [{ slug: "brief", label: "Brief", valueType: "text" }],
      },
    ],
    entityLinks: [
      {
        sourceProfileSlug: post,
        targetProfileSlug: campaign,
        type: "part_of_campaign",
        label: "Campaign",
      },
      {
        sourceProfileSlug: post,
        targetProfileSlug: campaign,
        type: "featured_in",
        label: "Featured in",
      },
    ],
    ...extra,
  };
}

const campaignProp = (tag: string, relation?: string) => ({
  slug: "post-campaign",
  label: "Campaign",
  valueType: "entity_id",
  inputType: "entity_select",
  targetProfileSlug: `${tag}-campaign`,
  ...(relation ? { relation } : {}),
});

async function create(tag: string, postProps: Array<Record<string, unknown>>) {
  const { workspaceId } = await createWorkspaceFromDefinition({
    definition: template(tag, postProps) as never,
    userId: USER,
    packageSlug: `pkg-${tag}`,
    createdBy: "provisioning",
  });
  return workspaceId;
}

const reconcile = (workspaceId: string, definition: unknown) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition: definition as never,
  });

/** The relation slug the post's `post-campaign` def links through (null = none). */
async function relationOf(tag: string, slug = "post-campaign") {
  const rows = await q<{ rel: string | null }>(
    `select rd.slug as rel
       from property_defs pd
       join profiles p on p.id = pd.profile_id
       left join relation_defs rd on rd.id = pd.relation_def_id
      where p.slug = $1 and pd.slug = $2`,
    [`${tag}-post`, slug]
  );
  expect(rows).toHaveLength(1); // the def exists: no assertion below is vacuous
  return rows[0]!.rel;
}

const uniq = () => `t${randomUUID().slice(0, 6)}`;

describe("a template property declares the relation it creates", () => {
  it("the create door writes the declared relation on a new space", async () => {
    const tag = uniq();
    await create(tag, [campaignProp(tag, "part_of_campaign")]);
    expect(await relationOf(tag)).toBe("part_of_campaign");
  });

  it("the reconcile writes it on an existing space, and a re-apply is a pure read", async () => {
    const tag = uniq();
    const ws = await create(tag, [campaignProp(tag)]);
    expect(await relationOf(tag)).toBeNull();

    const declared = template(tag, [campaignProp(tag, "part_of_campaign")]);
    const first = await reconcile(ws, declared);
    expect(first.properties.relations).toEqual({
      set: [
        {
          profile: `${tag}-post`,
          slug: "post-campaign",
          relation: "part_of_campaign",
        },
      ],
      refused: [],
    });
    expect(await relationOf(tag)).toBe("part_of_campaign");

    const second = await reconcile(ws, declared);
    expect(second.properties.relations).toEqual({ set: [], refused: [] });
    expect(await relationOf(tag)).toBe("part_of_campaign");
    const defs = await q(
      `select id from relation_defs where slug = 'part_of_campaign' and (workspace_id = $1 or workspace_id is null)`,
      [ws]
    );
    expect(defs).toHaveLength(1);
  });

  it("a slug declared only in relationDefs resolves in the reconcile", async () => {
    const tag = uniq();
    const ws = await create(tag, [campaignProp(tag)]);
    const report = await reconcile(
      ws,
      template(tag, [campaignProp(tag, "sponsored_by_campaign")], {
        relationDefs: [
          { slug: "sponsored_by_campaign", displayName: "Sponsored by" },
        ],
      })
    );
    expect(report.relationDefs.created).toContain("sponsored_by_campaign");
    expect(report.properties.relations?.refused).toEqual([]);
    expect(await relationOf(tag)).toBe("sponsored_by_campaign");
  });

  it("refuses a slug that resolves nowhere, and a property that is not an entity reference", async () => {
    const tag = uniq();
    const ws = await create(tag, [
      campaignProp(tag),
      { slug: "headline", label: "Headline", valueType: "text" },
    ]);
    const report = await reconcile(
      ws,
      template(tag, [
        campaignProp(tag, "no_such_relation"),
        {
          slug: "headline",
          label: "Headline",
          valueType: "text",
          relation: "part_of_campaign",
        },
      ])
    );
    const refused = report.properties.relations?.refused ?? [];
    expect(refused.map((r) => [r.slug, r.reason])).toEqual([
      ["post-campaign", "relation-def-not-found"],
      ["headline", "property-not-entity-id"],
    ]);
    expect(refused[0]!.message).toContain('"no_such_relation"');
    expect(refused[0]!.message).toContain("entityLinks or relationDefs");
    expect(report.properties.relations?.set).toEqual([]);
    expect(await relationOf(tag)).toBeNull();
    expect(await relationOf(tag, "headline")).toBeNull();
  });

  it("a changed declaration re-points the def; a property that stops declaring keeps its relation", async () => {
    const tag = uniq();
    const ws = await create(tag, [campaignProp(tag, "part_of_campaign")]);
    expect(await relationOf(tag)).toBe("part_of_campaign");

    const changed = await reconcile(
      ws,
      template(tag, [campaignProp(tag, "featured_in")])
    );
    expect(changed.properties.relations?.set).toEqual([
      {
        profile: `${tag}-post`,
        slug: "post-campaign",
        relation: "featured_in",
        replaced: true,
      },
    ]);
    expect(await relationOf(tag)).toBe("featured_in");

    const silent = await reconcile(ws, template(tag, [campaignProp(tag)]));
    expect(silent.properties.relations).toEqual({ set: [], refused: [] });
    expect(await relationOf(tag)).toBe("featured_in");
  });

  it("refuses exposure relations and a relation another property already declares", async () => {
    const tag = uniq();
    const ws = await create(tag, [
      campaignProp(tag),
      { slug: "other", label: "Other", valueType: "entity_id" },
      { slug: "third", label: "Third", valueType: "entity_id" },
    ]);
    const report = await reconcile(
      ws,
      template(tag, [
        campaignProp(tag, "belongs_to_project"),
        {
          slug: "other",
          label: "Other",
          valueType: "entity_id",
          relation: "visible_to",
        },
        {
          slug: "third",
          label: "Third",
          valueType: "entity_id",
          relation: "part_of_campaign",
        },
        {
          slug: "fourth",
          label: "Fourth",
          valueType: "entity_id",
          relation: "part_of_campaign",
        },
      ])
    );
    const refused = report.properties.relations?.refused ?? [];
    expect(refused.map((r) => [r.slug, r.reason])).toEqual([
      ["post-campaign", "exposure-relation"],
      ["other", "exposure-relation"],
      ["fourth", "duplicate-relation"],
    ]);
    expect(await relationOf(tag)).toBeNull();
    expect(await relationOf(tag, "other")).toBeNull();
  });

  it("two kinds may declare the same relation; two properties of one kind may not", async () => {
    const tag = uniq();
    const post = `${tag}-post`;
    const idea = `${tag}-idea`;
    const campaign = `${tag}-campaign`;
    const ref = (slug: string, relation?: string) => ({
      slug,
      label: slug,
      valueType: "entity_id",
      inputType: "entity_select",
      targetProfileSlug: campaign,
      ...(relation ? { relation } : {}),
    });
    const def = (ideaProps: Array<Record<string, unknown>>) => ({
      workspaceName: `Space ${tag}`,
      profiles: [
        { slug: post, displayName: "Post", properties: [ref("post-campaign")] },
        { slug: idea, displayName: "Idea", properties: ideaProps },
        { slug: campaign, displayName: "Campaign", properties: [] },
      ],
      entityLinks: [
        {
          sourceProfileSlug: post,
          targetProfileSlug: campaign,
          type: "part_of_campaign",
          label: "Campaign",
        },
        {
          sourceProfileSlug: idea,
          targetProfileSlug: campaign,
          type: "part_of_campaign",
          label: "Campaign",
        },
      ],
    });
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: def([ref("idea-campaign")]) as never,
      userId: USER,
      packageSlug: `pkg-${tag}`,
      createdBy: "provisioning",
    });
    const relOf = async (profile: string, slug: string) =>
      (
        await q<{ rel: string | null }>(
          `select rd.slug as rel from property_defs pd
             join profiles p on p.id = pd.profile_id
             left join relation_defs rd on rd.id = pd.relation_def_id
            where p.slug = $1 and pd.slug = $2`,
          [profile, slug]
        )
      )[0]?.rel;

    const both = def([ref("idea-campaign", "part_of_campaign")]);
    both.profiles[0]!.properties = [ref("post-campaign", "part_of_campaign")];
    const report = await reconcile(workspaceId, both);
    expect(report.properties.relations?.refused).toEqual([]);
    expect(
      (report.properties.relations?.set ?? []).map((e) => e.profile).sort()
    ).toEqual([idea, post].sort());
    expect(await relOf(post, "post-campaign")).toBe("part_of_campaign");
    expect(await relOf(idea, "idea-campaign")).toBe("part_of_campaign");

    // Same kind twice: the second is refused, the first keeps its claim.
    const twice = def([
      ref("idea-campaign", "part_of_campaign"),
      ref("idea-other", "part_of_campaign"),
    ]);
    twice.profiles[0]!.properties = [ref("post-campaign", "part_of_campaign")];
    const again = await reconcile(workspaceId, twice);
    expect(
      (again.properties.relations?.refused ?? []).map((r) => [
        r.profile,
        r.slug,
        r.reason,
      ])
    ).toEqual([[idea, "idea-other", "duplicate-relation"]]);
  });

  it("leaves the hard-coded seeder's mappings as they are", async () => {
    const assignedTo = randomUUID();
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
       values ($1, 'assigned_to', 'Assigned to', null, 'system')`,
      [assignedTo]
    );
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active)
       values (gen_random_uuid(), 'person', 'Person', 'system', null, $1, true)`,
      [USER]
    );
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id)
       values (gen_random_uuid(), 'assignee', 'entity_id', null, null)`
    );
    const tag = uniq();
    const ws = await create(tag, [campaignProp(tag)]);
    const seeded = await seedPropertyRelationMappings(ws);
    expect(seeded.status).toBe("updated");

    await reconcile(ws, template(tag, [campaignProp(tag, "part_of_campaign")]));
    const [assignee] = await q<{ relation_def_id: string | null }>(
      `select relation_def_id from property_defs where slug = 'assignee' and profile_id is null`
    );
    expect(assignee!.relation_def_id).toBe(assignedTo);
    expect(await relationOf(tag)).toBe("part_of_campaign");
  });
});

describe("a SYSTEM kind's property declares the relation it creates", () => {
  /** A pod-wide system kind with one entity_id base def and a pod-wide relation. */
  async function system(tag: string, opts: { relation?: boolean } = {}) {
    const kind = `${tag}-sys`;
    const rel = `sysrel_${tag}`;
    if (opts.relation !== false)
      await q(
        `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
         values (gen_random_uuid(), $1, 'Sys rel', null, 'system')`,
        [rel]
      );
    const [profile] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active)
       values (gen_random_uuid(), $1, 'Sys', 'system', null, $2, true) returning id`,
      [kind, USER]
    );
    const [def] = await q<{ id: string }>(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id)
       values (gen_random_uuid(), 'owner', 'entity_id', $1, null) returning id`,
      [profile!.id]
    );
    const declarations = [
      { profileSlug: kind, propertySlug: "owner", relation: rel },
    ];
    return { kind, rel, declarations, profileId: profile!.id, defId: def!.id };
  }
  const defRow = async (id: string) =>
    (
      await q<{ rel: string | null; updated_at: string }>(
        `select rd.slug as rel, pd.updated_at::text as updated_at
           from property_defs pd left join relation_defs rd on rd.id = pd.relation_def_id
          where pd.id = $1`,
        [id]
      )
    )[0]!;

  it("applies the declared relation on a system profile's base def", async () => {
    const t = await system(uniq());
    const report = await applySystemPropertyRelations({
      declarations: t.declarations,
    });
    expect(report).toEqual({
      set: [{ profile: t.kind, slug: "owner", relation: t.rel }],
      refused: [],
    });
    expect((await defRow(t.defId)).rel).toBe(t.rel);
  });

  it("is idempotent: a re-apply is a pure read", async () => {
    const t = await system(uniq());
    await applySystemPropertyRelations({ declarations: t.declarations });
    const before = await defRow(t.defId);
    expect(before.rel).toBe(t.rel);
    const again = await applySystemPropertyRelations({
      declarations: t.declarations,
    });
    expect(again).toEqual({ set: [], refused: [] });
    expect(await defRow(t.defId)).toEqual(before);
  });

  it("refuses a relation slug that resolves nowhere, with a reason, and writes nothing", async () => {
    const t = await system(uniq(), { relation: false });
    const report = await applySystemPropertyRelations({
      declarations: t.declarations,
    });
    expect(report.set).toEqual([]);
    expect(report.refused.map((r) => r.reason)).toEqual([
      "relation-def-not-found",
    ]);
    expect(report.refused[0]!.message).toContain(t.rel);
    expect((await defRow(t.defId)).rel).toBeNull();
  });

  it("refuses (never throws) a kind that is not a system profile or a def the kind lacks", async () => {
    const t = await system(uniq());
    const ghost = await applySystemPropertyRelations({
      declarations: [{ ...t.declarations[0]!, profileSlug: "no-such-kind" }],
    });
    expect(ghost.refused.map((r) => r.reason)).toEqual([
      "owner-profile-unresolved",
    ]);
    const lacking = await applySystemPropertyRelations({
      declarations: [{ ...t.declarations[0]!, propertySlug: "absent" }],
    });
    expect(lacking.refused.map((r) => r.reason)).toEqual([
      "property-def-not-found",
    ]);
    // a workspace-scoped kind of the same slug is not the system kind
    const wsKind = `${uniq()}-wskind`;
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active)
       values (gen_random_uuid(), $1, 'W', 'workspace', $2, $3, true)`,
      [wsKind, randomUUID(), USER]
    );
    const scoped = await applySystemPropertyRelations({
      declarations: [{ ...t.declarations[0]!, profileSlug: wsKind }],
    });
    expect(scoped.refused.map((r) => r.reason)).toEqual([
      "owner-profile-unresolved",
    ]);
  });

  it("leaves spaces that did not opt in alone: a space's own relation and its overlay def", async () => {
    const t = await system(uniq());
    const ws = randomUUID();
    const own = randomUUID();
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
       values ($1, $2, 'Space rel', $3, 'u')`,
      [own, `space_${t.rel}`, ws]
    );
    // a space overlay def of the same slug keeps its (absent) relation
    const [overlay] = await q<{ id: string }>(
      `insert into property_defs (id, slug, value_type, profile_id, workspace_id)
       values (gen_random_uuid(), 'owner', 'entity_id', $1, $2) returning id`,
      [t.profileId, ws]
    );
    await applySystemPropertyRelations({ declarations: t.declarations });
    expect((await defRow(overlay!.id)).rel).toBeNull();
    // a space-local relation slug is not looked up: refused, not resolved
    const local = await system(uniq(), { relation: false });
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
       values (gen_random_uuid(), $1, 'Local', $2, 'u')`,
      [local.rel, ws]
    );
    const r = await applySystemPropertyRelations({
      declarations: local.declarations,
    });
    expect(r.refused.map((x) => x.reason)).toEqual(["relation-def-not-found"]);
  });

  it("never re-points a base def that already holds another relation", async () => {
    const t = await system(uniq());
    const other = randomUUID();
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
       values ($1, $2, 'Other', null, 'system')`,
      [other, `other_${t.rel}`]
    );
    await q(`update property_defs set relation_def_id = $1 where id = $2`, [
      other,
      t.defId,
    ]);
    const r = await applySystemPropertyRelations({
      declarations: t.declarations,
    });
    expect(r.set).toEqual([]);
    expect(r.refused.map((x) => x.reason)).toEqual(["relation-already-set"]);
    expect((await defRow(t.defId)).rel).toBe(`other_${t.rel}`);
  });

  it("the shipped declarations name pod-wide relation types, one property per relation per kind", () => {
    const pod = new Set(DEFAULT_RELATION_DEFS.map((d) => d.slug));
    const seen = new Set<string>();
    for (const d of SYSTEM_PROPERTY_RELATIONS) {
      expect(pod.has(d.relation), `${d.relation} is not a pod-wide type`).toBe(
        true
      );
      const key = `${d.profileSlug}:${d.relation}`;
      expect(seen.has(key), `duplicate ${key}`).toBe(false);
      seen.add(key);
    }
    expect(SYSTEM_PROPERTY_RELATIONS.length).toBeGreaterThan(0);
  });
});
