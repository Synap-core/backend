/**
 * Label the old rows of an extension that can be proved to be its own.
 *
 * Switching an extension off acts only on rows that carry its stamp
 * (`metadata.installedByPackage`): a name proves nothing, the same name may be
 * the person's own (`contents.ts`). Rows installed before the stamp existed
 * have none. This pass gives one to a view or an automation when BOTH hold:
 *
 *   (a) exactly one template installed on the space declares it, counting the
 *       space's own template, `base`'s defaults and every extension, ON or OFF
 *       (what `readExtensionContents` already subtracts as `others`); and
 *   (b) it was created within ten minutes either side of that extension's
 *       `packs[].installedAt`. The ledger keeps the FIRST install; compose
 *       writes it after the rows, hence either side.
 *
 * Anything else stays as it is: doubtful, listed under "Matched by name",
 * never hidden or paused. A same-name row made days later is the person's.
 *
 * Fails closed: an empty or unreadable `installedAt` labels nothing for that
 * extension; a template on the space that cannot be resolved labels nothing in
 * the space (it may declare the same name, and its definition is unknown).
 * An existing stamp is never overwritten (`stampInstalledByPackage` and the
 * view write both refuse a row that has one), so a second run writes nothing.
 *
 * Writes are the stamp writers the install doors already use (a metadata key,
 * no event: `stampInstalledByPackage`, `stampTemplateNames`). Bounded to one
 * space. The callers log a failure and go on: it never fails an update.
 */
import {
  and,
  automations,
  db,
  drizzleSql,
  eq,
  inArray,
  readTemplateState,
  stampTemplateNames,
  VIEW_NAME_STAMP_KEY,
  views,
  workspaces,
} from "@synap/database";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";
import {
  INSTALLED_BY_PACKAGE_KEY,
  stampInstalledByPackage,
} from "../automations/server-metadata.js";
import { baseOperationalDefinition } from "../template-apply/base-defaults.js";
import {
  declaredBy,
  readExtensionContents,
  type Declared,
} from "./contents.js";

/** How far a row's creation may be from the extension's recorded install. */
export const LABEL_WINDOW_MS = 10 * 60 * 1000;

export interface LabelOutcome {
  /** Rows stamped by this run, by extension slug. */
  labelled: Array<{ slug: string; views: string[]; automations: string[] }>;
  /** Names that stay matched by name: not proved, so not stamped. */
  doubtful: number;
  /** Set when nothing could be labelled, and why. */
  skipped?: string;
}

const none = (skipped?: string): LabelOutcome => ({
  labelled: [],
  doubtful: 0,
  ...(skipped ? { skipped } : {}),
});

export async function labelUnlabelledRows(
  workspaceId: string,
  opts: {
    resolve?: (slug: string) => Promise<ResolvedWorkspaceTemplate | null>;
  } = {}
): Promise<LabelOutcome> {
  const resolve = opts.resolve ?? ((slug) => resolveWorkspaceTemplate(slug));
  const [space] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!space) return none();
  const state = readTemplateState(space.settings, {
    packageSlug: space.packageSlug,
  });
  const identity = state?.slug ?? null;
  const packs = (state?.packs ?? []).filter((p) => p.slug !== identity);
  if (packs.length === 0) return none();

  // Every template on the space, extensions switched off included: a name an
  // OFF extension also declares is not proved to be this one's.
  const declared = new Map<string, Declared>();
  for (const slug of [
    ...(identity ? [identity] : []),
    ...packs.map((p) => p.slug),
  ]) {
    const t = await resolve(slug);
    if (!t) return none(`"${slug}" cannot be read`);
    declared.set(slug, declaredBy(t));
  }
  const base = await resolve("base");
  const baseDeclared = base
    ? declaredBy({
        ...base,
        workspaceDefinition: baseOperationalDefinition(
          base
        ) as unknown as ResolvedWorkspaceTemplate["workspaceDefinition"],
      })
    : null;

  const out = none();
  for (const pack of packs) {
    const extension = declared.get(pack.slug)!;
    const others = [
      ...(baseDeclared ? [baseDeclared] : []),
      ...[...declared].filter(([s]) => s !== pack.slug).map(([, d]) => d),
    ];
    const { byName } = await readExtensionContents({
      workspaceId,
      slug: pack.slug,
      extension,
      others,
      claim: "owned",
    });
    const candidates = {
      views: byName.views.map((r) => r.id),
      automations: byName.automations.map((r) => r.id),
    };
    const installed =
      typeof pack.installedAt === "string" && pack.installedAt
        ? Date.parse(pack.installedAt)
        : Number.NaN;
    const total = candidates.views.length + candidates.automations.length;
    if (total === 0) continue;
    if (!Number.isFinite(installed)) {
      out.doubtful += total;
      continue;
    }
    const near = (at: Date | null) =>
      !!at && Math.abs(at.getTime() - installed) <= LABEL_WINDOW_MS;

    const viewRows = candidates.views.length
      ? await db
          .select({
            id: views.id,
            name: views.name,
            createdAt: views.createdAt,
            metadata: views.metadata,
          })
          .from(views)
          .where(
            and(
              eq(views.workspaceId, workspaceId),
              inArray(views.id, candidates.views)
            )
          )
      : [];
    const autoRows = candidates.automations.length
      ? await db
          .select({ id: automations.id, createdAt: automations.createdAt })
          .from(automations)
          .where(
            and(
              eq(automations.workspaceId, workspaceId),
              inArray(automations.id, candidates.automations)
            )
          )
      : [];

    const entry = {
      slug: pack.slug,
      views: [] as string[],
      automations: [] as string[],
    };
    for (const v of viewRows) {
      if (!near(v.createdAt)) continue;
      // Never over a stamp: the guard is in the write, not only in the read.
      const written = await db
        .update(views)
        .set({
          metadata: drizzleSql`COALESCE(${views.metadata}, '{}'::jsonb) || jsonb_build_object(${INSTALLED_BY_PACKAGE_KEY}::text, ${pack.slug}::text)`,
        })
        .where(
          and(
            eq(views.id, v.id),
            drizzleSql`NOT (COALESCE(${views.metadata}, '{}'::jsonb) ? ${INSTALLED_BY_PACKAGE_KEY})`
          )
        )
        .returning({ id: views.id });
      if (written.length === 0) continue;
      entry.views.push(v.id);
      const meta = (v.metadata ?? {}) as Record<string, unknown>;
      if (!meta[VIEW_NAME_STAMP_KEY])
        await stampTemplateNames(db, {
          unstamped: [{ what: "view", rowId: v.id, name: v.name }],
          unkeyed: [],
        });
    }
    for (const a of autoRows) {
      if (!near(a.createdAt)) continue;
      await stampInstalledByPackage(a.id, pack.slug);
      entry.automations.push(a.id);
    }
    out.doubtful += total - entry.views.length - entry.automations.length;
    if (entry.views.length + entry.automations.length > 0)
      out.labelled.push(entry);
  }
  return out;
}
