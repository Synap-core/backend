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
}

/** The record after a pass. Pure. `accepted` = a person said yes to it. */
export function nextTemplateGiven(
  before: TemplateGiven | undefined,
  seen: TemplateItemsSeen,
  accepted: boolean
): TemplateGiven {
  const given = { ...before?.given };
  const give = (items: Record<string, string>) => {
    for (const [key, label] of Object.entries(items))
      given[key] = label || given[key] || "";
  };
  give(seen.held);
  if (accepted) {
    give(seen.added);
    return { given, unsure: [] };
  }
  const unsure = new Set(before ? before.unsure : Object.keys(seen.added));
  // Unsure and held now: a person made it, or an earlier pass did.
  for (const key of Object.keys(seen.held)) unsure.delete(key);
  if (before)
    give(
      Object.fromEntries(
        Object.entries(seen.added).filter(([key]) => !unsure.has(key))
      )
    );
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
