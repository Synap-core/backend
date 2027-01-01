/**
 * The ordered read of a record's MEMBERS: the records a service lists inside
 * it (a playlist's songs), in the service's order, one page at a time.
 *
 * The order lives on each edge's stamps (`event-sync/member-edges.ts`): the
 * positions `at` of the live stamp. A record listed at two positions is two
 * rows. An edge nobody stamped (a link a person made) is listed after the
 * synced ones, oldest first, ties by id (so pages never repeat or skip a row);
 * its link type is one a sync stamped, or the one the reader names (`type`).
 * An edge whose every stamp says `gone` is hidden: nothing was deleted, the
 * record just left the list on the service.
 *
 * A listing: it carries THE listing rule (`listableEntityWhere`: no probe and
 * no demo rows) beside the entity floor, in the rows and in the count (both
 * read the same `edges` set).
 *
 * The same floors as the neighbour reads (`relations.list`, the connections
 * answer), never a wider one: an edge the reader may not read (the relation
 * floor of the access context) and a record they may not read (the entity
 * lens floor) are left out and not counted.
 *
 * Beside the rows, how far the source's own read of them is: `announced` (what
 * the service last said the parent holds) and `filling` (still being read, or
 * never read yet), so a page never shows a part as the whole. A parent never
 * read still names the link type its members will carry.
 *
 * Each row carries a few of its OWN kind's fields: the hero and primary fields
 * of `planEntityFields`, the one door that says which fields a kind leads
 * with, minus what one quiet line cannot say (a link, a reference, a secret).
 *
 * Generic: a parent, a link type and positions; it names no kind.
 */

import {
  drizzleSql,
  getDb,
  listableEntityWhere,
  ProfileResolutionService,
} from "@synap/database";
import { RELATIONS_MEMBERS_PAGE_MAX } from "@synap-core/types/cell-bridge";
import {
  planEntityFields,
  type EffectivePropertyDef,
  type PropertyRenderKind,
} from "@synap-core/types/property-render";
import { liveRelationWhere, relations } from "@synap/database/schema";
import { scopedDb, type AccessContext } from "../../access/index.js";
import { entityLensWhere } from "../../access/entity-read-floor.js";
import { rowsOf } from "../../utils/execute-rows.js";
import { memberPlanOf, parentComplete } from "../event-sync/member-progress.js";
import { readRecordMemberProgress } from "../event-sync/sync-state-store.js";

export const MEMBERS_PAGE_MAX = RELATIONS_MEMBERS_PAGE_MAX;
/** The most of its own fields one member row carries. */
const ROW_FIELDS_MAX = 3;
/** Fields one quiet line cannot say. */
const NOT_ON_A_ROW: ReadonlySet<PropertyRenderKind> = new Set([
  "url",
  "secret",
  "entity-ref",
  "multi-entity-ref",
  "richtext",
  "object",
]);

/** A field's definition, as the shared planner and classifier read it. */
export type MemberFieldDef = Pick<
  EffectivePropertyDef,
  "id" | "slug" | "valueType" | "constraints" | "uiHints" | "displayOrder"
>;

export interface MemberRow {
  relationId: string;
  entityId: string;
  title: string;
  /** The member's kind (its profile slug). */
  kind: string;
  /** Its place in the parent (0-based), null for a link nobody ordered. */
  position: number | null;
  /** The first of its kind's own fields that hold a value, in order (`fieldDefs`). */
  fields: Array<{ slug: string; value: unknown }>;
}

export interface MembersRead {
  /** The link types this parent carries members under. */
  types: string[];
  members: MemberRow[];
  /** Rows in all pages (a record at two positions counts twice). */
  total: number;
  /** What the service last said the parent holds; null when it never said. */
  announced: number | null;
  /** The members are still being read, or were never read yet. */
  filling: boolean;
  /** Kind → the definitions of the fields its rows carry. */
  fieldDefs: Record<string, MemberFieldDef[]>;
}

