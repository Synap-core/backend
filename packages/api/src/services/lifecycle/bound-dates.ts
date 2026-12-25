/**
 * The date a thing's step is bound to (`dateBinding`), read once for the two
 * that ask whether it is LATE: the hourly status watcher
 * (`services/status/watcher.ts`) and a goal's check that counts what is late
 * (`late-things.ts`). Moved out of the watcher so they can never disagree.
 */
import {
  db,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  inArray,
  users,
} from "@synap/database";
import { timeZoneOr } from "@synap-core/types/time";

const CHUNK = 500;
function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK)
    out.push(rows.slice(i, i + CHUNK));
  return out;
}

/** A thing's bound date and its owner's zone (`users.timezone`, checked). */
export interface BoundDate {
  value: unknown;
  timeZone: string;
}

/**
 * The bound date of each thing (its facet's property for a role, else its
 * own), with the zone of the thing's owner: one read per chunk, never one per
 * thing.
 */
export async function boundDates(
  isRole: boolean,
  items: ReadonlyArray<{
    id: string;
    facetId: string | null;
    status: string | null;
  }>,
  dated: Map<string, string>
): Promise<Map<string, BoundDate>> {
  const out = new Map<string, BoundDate>();
  for (const part of chunks(items)) {
    for (const [k, v] of await boundDatesOf(isRole, part, dated)) out.set(k, v);
  }
  return out;
}

async function boundDatesOf(
  isRole: boolean,
  items: ReadonlyArray<{
    id: string;
    facetId: string | null;
    status: string | null;
  }>,
  dated: Map<string, string>
): Promise<Map<string, BoundDate>> {
  const out = new Map<string, BoundDate>();
  if (items.length === 0) return out;
  const props = [...new Set(dated.values())];
  const pick = (col: unknown) =>
    drizzleSql`jsonb_build_object(${drizzleSql.join(
      props.map((k) => drizzleSql`${k}::text, ${col}->(${k}::text)`),
      drizzleSql`, `
    )})`;
  const rows = isRole
    ? await db
        .select({
          key: entityFacets.id,
          own: drizzleSql<
            Record<string, unknown>
          >`${pick(entityFacets.properties)}`,
          parent: drizzleSql<
            Record<string, unknown>
          >`${pick(entities.properties)}`,
          timeZone: users.timezone,
        })
        .from(entityFacets)
        .innerJoin(entities, eq(entities.id, entityFacets.entityId))
        .leftJoin(users, eq(users.id, entities.userId))
        .where(
          inArray(
            entityFacets.id,
            items.map((i) => i.facetId).filter((v): v is string => !!v)
          )
        )
    : await db
        .select({
          key: entities.id,
          own: drizzleSql<
            Record<string, unknown>
          >`${pick(entities.properties)}`,
          parent: drizzleSql<Record<string, unknown>>`'{}'::jsonb`,
          timeZone: users.timezone,
        })
        .from(entities)
        .leftJoin(users, eq(users.id, entities.userId))
        .where(
          inArray(
            entities.id,
            items.map((i) => i.id)
          )
        );
  const statusOf = new Map(items.map((i) => [i.facetId ?? i.id, i.status]));
  for (const r of rows) {
    const property = dated.get(statusOf.get(r.key) ?? "");
    if (!property) continue;
    out.set(r.key, {
      value: r.own?.[property] ?? r.parent?.[property] ?? null,
      timeZone: timeZoneOr(r.timeZone),
    });
  }
  return out;
}
