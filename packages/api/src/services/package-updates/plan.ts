/**
 * THE update plan: "what would updating installed package X do, field by
 * field". The one service behind every update reader (pod admin's Updates tab
 * and Review page, the CLI, agents through Hub REST) and behind the apply.
 *
 * ONE COMPARATOR (backend-rules invariant 1). Each installed row is resolved
 * by the reconcile's own resolver (`resolveInstalledRow`) and compared by the
 * reconcile's own merge (`threeWayMergeFields`). A field the plan calls
 * `updates` is exactly a field the reconcile applies, which the parity test
 * pins (`plan.parity.pglite.test.ts`). Nothing here compares values itself:
 * the states are read off the merge's `applied` / `conflicted` / `ownerOwned`.
 *
 * Text fields both sides changed get a line-level 3-way merge
 * (`mergeText3`, `@synap-core/markdown-core`), offered only when the two edits
 * do not overlap (D2).
 *
 * Which packages have an update is NOT decided here: it is the one
 * derivation `listInstalledPackages` (`standing.ts`, rule `packageHasUpdate`),
 * for every installed kind. This module plans what an update does: field by
 * field for a view/skill/automation package (`comparedBy: "field"`), as a
 * whole for a space's template or a capability (`comparedBy: "package"`: no
 * field rows; a space's changes to existing records are listed for consent).
 */

import { RENDERER_BUNDLE_KIND } from "@synap-core/types/renderables";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { mergeText3 } from "@synap-core/markdown-core";
import {
  sql,
  pendingTemplateDataChanges,
  type TemplateDataChange,
} from "@synap/database";
import {
  countPackageFields,
  derivePackageUpdateNeeds,
  deriveWholePackageNeeds,
  packageUpdateComparedBy,
  packageUpdateReviewPath,
  type PackageDataChange,
  type PackageFieldState,
  type PackageUpdateChoiceName,
  type PackageUpdateField,
  type PackageUpdatePlan,
  type PackageUpdateList,
  type PackageUpdateSummary,
  type PackageUpdateWaitsFor,
} from "@synap-core/types/package-updates";
import { resolvePackageFieldLabel } from "@synap-core/types/vocabulary";

import { askedOf, readSkillReach, skillReachChoice } from "./skill-reach.js";
import { spacesToName } from "./space-template-choice.js";

import {
  threeWayMergeFields,
  type ThreeWayMergeResult,
} from "../capabilities/market-source.js";
import { setupAccounts } from "../capabilities/pack-needs-setup.js";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import {
  loadInstalledStandaloneRows,
  mayWriteStandaloneRow,
  resolveInstalledRow,
  type InstalledStandaloneRow,
  type ResolvedStandaloneRow,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import {
  isAcceptable,
  listInstalledPackages,
  toStanding,
  type InstalledPackage,
} from "./standing.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import {
  presentOwners,
  presentPeople,
  spacesWritableBy,
  waitsForOf,
} from "./space-writers.js";
import { readHalves } from "./update-halves.js";
import {
  itemChoices,
  ownItems,
  readSpaceTemplateItems,
} from "../template-apply/template-items.js";
import { spaceUpdatePreviewRows } from "./space-update-preview-rows.js";
import { readRendererBundleUpdateNotes } from "../renderers/renderer-bundle-updates.js";
import {
  lookupCatalogEntry,
  resolveCatalogDefinition,
} from "../capabilities/marketplace-install.js";
import { capabilityUpdateActions } from "./capability-actions.js";

const logger = createLogger({ module: "package-update-plan" });

/** One resolved row, compared. */
export interface PlannedRow {
  resolved: ResolvedStandaloneRow;
  merge: ThreeWayMergeResult;
  fields: PackageUpdateField[];
  /** Keyed `<rowId>:<field>`. */
  recommended: Record<string, PackageUpdateChoiceName>;
}