const stampsOf = drizzleSql`(CASE WHEN jsonb_typeof(relations.metadata -> 'members') = 'object' THEN relations.metadata -> 'members' ELSE '{}'::jsonb END)`;

/**
 * How far the sources of this record are in reading inside it. A record two
 * connections bring is whole once one of them read it all.
 */
async function readFilling(
  entityId: string,
  readable: Parameters<typeof readRecordMemberProgress>[1]
): Promise<{ types: string[]; announced: number | null; filling: boolean }> {
  const sources = (await readRecordMemberProgress(entityId, readable)).flatMap(
    ({ progress, ...ctx }) => {
      const plan = progress?.left ? null : memberPlanOf(ctx);
      return plan ? [{ type: plan.items.linkType, progress }] : [];
    }
  );
  const whole = sources.find((s) => parentComplete(s.progress ?? undefined));
  const said = (whole ? [whole] : sources).flatMap((s) =>
    s.progress?.announced !== undefined ? [s.progress.announced] : []
  );
  return {
    types: sources.map((s) => s.type),
    announced: said.length > 0 ? Math.max(...said) : null,
    filling: sources.length > 0 && !whole,
  };
}

interface FieldSource {
  kind: string;
  title: string | null;
  workspace_id: string | null;
  properties: unknown;
}

/** Each row's own leading fields, and their definitions per kind. */
async function readRowFields(
  rows: readonly FieldSource[],
  userId: string
): Promise<{
  fields: MemberRow["fields"][];
  fieldDefs: MembersRead["fieldDefs"];
}> {
  const profiles = new ProfileResolutionService(await getDb());
  // A record's kind is read from the record's own scope, as its page reads it.
  const byScope = new Map<string, Promise<EffectivePropertyDef[]>>();
  const definitionsFor = (row: FieldSource) => {
    const key = `${row.kind}|${row.workspace_id ?? ""}`;
    let defs = byScope.get(key);
    if (!defs) {
      defs = profiles
        .resolveProfile(row.kind, userId, row.workspace_id)
        .then((profile) =>
          profile
            ? profiles.getEffectiveProperties(profile.id, row.workspace_id)
            : []
        )
        .then((props) =>
          props.map((p) => ({
            ...p,
            constraints: p.constraints as Record<string, unknown> | null,
            uiHints: p.uiHints as Record<string, unknown> | null,
          }))
        );
      byScope.set(key, defs);
    }
    return defs;
  };
  const used = new Map<string, Map<string, MemberFieldDef>>();
  const fields = await Promise.all(
    rows.map(async (row) => {
      const plan = planEntityFields({
        definitions: await definitionsFor(row),
        values: (row.properties ?? {}) as Record<string, unknown>,
        header: { title: row.title },
      });
      return [...plan.hero, ...plan.primary]
        .filter((f) => !NOT_ON_A_ROW.has(f.renderKind))
        .slice(0, ROW_FIELDS_MAX)
        .map(({ def, value }) => {
          const ofKind = used.get(row.kind) ?? new Map();
          used.set(row.kind, ofKind);
          if (!ofKind.has(def.slug)) {
            ofKind.set(def.slug, {
              id: def.id,
              slug: def.slug,
              valueType: def.valueType,
              constraints: def.constraints ?? null,
              uiHints: def.uiHints ?? null,
              displayOrder: def.displayOrder,
            });
          }
          return { slug: def.slug, value };
        });
    })
  );
  return {
    fields,
    fieldDefs: Object.fromEntries(
      [...used].map(([kind, defs]) => [kind, [...defs.values()]])
    ),
  };
}

