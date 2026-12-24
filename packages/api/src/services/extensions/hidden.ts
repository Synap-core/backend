/**
 * What the extensions that are switched OFF on a space hide there: the ONE
 * reader of the packs' `off.hidden` (`settings.template.packs`), and the ONE
 * condition a list of views is narrowed by.
 *
 * It decides what a LIST shows, never access: a hidden view still opens by its
 * id, still draws where it is embedded, and every permission check, reconcile
 * and export still finds it. Which reads of `views` are lists is pinned by the
 * tripwire `views-lists-hide-extensions`.
 *
 * A record that cannot be read hides NOTHING and is logged: guessing would
 * take a person's views away with no switch to bring them back. A failed READ
 * throws, as every list's own read does.
 */
import {
  and,
  count,
  db,
  drizzleSql,
  inArray,
  isPackOff,
  not,
  or,
  readTemplateState,
  views,
  workspaces,
  type SQL,
} from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "extensions-hidden" });

export interface HiddenHere {
  /** Kind slugs. */
  kinds: ReadonlySet<string>;
  /** View ids. */
  views: ReadonlySet<string>;
}

/** Said once per process and extension: every list of views reads this. */
const saidUnreadable = new Set<string>();

/** What one space's `settings.template` says its off extensions hide. */
export function hiddenInTemplateState(
  workspaceId: string,
  template: unknown
): HiddenHere {
  const state = readTemplateState({ template });
  const kinds = new Set<string>();
  const viewIds = new Set<string>();
  for (const pack of state?.packs ?? []) {
    // The space's own template is not an extension of it.
    if (!isPackOff(pack) || pack.slug === state?.slug) continue;
    if (!pack.off || "unreadable" in pack.off) {
      const key = `${workspaceId}:${pack.slug}`;
      if (!saidUnreadable.has(key)) {
        saidUnreadable.add(key);
        logger.warn(
          { workspaceId, extension: pack.slug },
          "an extension is off but its record cannot be read: nothing it brought is hidden"
        );
      }
      continue;
    }
    for (const slug of pack.off.hidden.kinds) kinds.add(slug);
    for (const id of pack.off.hidden.views) viewIds.add(id);
  }
  return { kinds, views: viewIds };
}

/**
 * What is hidden, by space: of the spaces named, or of every space. A space
 * where nothing is off has no entry.
 */
export async function hiddenByExtensions(
  workspaceIds?: readonly string[]
): Promise<Map<string, HiddenHere>> {
  const out = new Map<string, HiddenHere>();
  if (workspaceIds?.length === 0) return out;
  const rows = await db
    .select({
      id: workspaces.id,
      template: drizzleSql<unknown>`${workspaces.settings} -> 'template'`,
    })
    .from(workspaces)
    .where(
      and(
        workspaceIds ? inArray(workspaces.id, [...workspaceIds]) : undefined,
        drizzleSql`jsonb_path_exists(${workspaces.settings}, '$.template.packs[*].off')`
      )
    );
  for (const row of rows) {
    const here = hiddenInTemplateState(row.id, row.template);
    if (here.kinds.size > 0 || here.views.size > 0) out.set(row.id, here);
  }
  return out;
}

/** The hidden views themselves, or null when none is. */
async function hiddenViewsWhere(): Promise<SQL | null> {
  const hidden = await hiddenByExtensions();
  const perSpace = [...hidden]
    .filter(([, h]) => h.views.size > 0)
    .map(([id, h]) =>
      // In ITS space only: a view moved out since is the other space's. Null
      // safe, or one that has no space any more would be dropped by the
      // negation.
      and(
        drizzleSql`${views.workspaceId} is not distinct from ${id}::uuid`,
        inArray(views.id, [...h.views])
      )
    );
  return perSpace.length > 0 ? or(...perSpace)! : null;
}

/**
 * The condition a LIST of views adds to its own: leaves out what an extension
 * that is off hides. `undefined` (nothing is hidden) adds nothing. It belongs
 * in the query, never after it, so counts and pages stay right.
 */
export async function viewsShownWhere(): Promise<SQL | undefined> {
  const hidden = await hiddenViewsWhere();
  return hidden ? not(hidden) : undefined;
}

/**
 * How many views `viewsShownWhere` left out of a list whose other conditions
 * are `where`: what a list says to an agent, so that "not listed" is not read
 * as "does not exist". `where` carries the reader's own floor.
 */
export async function countHiddenViews(
  where: SQL | undefined
): Promise<number> {
  const hidden = await hiddenViewsWhere();
  if (!hidden) return 0;
  const [row] = await db
    .select({ n: count() })
    .from(views)
    .where(and(where, hidden));
  return Number(row?.n ?? 0);
}

/** Which of these views (by id) an extension that is off hides. */
export async function hiddenViewIdsAmong(
  ids: readonly string[]
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const hidden = await hiddenViewsWhere();
  if (!hidden) return new Set();
  const rows = await db
    .select({ id: views.id })
    .from(views)
    .where(and(inArray(views.id, [...ids]), hidden));
  return new Set(rows.map((r) => r.id));
}

/**
 * The words a list of KINDS says to an agent. Unlike a view, a hidden kind is
 * still in that list, as `other`: this says why.
 */
export const hiddenKindsNote = (n: number): string =>
  `${n} of the kinds listed ${n === 1 ? "is" : "are"} hidden in this space: the extension that brought ${n === 1 ? "it" : "them"} is switched off here. ${n === 1 ? "Its" : "Their"} records stay.`;

/** The words a list door says to an agent about what it left out. */
export const hiddenViewsNote = (n: number): string =>
  `${n} ${n === 1 ? "view is" : "views are"} not listed: the extension that brought ${n === 1 ? "it" : "them"} is switched off here. ${n === 1 ? "It still opens" : "They still open"} by id.`;