/** Compare one resolved row: the merge, each field's state, the merges. */
export function planRow(resolved: ResolvedStandaloneRow): PlannedRow {
  const { live, desired, source } = resolved;
  const base = source.baseline;
  const merge = threeWayMergeFields(live, base, desired);
  const applied = new Set(merge.applied);
  const conflicted = new Set(merge.conflicted);
  const ownerOwned = new Set(merge.ownerOwned);
  const rowId = resolved.row.id as string;
  const fields: PackageUpdateField[] = [];
  const recommended: Record<string, PackageUpdateChoiceName> = {};

  // The fields the catalog provides; one it dropped is left on the row and
  // never compared again (prune OFF), so it has no state to show.
  for (const key of Object.keys(desired)) {
    const state: PackageFieldState = applied.has(key)
      ? "updates"
      : conflicted.has(key)
        ? "both"
        : ownerOwned.has(key)
          ? "yours"
          : "same";
    const field: PackageUpdateField = {
      key,
      label: resolvePackageFieldLabel(key),
      state,
      base: base[key] ?? null,
      desired: desired[key] ?? null,
      live: live[key] ?? null,
      ...(state === "yours" && source.saidNo?.includes(key)
        ? { saidNo: true as const }
        : {}),
    };
    if (
      state === "both" &&
      typeof base[key] === "string" &&
      typeof live[key] === "string" &&
      typeof desired[key] === "string"
    ) {
      const m = mergeText3(
        base[key] as string,
        live[key] as string,
        desired[key] as string
      );
      field.merged = m.merged;
      field.overlap = m.conflicts.length > 0;
      if (m.merged !== null) {
        // The pod's edit is already inside the catalog's text: taking the
        // catalog's loses nothing. Otherwise the merge keeps both edits.
        recommended[`${rowId}:${key}`] =
          m.merged === desired[key] ? "catalog" : "combine";
      }
    }
    fields.push(field);
  }
  return { resolved, merge, fields, recommended };
}

/** Resolve a row, or throw why its catalog cannot be read (never "empty"). */
async function resolveOrThrow(
  installed: InstalledStandaloneRow
): Promise<ResolvedStandaloneRow> {
  const r = await resolveInstalledRow(installed);
  if (!r.ok) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Cannot compare "${installed.source.packageSlug}" with the catalog: ${r.reason}`,
    });
  }
  return r.resolved;
}

/**
 * The rows this person may answer for, and the others: in a private space, or
 * another person's own. Of those only their number is told. Nobody named = the
 * pod's own read.
 */
async function rowsOf(
  rows: readonly InstalledStandaloneRow[],
  viewer: UpdateViewer | undefined
): Promise<{
  theirs: InstalledStandaloneRow[];
  others: InstalledStandaloneRow[];
}> {
  const theirs: InstalledStandaloneRow[] = [];
  const others: InstalledStandaloneRow[] = [];
  for (const row of rows)
    (!viewer ||
    // An agent's program has no owner but the pod: its admins'.
    (!(viewer.own && !row.adapter.assertMayWrite) &&
      (await mayWriteStandaloneRow(row, viewer.userId)))
      ? theirs
      : others
    ).push(row);
  return { theirs, others };
}

/** Whose it is when no pod admin may write it, if they are still here. */
async function peopleOf(row: InstalledStandaloneRow): Promise<string[]> {
  const spaceId = row.row.workspaceId as string | null | undefined;
  const people = spaceId
    ? ((await presentOwners([spaceId])).get(spaceId) ?? [])
    : await presentPeople([await row.adapter.creatorOf(row.row)]);
  const out: string[] = [];
  for (const id of people)
    if (await mayWriteStandaloneRow(row, id)) out.push(id);
  return out;
}

/** Does it still ask its own person something? One not readable asks nothing. */
async function rowWaits(row: InstalledStandaloneRow): Promise<boolean> {
  try {
    const { fields } = planRow(await resolveOrThrow(row));
    return derivePackageUpdateNeeds(countPackageFields(fields)) !== "nothing";
  } catch (err) {
    logger.warn(
      { err, slug: row.source.packageSlug },
      "an update could not be compared"
    );
    return false;
  }
}

const howManyWait = async (rows: readonly InstalledStandaloneRow[]) =>
  (await Promise.all(rows.map(rowWaits))).filter(Boolean).length;

/** One package as this person sees it, or null when none of it is theirs. */
async function packageOf(
  p: InstalledPackage,
  viewer: UpdateViewer | undefined
): Promise<{
  seen: InstalledPackage | null;
  others: InstalledStandaloneRow[];
}> {
  if (p.rows.length === 0) return { seen: viewer?.own ? null : p, others: [] };
  const { theirs, others } = await rowsOf(p.rows, viewer);
  if (others.length === 0) return { seen: p, others };
  const [first] = theirs;
  if (!first) return { seen: null, others };
  const behind = theirs.find(
    (r) => r.source.packageVersion !== p.latestVersion
  );
  return {
    seen: {
      ...p,
      rows: theirs,
      // Without a catalog name it is named after a row: one of theirs.
      name: others.some((r) => r.row.name === p.name)
        ? ((first.row.name as string) ?? p.slug)
        : p.name,
      installedVersion: (behind ?? first).source.packageVersion,
      hasUpdate: p.hasUpdate && !!behind,
    },
    others,
  };
}

/**
 * Every installed row of one package `userId` may write, compared. Throws
 * NOT_FOUND when there is none.
 */
export async function planPackageRows(
  slug: string,
  viewer?: UpdateViewer
): Promise<PlannedRow[]> {
  const all = await loadInstalledStandaloneRows({ packageSlugs: [slug] });
  const { theirs: installed } = await rowsOf(all, viewer);
  if (all.length > 0 && installed.length === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "What this update changes is in a private space, or somebody's own: it is not yours to update.",
    });
  }
  if (installed.length === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Nothing installed on this pod comes from the package "${slug}".`,
    });
  }
  const planned: PlannedRow[] = [];
  for (const row of installed) planned.push(planRow(await resolveOrThrow(row)));
  return planned;
}