export async function readMembers(input: {
  access: AccessContext;
  userId: string;
  /** The entity lens of the read; undefined = none (the user's whole floor). */
  workspaceId?: string | null;
  entityId: string;
  /**
   * A link type the page means (a relation slug), read ADDED to the types
   * found from stamps and from the source's plan: it is how a list made only
   * by hand (no sync ever stamped it) has members. An unknown type adds no
   * rows and says nothing about links the reader may not read.
   */
  type?: string;
  limit: number;
  offset: number;
}): Promise<MembersRead> {
  const database = await getDb();
  const relationFloor =
    scopedDb(input.access).predicate(relations) ?? drizzleSql`true`;
  const entityFloor = entityLensWhere(input.userId, input.workspaceId, {
    includePodWide: true,
  });
  const ofParent = drizzleSql`relations.source_entity_id = ${input.entityId}::uuid
    AND relations.source_kind = 'entity' AND relations.target_kind = 'entity'`;

  const typeRows = rowsOf<{ type: string }>(
    await database.execute(drizzleSql`
      SELECT DISTINCT relations.type AS type FROM relations
       WHERE ${ofParent}
         AND ${liveRelationWhere()}
         AND ${stampsOf} <> '{}'::jsonb
         AND ${relationFloor}
       ORDER BY relations.type`)
  );
  const source = await readFilling(input.entityId, entityFloor);
  const { announced, filling } = source;
  const types = [
    ...new Set([
      ...typeRows.map((r) => r.type),
      ...source.types,
      ...(input.type ? [input.type] : []),
    ]),
  ].sort();
  if (types.length === 0) {
    return {
      types: [],
      members: [],
      total: 0,
      announced,
      filling,
      fieldDefs: {},
    };
  }

  const typeList = drizzleSql.join(
    types.map((t) => drizzleSql`${t}`),
    drizzleSql`, `
  );
  const rows = drizzleSql`
    WITH edges AS (
      SELECT relations.id AS relation_id, relations.created_at AS created_at,
             entities.id AS entity_id, entities.title AS title,
             entities.type AS kind, entities.workspace_id AS workspace_id,
             entities.properties AS properties, live.value AS stamp
        FROM relations
        JOIN entities ON entities.id = relations.target_entity_id
        LEFT JOIN LATERAL (
          SELECT s.value FROM jsonb_each(${stampsOf}) AS s
           WHERE COALESCE(s.value ->> 'gone', 'false') <> 'true'
           ORDER BY s.key LIMIT 1
        ) AS live ON true
       WHERE ${ofParent}
         AND ${liveRelationWhere()}
         AND relations.type IN (${typeList})
         AND entities.deleted_at IS NULL
         AND ${relationFloor}
         AND ${entityFloor}
         AND ${listableEntityWhere()}
         AND (live.value IS NOT NULL OR ${stampsOf} = '{}'::jsonb)
    ), placed AS (
      SELECT edges.*, pos.p AS position
        FROM edges
        LEFT JOIN LATERAL (
          SELECT jsonb_array_elements_text(
                   CASE WHEN jsonb_typeof(edges.stamp -> 'at') = 'array'
                        THEN edges.stamp -> 'at' ELSE '[]'::jsonb END
                 )::int AS p
        ) AS pos ON true
    )`;
  const page = rowsOf<{
    relation_id: string;
    entity_id: string;
    title: string | null;
    kind: string;
    workspace_id: string | null;
    properties: unknown;
    position: number | string | null;
  }>(
    await database.execute(drizzleSql`${rows}
      SELECT relation_id, entity_id, title, kind, workspace_id, properties, position FROM placed
       ORDER BY position NULLS LAST, created_at, relation_id
       LIMIT ${input.limit} OFFSET ${input.offset}`)
  );
  const [count] = rowsOf<{ n: number | string }>(
    await database.execute(drizzleSql`${rows} SELECT count(*) AS n FROM placed`)
  );
  const { fields, fieldDefs } = await readRowFields(page, input.userId);
  return {
    types,
    members: page.map((r, i) => ({
      relationId: r.relation_id,
      entityId: r.entity_id,
      title: r.title ?? "",
      kind: r.kind,
      position: r.position === null ? null : Number(r.position),
      fields: fields[i]!,
    })),
    total: Number(count?.n ?? 0),
    announced,
    filling,
    fieldDefs,
  };
}
