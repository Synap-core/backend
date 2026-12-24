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
 * A build that stamps every row it creates leaves proof of it: if a VIEW made
 * in the install window already carries this extension's label, that install
 * stamped its views, so an unlabelled one beside it is the person's (they made
 * "Grants board" a minute before installing). No view of that install is
 * labelled; the same rule holds apart for automations. One extension's rows
 * are written in ONE transaction, so a crash cannot leave half of them
 * unlabelled for good.
 *
 * Runs at every boot for every space, so it first reads whether the space has
 * ANY unlabelled view or automation made inside some extension's window, and
 * returns if not: the usual boot costs one small read.
 *
 * Fails closed: an empty or unreadable `installedAt` labels nothing for that
 * extension; a template on the space that cannot be resolved labels nothing in
 * the space (it may declare the same name, and its definition is unknown), and
 * so does the copy built into the image when the catalog did not answer.
 * An existing stamp is never overwritten (each write refuses a row that has
 * one), so a second run writes nothing.
 *
 * Writes only metadata keys and owes no event, like the stamp writers of the
 * install doors (`stampInstalledByPackage`, `stampTemplateNames`). Bounded to
 * one space. The caller logs a failure and goes on: it never fails a boot.
 */
import {
  and,
  automations,
  db,
  drizzleSql,
  eq,
  gte,
  inArray,
  lte,
  or,
  readTemplateState,
  VIEW_NAME_STAMP_KEY,
  views,
  workspaces,
} from "@synap/database";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";
import { INSTALLED_BY_PACKAGE_KEY } from "../automations/server-metadata.js";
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
  const resolve =
    opts.resolve ??
    ((slug) => resolveWorkspaceTemplate(slug, { atStart: true }));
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

  const windows = packs.flatMap((p) => {
    const t =
      typeof p.installedAt === "string" && p.installedAt
        ? Date.parse(p.installedAt)
        : Number.NaN;
    return Number.isFinite(t) ? [t] : [];
  });
  // The usual boot: nothing unlabelled was made near any install. One read.
  if (windows.length > 0) {
    const within = (
      col: typeof views.createdAt | typeof automations.createdAt
    ) =>
      or(
        ...windows.map((t) =>
          and(
            gte(col, new Date(t - LABEL_WINDOW_MS)),
            lte(col, new Date(t + LABEL_WINDOW_MS))
          )
        )
      );
    const unlabelled = (
      meta: typeof views.metadata | typeof automations.metadata
    ) =>
      drizzleSql`NOT (COALESCE(${meta}, '{}'::jsonb) ? ${INSTALLED_BY_PACKAGE_KEY})`;
    const [anyView] = await db
      .select({ id: views.id })
      .from(views)
      .where(
        and(
          eq(views.workspaceId, workspaceId),
          unlabelled(views.metadata),
          within(views.createdAt)
        )
      )
      .limit(1);
    const [anyAutomation] = anyView
      ? [undefined]
      : await db
          .select({ id: automations.id })
          .from(automations)
          .where(
            and(
              eq(automations.workspaceId, workspaceId),
              unlabelled(automations.metadata),
              within(automations.createdAt)
            )
          )
          .limit(1);
    if (!anyView && !anyAutomation) return none();
  } else return none();

  // Every template on the space, extensions switched off included: a name an
  // OFF extension also declares is not proved to be this one's. A template
  // that cannot be read may declare the same name: nothing is labelled.
  const declared = new Map<string, Declared>();
  for (const slug of [
    ...(identity ? [identity] : []),
    ...packs.map((p) => p.slug),
  ]) {
    const t = await resolve(slug);
    // The copy built into the image may be older than what the space was made
    // with (`start-left-as-is.ts`): a name it lacks proves nothing. Only a pod
    // the catalog never served has no better one.
    if (!t || (t.source === "bundle" && t.catalogReached !== false))
      return none(`"${slug}" cannot be read`);
    declared.set(slug, declaredBy(t));
  }
  const base = await resolve("base");
  if (!base) return none(`"base" cannot be read`);
  const baseDeclared = declaredBy({
    ...base,
    workspaceDefinition: baseOperationalDefinition(
      base
    ) as unknown as ResolvedWorkspaceTemplate["workspaceDefinition"],
  });

  const out = none();
  for (const pack of packs) {
    const extension = declared.get(pack.slug)!;
    const others = [
      baseDeclared,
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
    const inWindow = (
      col: typeof views.createdAt | typeof automations.createdAt
    ) =>
      and(
        gte(col, new Date(installed - LABEL_WINDOW_MS)),
        lte(col, new Date(installed + LABEL_WINDOW_MS))
      );
    // Evidence that this install stamped its rows: one of its own, made in the
    // window, already carries the label. Then an unlabelled one is not its.
    const stampedHere = async (kind: "views" | "automations") => {
      const table = kind === "views" ? views : automations;
      const [row] = await db
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.workspaceId, workspaceId),
            inWindow(table.createdAt),
            drizzleSql`${table.metadata}->>${INSTALLED_BY_PACKAGE_KEY}::text = ${pack.slug}::text`
          )
        )
        .limit(1);
      return !!row;
    };
    const [viewsStamped, automationsStamped] = await Promise.all([
      candidates.views.length ? stampedHere("views") : false,
      candidates.automations.length ? stampedHere("automations") : false,
    ]);

    const viewRows =
      candidates.views.length && !viewsStamped
        ? await db
            .select({
              id: views.id,
              name: views.name,
              createdAt: views.createdAt,
            })
            .from(views)
            .where(
              and(
                eq(views.workspaceId, workspaceId),
                inArray(views.id, candidates.views)
              )
            )
        : [];
    const autoRows =
      candidates.automations.length && !automationsStamped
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
      views: viewRows.filter((v) => near(v.createdAt)),
      automations: autoRows.filter((a) => near(a.createdAt)),
    };
    // One extension's rows, one transaction. Each write refuses a row that
    // holds a label by then, so an existing one is never overwritten.
    const written = { views: [] as string[], automations: [] as string[] };
    if (entry.views.length + entry.automations.length > 0)
      await db.transaction(async (tx) => {
        for (const v of entry.views) {
          const done = await tx
            .update(views)
            .set({
              metadata: drizzleSql`COALESCE(${views.metadata}, '{}'::jsonb) || jsonb_build_object(${INSTALLED_BY_PACKAGE_KEY}::text, ${pack.slug}::text) || CASE WHEN COALESCE(${views.metadata}, '{}'::jsonb) ? ${VIEW_NAME_STAMP_KEY} THEN '{}'::jsonb ELSE jsonb_build_object(${VIEW_NAME_STAMP_KEY}::text, ${views.name}) END`,
            })
            .where(
              and(
                eq(views.id, v.id),
                drizzleSql`NOT (COALESCE(${views.metadata}, '{}'::jsonb) ? ${INSTALLED_BY_PACKAGE_KEY})`
              )
            )
            .returning({ id: views.id });
          if (done.length > 0) written.views.push(v.id);
        }
        for (const a of entry.automations) {
          const done = await tx
            .update(automations)
            .set({
              metadata: drizzleSql`COALESCE(${automations.metadata}, '{}'::jsonb) || jsonb_build_object(${INSTALLED_BY_PACKAGE_KEY}::text, ${pack.slug}::text)`,
            })
            .where(
              and(
                eq(automations.id, a.id),
                drizzleSql`NOT (COALESCE(${automations.metadata}, '{}'::jsonb) ? ${INSTALLED_BY_PACKAGE_KEY})`
              )
            )
            .returning({ id: automations.id });
          if (done.length > 0) written.automations.push(a.id);
        }
      });
    out.doubtful += total - written.views.length - written.automations.length;
    if (written.views.length + written.automations.length > 0)
      out.labelled.push({ slug: pack.slug, ...written });
  }
  return out;
}