function summaryHead(planned: PlannedRow[]) {
  const first = planned[0]!.resolved;
  return {
    slug: first.source.packageSlug,
    kind: first.adapter.catalogKind as string,
    name: first.catalogName,
    installedVersion: first.source.packageVersion,
    latestVersion: first.catalogVersion,
  };
}

/**
 * The person the plan is drawn for. A pod admin updates every space, and is not
 * in every one: of a space they cannot read, no name and no content is told.
 * They are told what THEY may move. Absent = the pod's own read, shown to nobody.
 */
export interface UpdateViewer {
  userId: string;
  /**
   * Not a pod admin: only the views, skills and automations this person may
   * write themselves, in a space of theirs or their own. No space's template,
   * no capability, no agent program, and nothing of what others have.
   */
  own?: true;
}
type Readable = (workspaceId: string) => boolean;
const PRIVATE_SPACE = "A space you are not in";

export async function readableBy(
  viewer: UpdateViewer | undefined
): Promise<Readable> {
  if (!viewer) return () => true;
  const { getUserWorkspaceIds } =
    await import("../../utils/workspace-membership.js");
  const ids = new Set(await getUserWorkspaceIds(viewer.userId));
  return (id) => ids.has(id);
}

/** No pod admin may accept it, in any space it waits in (`waitsForOf`). */
function waitsForIn(
  p: InstalledPackage,
  who: ReadonlyMap<string, PackageUpdateWaitsFor>
): { waitsFor?: PackageUpdateWaitsFor } {
  // Synap's own defaults are a pod admin's, on every space.
  if (p.kind !== "workspace" || p.slug === BASE_DEFAULTS_SLUG) return {};
  const each = p.workspaceIds.map((id) => who.get(id));
  if (each.length === 0 || each.includes(undefined)) return {};
  return { waitsFor: each.includes("owner") ? "owner" : "nobody" };
}

/** Every space it waits in was answered by its owner. */
async function ownersAnswered(p: InstalledPackage): Promise<boolean> {
  for (const id of p.workspaceIds)
    if (!(await readHalves(id, p.slug, p.latestVersion ?? "")).owner)
      return false;
  return true;
}

const nameFor = (p: InstalledPackage, readable: Readable): string =>
  p.namedBy && !readable(p.namedBy.workspaceId) ? p.namedBy.otherwise : p.name;

