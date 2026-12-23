/**
 * What a template (or an extension) GAVE a space: `settings.templateGiven`,
 * one record per package slug.
 *
 * Why: an item the template declares and the space does not hold is either new
 * or removed by a person, and the two look the same. An update may bring the
 * first and never, unasked, the second.
 *
 * Written at the end of every layer-1 pass (`reconcileWorkspaceFromDefinition`)
 * and once at birth. A record only grows: an item given and no longer held
 * stays listed, and that is what says a person removed it.
 *
 * A space older than the record: its first pass lists what it holds as given,
 * and what the template has and the space lacks as `unsure`: nobody can tell,
 * so it is asked about, never brought back in silence.
 *
 * Every key is what the TEMPLATE calls the item, never a row's id: a view
 * deleted or made again keeps its key. A view the template renames carries its
 * key over (`formerNames`).
 *
 * NOT RECORDED: a bento or flow view (`report.views.deferred`). The re-sync
 * never creates one, so none can come back; the Home bento is recorded block
 * by block.
 *
 * WRITTEN AFTER the pass's changes, not with them (they are many statements,
 * in no one transaction). A crash in between leaves items the record does not
 * list: the next pass finds them held and lists them. Only one deleted before
 * that pass is missed, and then reads as new. Written before, a crash would list items the
 * space never got: they would read as removed, and stay hidden for good.
 */
import { createHash } from "node:crypto";
import { eq, sql as drizzleSql } from "drizzle-orm";
import { workspaces, type WorkspaceSettings } from "../schema/workspaces.js";
import { stableStringify } from "./stable-stringify.js";

export type TemplateGiven = NonNullable<
  WorkspaceSettings["templateGiven"]
>[string];

/** The key of one item, by what identifies it in the space. */
export const templateItemKey = {
  kind: (kind: string) => `kind:${kind}`,
  field: (kind: string, field: string) => `field:${kind}.${field}`,
  state: (kind: string, field: string, state: string) =>
    `state:${kind}.${field}.${state}`,
  view: (name: string) => `view:${name}`,
  /** A Home block or a menu item that shows a view, by the view's name. */
  homeView: (name: string) => `home:view:${name}`,
  menuView: (name: string) => `menu:viewName:${name}`,
  /** A tile's identity carries its whole config: kept as a fingerprint. */
  home: (identity: string) =>
    `home:${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`,
  menu: (identity: string) => `menu:${identity}`,
};

/**
 * One pass's reading: what the space held before it, and what the pass added
 * (would add, in a dry run). The value is a state's label, "" for anything
 * else and for a label that is not the template's.
 */
export interface TemplateItemsSeen {
  held: Record<string, string>;
  added: Record<string, string>;
  /**
   * Declared, not here, and not brought: a kind that lives in another space
   * (reaching it is not having been given it), a block whose view is gone.
   */
  absent: string[];
  /** The template's views and the names it gave them before. */
  views: ReadonlyArray<{ name: string; formerNames: readonly string[] }>;
}

/** The record under the template's names of today. Pure. */
export function carryFormerNames(
  record: TemplateGiven,
  views: TemplateItemsSeen["views"]
): TemplateGiven {
  const given = { ...record.given };
  const unsure = new Set(record.unsure);
  for (const { name, formerNames } of views)
    for (const former of formerNames)
      for (const key of [
        templateItemKey.view,
        templateItemKey.homeView,
        templateItemKey.menuView,
      ]) {
        const [was, is] = [key(former), key(name)];
        if (was in given) {
          given[is] ??= given[was]!;
          delete given[was];
        }
        if (unsure.delete(was) && !(is in given)) unsure.add(is);
      }
  return { given, unsure: [...unsure].sort() };
}

/** The record after a pass. Pure. `accepted` = a person said yes to it. */
export function nextTemplateGiven(
  stored: TemplateGiven | undefined,
  seen: TemplateItemsSeen,
  accepted: boolean
): TemplateGiven {
  const before = stored && carryFormerNames(stored, seen.views);
  const given = { ...before?.given };
  const give = (items: Record<string, string>) => {
    for (const [key, label] of Object.entries(items))
      given[key] = label || given[key] || "";
  };
  give(seen.held);
  if (accepted) give(seen.added);
  const unsure = new Set(before?.unsure);
  if (!accepted) {
    if (!before) for (const key of Object.keys(seen.added)) unsure.add(key);
    for (const key of seen.absent) unsure.add(key);
    // On a space the pod knows, what a pass adds is new, unless it was unsure.
    give(
      Object.fromEntries(
        Object.entries(seen.added).filter(([key]) => !unsure.has(key))
      )
    );
  }
  for (const key of Object.keys(given)) unsure.delete(key);
  return { given, unsure: [...unsure].sort() };
}

/** Store what one pass saw. Writes only when the record changes. */
export async function recordTemplateGiven(
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    seen: TemplateItemsSeen;
    accepted: boolean;
  }
): Promise<void> {
  const { workspaceId, packageSlug } = input;
  await (
    db as { transaction: (fn: (tx: any) => Promise<void>) => Promise<void> }
  ).transaction(async (tx) => {
    const [row] = await tx
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("update")
      .limit(1);
    if (!row) return;
    const before = (row.settings as WorkspaceSettings | null)?.templateGiven?.[
      packageSlug
    ];
    const next = nextTemplateGiven(before, input.seen, input.accepted);
    if (before && stableStringify(before) === stableStringify(next)) return;
    await tx
      .update(workspaces)
      .set({
        settings: drizzleSql`jsonb_set(
          coalesce(${workspaces.settings}, '{}'::jsonb),
          '{templateGiven}',
          coalesce(${workspaces.settings} -> 'templateGiven', '{}'::jsonb)
            || jsonb_build_object(${packageSlug}::text, ${JSON.stringify(next)}::jsonb),
          true
        )`,
      })
      .where(eq(workspaces.id, workspaceId));
  });
}