/** The full plan of one package: every row, every field, with values. */
export async function getPackageUpdatePlan(
  slug: string,
  viewer?: UpdateViewer
): Promise<PackageUpdatePlan> {
  const installed = await loadInstalledStandaloneRows({ packageSlugs: [slug] });
  if (installed.length === 0 && !viewer?.own) {
    const whole = (await listInstalledPackages()).find(
      (p) => p.slug === slug && packageUpdateComparedBy(p.kind) === "package"
    );
    if (whole)
      return {
        ...(await wholePackagePlan(
          whole,
          await readableBy(viewer),
          viewer?.userId
        )),
        ...waitsForIn(whole, await waitsForOf(whole.workspaceIds)),
      };
  }
  const planned = await planPackageRows(slug, viewer);
  const others = viewer?.own
    ? 0
    : await howManyWait((await rowsOf(installed, viewer)).others);
  const fields = planned.flatMap((p) => p.fields);
  const counts = countPackageFields(fields);
  const recommended = Object.assign({}, ...planned.map((p) => p.recommended));
  return {
    ...summaryHead(planned),
    comparedBy: "field",
    rows: planned.map((p) => ({
      rowKind: p.resolved.adapter.kind,
      rowId: p.resolved.row.id as string,
      name: (p.resolved.row.name as string) ?? "",
      fields: p.fields,
    })),
    ...(Object.keys(recommended).length > 0 ? { recommended } : {}),
    ...(others > 0 ? { waitingForOthers: others } : {}),
    counts,
    needs: derivePackageUpdateNeeds(counts),
  };
}

const NO_FIELDS: Record<PackageFieldState, number> = {
  updates: 0,
  yours: 0,
  both: 0,
  same: 0,
};

/**
 * The changes to existing records a space's template update waits on: the
 * conversion manifest's pending ops that touch the template's profiles, each
 * counted by the engine's own dry run (`pendingTemplateDataChanges`, what
 * `POST /packages/apply` asks consent for). Throws when they cannot be read:
 * never "no changes" for a read that failed.
 */
export async function pendingSpaceDataChanges(
  slug: string
): Promise<TemplateDataChange[]> {
  const resolved = await resolveWorkspaceTemplate(slug);
  const definition = resolved?.packageDefinition as
    { profiles?: unknown } | undefined;
  const profileSlugs = (
    (definition?.profiles ?? []) as Array<{ slug?: unknown }>
  )
    .map((p) => p.slug)
    .filter((s): s is string => typeof s === "string" && s.length > 0);
  return pendingTemplateDataChanges(sql, profileSlugs);
}

/** The same changes, as the plan shows them to a person. */
export async function spaceDataChanges(
  slug: string
): Promise<PackageDataChange[]> {
  return (await pendingSpaceDataChanges(slug)).map((c) => ({
    id: c.opKey,
    sentence: c.description,
    affected: c.affected,
    destructive: c.destructive,
    ...(c.preview ? { preview: c.preview } : {}),
  }));
}

/** The preview's rows the page draws as tick boxes instead. */
const CHOICE_ROWS = new Set(
  ["names", "leftForThem", "itemsMoved", "itemsArchivable"].map(
    (p) => `updatePreview.${p}`
  )
);

/**
 * What the update changes on each space holding it, read as the person who
 * asks (what they may move), else the space's owner,
 * by the preview an agent's request carries (`previewSpaceTemplateUpdate`),
 * so a person and an agent's reviewer read the same lines.
 */
async function spaceChanges(
  p: InstalledPackage,
  hasDataChanges: boolean,
  readable: Readable,
  readerId: string | undefined,
  /** Read for the space's owner: what it leaves for a pod admin goes here. */
  forAdmin?: string[]
): Promise<NonNullable<PackageUpdatePlan["spaces"]>> {
  if (p.workspaceIds.length === 0 || !p.latestVersion) return [];
  const { db, inArray, workspaces } = await import("@synap/database");
  const { previewSpaceTemplateUpdate } =
    await import("./space-update-preview.js");
  const resolved = await resolveWorkspaceTemplate(p.slug);
  const spaces = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      ownerId: workspaces.ownerId,
    })
    .from(workspaces)
    .where(inArray(workspaces.id, p.workspaceIds));
  const out: NonNullable<PackageUpdatePlan["spaces"]> = [];
  for (const ws of spaces) {
    if (!readable(ws.id)) {
      out.push({
        workspaceId: ws.id,
        name: PRIVATE_SPACE,
        // Nothing to tick here. An empty list, not none: none would say its
        // boxes could not be read.
        choices: [],
        changes: [
          {
            path: "updatePreview.private",
            label: "What changes here",
            operation: "update",
            after:
              "Not shown: you are not in this space. What its people changed or removed is kept.",
            valueType: "string",
          },
        ],
      });
      continue;
    }
    const preview = await previewSpaceTemplateUpdate({
      userId: readerId ?? ws.ownerId,
      workspaceId: ws.id,
      slug: p.slug,
      installedVersion: p.installedVersion,
      targetVersion: p.latestVersion,
      body: (resolved?.packageDefinition ?? {}) as unknown as Record<
        string,
        unknown
      >,
      withinSpace: !!forAdmin,
    });
    forAdmin?.push(...(preview.forAdmin ?? []));
    const rows = spaceUpdatePreviewRows(preview);
    // Not read is not "none": then the page says so, sends no box of it, and
    // the update stays offered.
    const choices = await (
      p.slug === BASE_DEFAULTS_SLUG // they name nothing a space holds
        ? Promise.resolve([])
        : readSpaceTemplateItems(p.slug, ws.id, readerId ?? ws.ownerId).then(
            async ({ items }) =>
              itemChoices(
                forAdmin
                  ? (await ownItems(items, ws.id, readerId ?? ws.ownerId)).items
                  : items
              )
          )
    ).catch((err: unknown) => {
      logger.warn(
        { err, slug: p.slug, workspaceId: ws.id },
        "package updates: what the person may rename could not be read"
      );
      return undefined;
    });
    const waits = preview.changes?.requirementsAdded;
    const labels = preview.changes?.labelsChanged;
    out.push({
      workspaceId: ws.id,
      name: ws.name,
      ...(choices ? { choices } : {}),
      // The same lines as data, for a page that says them in its own words.
      ...(waits?.length ? { waits } : {}),
      ...(labels?.length ? { labels } : {}),
      changes: (rows ?? []).filter(
        (r) =>
          // Drawn as tick boxes (`choices`).
          !(choices && CHOICE_ROWS.has(r.path)) &&
          // The page shows the versions, and the changes to records, itself.
          r.path !== "updatePreview.version" &&
          !(hasDataChanges && r.path === "updatePreview.records")
      ),
    });
  }
  return out;
}

/**
 * A whole-package update: its versions, what it changes, its data changes.
 * `readerId`: the person asking, who is told what THEY may move. `forOwner`:
 * read for the owner of its one space, with what waits for a pod admin beside
 * it (`owner-update.ts`).
 */
export async function wholePackagePlan(
  p: InstalledPackage,
  readable: Readable,
  readerId: string | undefined,
  forOwner?: { forAdmin: string[] }
): Promise<PackageUpdatePlan> {
  if (!isAcceptable(p)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        (p.off || p.hasUpdate === false) && p.reason
          ? `"${p.slug}": ${p.reason}`
          : p.hasUpdate === false
            ? `"${p.slug}" is up to date: no update waits for it.`
            : `Cannot compare "${p.slug}" with the catalog: ${p.reason ?? "unknown reason"}`,
    });
  }
  // Records of every space: never the owner of one's to agree to.
  const items =
    p.kind === "workspace" && !forOwner ? await spaceDataChanges(p.slug) : [];
  const forAdmin = forOwner ? [...forOwner.forAdmin] : undefined;
  const spaces =
    p.kind === "workspace"
      ? await spaceChanges(p, items.length > 0, readable, readerId, forAdmin)
      : [];
  // A renderer bundle's release notes: what the newest version brings.
  const notes =
    p.kind === "renderer-bundle"
      ? await readRendererBundleUpdateNotes(p.slug)
      : [];
  const consentable = items.filter((c) => !c.destructive).length;
  const actions =
    p.kind === "capability" ? await capabilityActions(p) : undefined;
  // Not read is not "none": then the page has no box and sends no list.
  const choices =
    p.kind === "capability"
      ? await readSkillReach([{ slug: p.slug, containerIds: p.containerIds }])
          .then(async (reach) =>
            // With no reader it is the pod's own look: every line.
            (readerId ? await askedOf(reach, readerId) : reach).map(
              skillReachChoice
            )
          )
          .catch((err: unknown) => {
            logger.warn(
              { err, slug: p.slug },
              "package updates: who may use its skills could not be compared"
            );
            return undefined;
          })
      : undefined;
  const waiting = (p.setupIn ?? []).filter(
    (s) => p.workspaceIds.includes(s.workspaceId) && readable(s.workspaceId)
  );
  const needs = waiting.flatMap((s) => s.needs);
  const setup = readerId
    ? await setupAccounts(
        waiting.flatMap(({ workspaceId, accounts }) =>
          accounts.map((a) => ({ ...a, workspaceId }))
        ),
        readerId
      )
    : [];
  return {
    slug: p.slug,
    kind: p.kind,
    comparedBy: "package",
    name: nameFor(p, readable),
    installedVersion: p.installedVersion,
    latestVersion: p.latestVersion,
    ...(notes.length > 0 ? { notes } : {}),
    ...(actions ? { actions } : {}),
    ...(choices ? { choices } : {}),
    ...(p.kind === "workspace" ? { spaces } : {}),
    ...(p.unfinished && p.reason ? { unfinished: p.reason } : {}),
    ...(needs.length > 0 ? { waitsForSetup: [...new Set(needs)] } : {}),
    ...(setup.length > 0 ? { setup } : {}),
    ...(forAdmin ? { forAdmin: [...new Set(forAdmin)] } : {}),
    rows: [],
    ...(items.length > 0
      ? {
          dataChanges: {
            count: items.length,
            items,
            needsPodAdmin: items.some((c) => c.destructive),
          },
        }
      : {}),
    counts: { ...NO_FIELDS },
    needs: deriveWholePackageNeeds(consentable),
  };
}

/**
 * A capability update said as actions, against the catalog's definition the
 * update applies. A failed read is said as `unread` with its reason: the plan
 * still opens, and never says "nothing changes" for what it could not read.
 */
async function capabilityActions(
  p: InstalledPackage
): Promise<NonNullable<PackageUpdatePlan["actions"]>> {
  try {
    const entry = await lookupCatalogEntry("capability", p.slug);
    const definition = await resolveCatalogDefinition(
      "capability",
      p.slug,
      entry
    );
    if (!definition)
      return {
        state: "unread",
        reason: "The catalog has no definition of this version right now.",
      };
    return {
      state: "read",
      ...(await capabilityUpdateActions(p.containerIds, definition)),
    };
  } catch (err) {
    return {
      state: "unread",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * What waits for a pod admin's yes beside spaces: the rows the Updates page
 * lists of it. One the pod cannot compare now is on the page's own list, and
 * is no question; a renderer updates by itself. `answerers`: which of
 * `admins` may answer it, and for an item none of them may, the owner of its
 * space or the person whose own it is.
 */
export async function packagesWaiting(
  admins: readonly string[]
): Promise<Array<InstalledPackage & { answerers: string[] }>> {
  const out: Array<InstalledPackage & { answerers: string[] }> = [];
  for (const p of await listInstalledPackages()) {
    if (p.hasUpdate !== true || !p.latestVersion) continue;
    if (p.kind === "workspace" || p.kind === RENDERER_BUNDLE_KIND) continue;
    if (packageUpdateComparedBy(p.kind) === "package") {
      out.push({ ...p, answerers: [...admins] });
      continue;
    }
    const waiting: InstalledStandaloneRow[] = [];
    for (const row of p.rows) if (await rowWaits(row)) waiting.push(row);
    const answerers = new Set<string>();
    for (const row of waiting) {
      const able: string[] = [];
      for (const userId of admins)
        if (await mayWriteStandaloneRow(row, userId)) able.push(userId);
      for (const id of able.length > 0 ? able : await peopleOf(row))
        answerers.add(id);
    }
    if (answerers.size > 0) out.push({ ...p, answerers: [...answerers] });
  }
  return out;
}

/**
 * Every installed package with an update, read off the one derivation
 * (`listInstalledPackages`), with what each needs from a person. A
 * view/skill/automation package is compared field by field here (one
 * definition fetch per package, only for those with an update); a space or a
 * capability is updated as a whole.
 *
 * `unreadable` names every package that could not be compared (no catalog
 * copy, no version stamp, a catalog read that failed) with the reason: the
 * list never reads "nothing waiting" for what it could not compare.
 * `installed` carries every package's verdict, for readers that list the
 * up-to-date ones too (the CLI). A failed read of what is installed throws.
 */
export async function listPackageUpdates(
  viewer?: UpdateViewer
): Promise<PackageUpdateList> {
  const readable = await readableBy(viewer);
  const packages: InstalledPackage[] = [];
  let others = 0;
  for (const p of await listInstalledPackages()) {
    const of = await packageOf(p, viewer);
    if (p.hasUpdate && !viewer?.own) others += await howManyWait(of.others);
    if (of.seen)
      packages.push({ ...of.seen, name: nameFor(of.seen, readable) });
  }
  const who = await waitsForOf([
    ...new Set(
      packages.filter((p) => p.hasUpdate).flatMap((p) => p.workspaceIds)
    ),
  ]);
  const updates: PackageUpdateSummary[] = [];
  const unreadable: PackageUpdateList["unreadable"] = [];

  for (const p of packages) {
    if (p.hasUpdate === null) {
      unreadable.push({
        slug: p.slug,
        kind: p.kind,
        name: p.name,
        reason: p.reason ?? "unknown reason",
      });
      continue;
    }
    if (!p.hasUpdate) continue;
    // Its owner answered: what is left is listed as the pod's part.
    if (waitsForIn(p, who).waitsFor === "owner" && (await ownersAnswered(p)))
      continue;
    try {
      if (packageUpdateComparedBy(p.kind) === "package") {
        const dataChanges =
          p.kind === "workspace"
            ? (await spaceDataChanges(p.slug)).filter((c) => !c.destructive)
                .length
            : 0;
        updates.push({
          slug: p.slug,
          kind: p.kind,
          comparedBy: "package",
          name: p.name,
          installedVersion: p.installedVersion,
          latestVersion: p.latestVersion,
          counts: { ...NO_FIELDS },
          dataChanges,
          needs: deriveWholePackageNeeds(dataChanges),
          ...waitsForIn(p, who),
          reviewUrl: packageUpdateReviewPath(p.slug),
        });
        continue;
      }
      const planned: PlannedRow[] = [];
      for (const row of p.rows)
        planned.push(planRow(await resolveOrThrow(row)));
      const counts = countPackageFields(planned.flatMap((r) => r.fields));
      updates.push({
        ...summaryHead(planned),
        comparedBy: "field",
        counts,
        dataChanges: 0,
        needs: derivePackageUpdateNeeds(counts),
        reviewUrl: packageUpdateReviewPath(p.slug),
      });
    } catch (err) {
      unreadable.push({
        slug: p.slug,
        kind: p.kind,
        name: p.name,
        reason: err instanceof Error ? err.message : "unknown error",
      });
    }
  }
  // Each space by its name, for who may finish it.
  const waiting =
    viewer && !viewer.own
      ? packages.flatMap((p) =>
          (p.setupIn ?? []).map(({ workspaceId, name, needs }) => ({
            workspaceId,
            name,
            needs,
            slug: p.slug,
          }))
        )
      : [];
  const theirs = await spacesWritableBy(
    viewer ? [viewer.userId] : [],
    waiting.map((s) => s.workspaceId)
  );
  const forSetup = waiting.filter((s) => theirs.has(s.workspaceId));
  // A person is asked; the pod's own read has nobody to ask.
  const toName = viewer && !viewer.own ? await spacesToName(readable) : [];
  const { partsForAdmins } = await import("./admin-part.js");
  return {
    updates,
    parts: viewer?.own ? [] : await partsForAdmins(viewer?.userId),
    ...(others > 0 ? { waitingForOthers: others } : {}),
    unreadable,
    ...(toName.length > 0 ? { spacesToName: toName } : {}),
    ...(forSetup.length > 0 ? { spacesToSetUp: forSetup } : {}),
    installed: packages.map(toStanding),
  };
}
