/**
 * Compose Overlay — the ONE door that layers an overlay package onto a base
 * workspace.
 * ==========================================================================
 *
 * Extracted from `workspace-materialization-service.ts` so that BOTH compose
 * call-sites drive the identical mechanics:
 *
 *   1. `materializeWorkspaceCore` — the TOP-LEVEL compose (the package being
 *      applied declares `compose: <base>`).
 *   2. `package-dependency-resolver` — the TRANSITIVE compose (a package
 *      `require`s a dependency template that ITSELF declares `compose: <base>`;
 *      that dependency must be layered onto its base, never materialized as a
 *      rogue standalone workspace).
 *
 * It lives in its own module rather than in the materialization service because
 * the resolver is imported BY that service — putting the primitive there would
 * make the two modules mutually importing. This module depends only on
 * `@synap/database` + the write-access util, so both can import it cleanly.
 *
 * The mechanics are deliberately tiny and total:
 *   - load the base row (gone → `ComposeBaseNotFoundError`),
 *   - write-gate it via `assertWorkspaceWrite` (defense in depth: the resolver
 *     already restricts compose targets to editor+ memberships), then
 *   - `reconcileWorkspaceFromDefinition({ mergeCapabilities: true })` — ADDITIVE
 *     layering, never a destructive overwrite, never a second workspace.
 */

import "./template-apply/write-template-document-body.js";
import {
  planItemMoves,
  withoutItemsElsewhere,
} from "./template-apply/template-item-moves.js";
import {
  mayBeOlder,
  OlderCatalogError,
  recordGiven,
  type SentBody,
} from "./template-apply/given-version.js";
import { isChosen, type FromCatalog } from "./template-apply/chosen-version.js";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import {
  db,
  eq,
  workspaces,
  eventRepository,
  readTemplateState,
  isPackOff,
  upsertPack,
  withPack,
  hasTemplateRecord,
  addTemplateGiven,
  templateItemKey,
  firstInstallMark,
  leaveOutDeletedTypes,
  leftOutItems,
  type LeftOutItems,
  sayLeftOut,
  reconcileWorkspaceFromDefinition,
  applyTemplateNames,
  overriddenKeys,
  HOME_OVERRIDE,
  isLabelsOnly,
  readLabels,
  type ReconcileReport,
  type TemplatePackEntry,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  refusalCodeInCause,
  type RefusalTrpcCode,
} from "../utils/trpc-cause-code.js";
import { ExtensionOffError } from "./extension-off.js";
import {
  applyDefinitionSeeds,
  definitionSeedEntities,
  seedKey,
  type DefinitionSeedEntity,
  type DefinitionSeedRelation,
  type DefinitionSeedResult,
} from "./definition-seeds.js";

/**
 * The compose report: the schema reconcile plus the overlay's SEEDS, adopted
 * onto the base by `(kind, title)` (W4b — before, an overlay install applied
 * schema only, so its seed entities never landed on any install door).
 */
export type ComposeReport = ReconcileReport & {
  seeds?: DefinitionSeedResult;
  /**
   * The explicit `--onto` slug became the target's template IDENTITY (an
   * unidentified target, or a re-attach of the same slug) — as opposed to an
   * overlay pack recorded in `installedPacks`. The version that identity is at
   * is the caller's to stamp, through `finishTemplateApply`.
   */
  identityStamped?: boolean;
  /** What a first install left out: its types were deleted on this pod. */
  leftOut?: LeftOutItems;
  /**
   * The overlay pack recorded in the target's `installedPacks` and the version
   * it is being applied at — NOT written to the ledger here (the entry keeps
   * its previous version, or none when new). The caller hands it to
   * `finishTemplateApply`, which records the version only once layer 2
   * converged. Absent when nothing was recorded as a pack.
   */
  pendingPack?: { slug: string; version: string };
  /**
   * The first time this package landed on the space: the caller gives its
   * names in the pod's language once layer 2 made its playbooks
   * (`giveFirstInstallNames`).
   */
  firstInstall?: true;
};

/**
 * The compose base workspace row was gone by the time we loaded it (a delete /
 * race between resolve and compose). Hub maps this to a 500 "Compose overlay
 * failed"; tRPC maps it to NOT_FOUND.
 */
export class ComposeBaseNotFoundError extends Error {
  constructor() {
    super("compose base workspace not found");
    this.name = "ComposeBaseNotFoundError";
  }
}

/**
 * The compose overlay itself failed — `assertWorkspaceWrite` or
 * `reconcileWorkspaceFromDefinition` threw. It keeps the original error as
 * its `cause`, so a refusal stays a refusal at every door: the write gate's
 * FORBIDDEN is `refusalCode` here (tRPC) and a 403 through the Hub's
 * cause-walking `httpStatusForTrpcError`; a re-sync that broke has no
 * refusal code and is a server fault (500).
 */
export class ComposeOverlayError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ComposeOverlayError";
  }

  /**
   * The tRPC code of a refusal in the cause chain, or null (a server fault) —
   * the same walk and code set the Hub maps to HTTP (`refusalCodeInCause`).
   */
  get refusalCode(): RefusalTrpcCode | null {
    return refusalCodeInCause(this.cause);
  }
}

type PackRecord = (packs: TemplatePackEntry[]) => TemplatePackEntry[];

export interface ComposeOntoBaseInput {
  /** The resolved base workspace to layer onto. */
  composeTargetWorkspaceId: string;
  userId: string;
  /** The OVERLAY's definition — layered additively onto the base. */
  definition: WorkspaceDefinitionInput;
  /**
   * Explicit install-onto-existing (`market attach --onto <ws>`) provenance.
   * Stamped as the workspace's template IDENTITY only when the target has none
   * yet (or already carries this same slug). A target that already has its OWN
   * identity keeps it — the package is recorded as an overlay pack instead.
   * Before this, `--onto` clobbered e.g. Foundation's `packageSlug` with
   * `business-model`, so Foundation stopped reconciling to foundation.yaml.
   */
  packageSlug?: string;
  // No `packageVersion`: the version an identity is at is stamped only by
  // `finishTemplateApply`, once the caller's layer 2 converged — the caller
  // gets it back as `MaterializeCoreResult.pendingVersionStamp`.
  /**
   * The overlay package's own identity — recorded in the target's
   * `settings.installedPacks` on EVERY compose (natural, transitive, or
   * `--onto`), so the boot reconcile can re-sync the pack and drift surfaces can
   * see it. Nothing wrote `installedPacks` server-side before, so a composed
   * pack could never reconcile nor show drift.
   */
  overlay?: { slug?: string; version?: string };
  /** `definition` was read from the catalog (`LayerOneInput.fromCatalog`). */
  fromCatalog?: FromCatalog;
  /** `definition` was sent to be applied (`givenFor`). */
  sent?: SentBody;
  /** See `ReconcileOptions.withinSpace`. */
  withinSpace?: boolean;
}

/**
 * The overlay definition with the base workspace's SHELL removed — what a pack
 * may layer onto a workspace that has its own template identity. The settings
 * step of `reconcileWorkspaceFromDefinition` overwrites `workspaceSubtype`
 * unconditionally (never `workspaceVisibility`: only a creation sets it) and a
 * `layoutConfig.primarySurface` REPLACES the live one; from an overlay each would rewrite the base's identity.
 * Profiles, views, links, sidebar items, capabilities stay additive. The Home
 * stays when the overlay OVERRIDES it (`overrides: [{ key: home }]`,
 * `template-overrides.ts`): it is then the overlay's to give
 * (`template-home.ts`). Pure.
 */
export function overlayDefinitionForIdentifiedBase(
  definition: WorkspaceDefinitionInput
): WorkspaceDefinitionInput {
  const {
    workspaceSubtype: _subtype,
    workspaceVisibility: _visibility,
    // What the space produces belongs to its own template, never an overlay.
    intent: _intent,
    ...rest
  } = definition as WorkspaceDefinitionInput & {
    workspaceSubtype?: unknown;
    workspaceVisibility?: unknown;
  };
  const layout = (rest as { layoutConfig?: Record<string, unknown> })
    .layoutConfig;
  const ownsHome = overriddenKeys(definition.overrides).includes(HOME_OVERRIDE);
  if (layout && "primarySurface" in layout && !ownsHome) {
    const { primarySurface: _primary, ...layoutRest } = layout;
    return {
      ...rest,
      layoutConfig: layoutRest,
    } as unknown as WorkspaceDefinitionInput;
  }
  return rest as WorkspaceDefinitionInput;
}

/**
 * Layer `definition` ADDITIVELY onto the base workspace. Throws
 * `ComposeBaseNotFoundError` / `ComposeOverlayError` (callers map to their own
 * status codes). An overlay that is switched OFF on this space is refused before
 * any write: the `ComposeOverlayError`'s cause is an `ExtensionOffError`. One
 * switched off while it was being layered on ends the same way, with what was
 * added put away.
 */
export async function composeOntoBaseWorkspace(
  input: ComposeOntoBaseInput
): Promise<ComposeReport> {
  const { composeTargetWorkspaceId, userId, definition } = input;

  const [baseWs] = await db
    .select({
      id: workspaces.id,
      ownerId: workspaces.ownerId,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, composeTargetWorkspaceId))
    .limit(1);
  if (!baseWs) throw new ComposeBaseNotFoundError();

  const baseState = readTemplateState(baseWs.settings, {
    packageSlug: baseWs.packageSlug,
  });
  const baseIdentity = baseState?.slug ?? null;
  // Stamp the explicit `--onto` slug as IDENTITY only on an unidentified target
  // (or a re-attach of the same slug). Otherwise it is an overlay pack.
  const stampIdentity =
    !!input.packageSlug &&
    (baseIdentity === null || baseIdentity === input.packageSlug);
  const overlaySlug = input.overlay?.slug ?? input.packageSlug;
  const recordPack = !!overlaySlug && overlaySlug !== baseIdentity;

  // Composed before, at a version: this is an update, not a first install.
  const landedBefore = stampIdentity
    ? baseIdentity !== null && !!baseState?.version
    : !!baseState?.packs?.some((p) => p.slug === overlaySlug && !!p.version);

  try {
    await assertWorkspaceWrite(db, userId, {
      workspaceId: baseWs.id,
      ownerId: baseWs.ownerId,
    });
    if (
      recordPack &&
      baseState?.packs?.some((p) => p.slug === overlaySlug && isPackOff(p))
    )
      throw new ExtensionOffError(overlaySlug!, baseWs.id);
    // A catalog that may be behind what it was given: said, and nothing written.
    const entry = baseState?.packs?.find((p) => p.slug === overlaySlug);
    const offered = input.overlay?.version;
    const chosen = isChosen(input.fromCatalog, offered);
    if (
      input.fromCatalog &&
      !chosen &&
      overlaySlug &&
      mayBeOlder({
        slug: overlaySlug,
        state: baseState,
        recordedVersion: stampIdentity ? baseState?.version : entry?.version,
        offered,
      })
    )
      throw new OlderCatalogError(overlaySlug, baseWs.id);
    // A view that still sits in another template waits for the person there.
    const { moves } = await planItemMoves({
      workspaceId: composeTargetWorkspaceId,
      packageSlug: overlaySlug,
      views: definition.views,
    });
    // The first time this package lands here brings all of it.
    const firstInstall = !(
      landedBefore || hasTemplateRecord(baseWs.settings, overlaySlug)
    );
    const here = withoutItemsElsewhere(definition, moves);
    // But a type a person deleted on this pod, and what shows it.
    const leftOut = firstInstall
      ? await leaveOutDeletedTypes(db, {
          definition: here,
          workspaceId: composeTargetWorkspaceId,
          userId,
        })
      : undefined;
    const applied = leftOut?.definition ?? here;
    // The names and Home it overrides, recorded on its pack entry so the
    // base's own updates leave them (`template-overrides.ts`).
    const overrides = overriddenKeys(definition.overrides);
    // Its labels, recorded the same way: the base's own updates and the other
    // layers then name its items in its words (`template-labels.ts`). `null`:
    // a version that dropped them takes them away.
    const labels = readLabels(definition.labels) ?? null;
    const labelsOnly = isLabelsOnly(definition);
    // Before the first write: one that stops half way is offered again. With no
    // version nothing records its end, so nothing records its start.
    const tracked = recordPack && !stampIdentity && !!input.overlay?.version;
    if (tracked)
      await upsertPack(
        db,
        composeTargetWorkspaceId,
        {
          slug: overlaySlug!,
          started: true,
          // The entry is born here: the mark is only taken by a new one.
          firstInstall: firstInstallMark(input.overlay),
          overrides,
          labels,
          labelsOnly,
        },
        { userId }
      );
    // A chosen version is only given once it is whole (`givenWhole`).
    if (overlaySlug && offered && !chosen)
      await recordGiven(composeTargetWorkspaceId, {
        slug: overlaySlug,
        version: offered,
        sent: input.sent,
      });
    const report = await reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId: composeTargetWorkspaceId,
      userId,
      definition:
        baseIdentity !== null && !stampIdentity
          ? overlayDefinitionForIdentifiedBase(applied)
          : applied,
      movedViewsChecked: true,
      mergeCapabilities: true,
      ...(stampIdentity ? { packageSlug: input.packageSlug } : {}),
      installedByPackage: overlaySlug,
      accepted: firstInstall ? "install" : "update",
      ...(input.withinSpace ? { withinSpace: true } : {}),
    });
    if (leftOut)
      await sayLeftOut(db, {
        report,
        leftOut,
        workspaceId: composeTargetWorkspaceId,
        packageSlug: overlaySlug,
      });
    // An overlay's first install gives the names it overrides, where the base's
    // name is still there; an update offers them (`readTemplateItems`). A name
    // the person gave, one other spaces would see, or one already taken stays
    // as it is: only what the update would tick for them (`suggested`).
    const renames = firstInstall
      ? (report.names ?? []).filter(
          (n) => n.outcome === "offered" && n.suggested
        )
      : [];
    if (renames.length > 0) await applyTemplateNames(db, renames, { userId });
    if (overlaySlug) {
      // The VERSION is not recorded here: layer 2 has not run. The entry
      // keeps its previous version (or none when new); the finisher records
      // `pendingPack.version` on convergence. Written under the template-state
      // writer's row lock, so a concurrent pack record is never lost.
      const records = recordPack && !stampIdentity;
      const anotherIsOff = (packs: TemplatePackEntry[] | undefined) =>
        !!packs?.some((p) => p.slug !== overlaySlug && isPackOff(p));
      // What this one declares and an extension that is off hides shows again,
      // in the transaction that records the pack.
      const handBack = async (record?: PackRecord) => {
        const { handBackToComposed } = await import("./extensions/switch.js");
        return handBackToComposed({
          workspaceId: composeTargetWorkspaceId,
          slug: overlaySlug,
          userId,
          definition,
          ...(record ? { record } : {}),
        });
      };
      let recorded: TemplatePackEntry[] | undefined;
      if (anotherIsOff(baseState?.packs)) {
        recorded = await handBack(
          records
            ? (packs) =>
                withPack(
                  packs,
                  {
                    slug: overlaySlug,
                    firstInstall: firstInstallMark(input.overlay),
                    overrides,
                    labels,
                    labelsOnly,
                  },
                  new Date().toISOString()
                )
            : undefined
        );
      } else if (records) {
        const written = await upsertPack(
          db,
          composeTargetWorkspaceId,
          {
            slug: overlaySlug,
            firstInstall: firstInstallMark(input.overlay),
            overrides,
            labels,
            labelsOnly,
          },
          { userId }
        );
        recorded = written?.packs;
        // One switched off while this compose was running.
        if (anotherIsOff(recorded)) recorded = await handBack();
      }
      // This one was: what was just added is put away with the rest of it, and
      // the compose ends as one of an extension that is off, so its processes
      // are not installed over the switch.
      if (
        records &&
        recorded?.some((p) => p.slug === overlaySlug && isPackOff(p))
      ) {
        const { keepComposedOff } = await import("./extensions/switch.js");
        if (
          await keepComposedOff({
            workspaceId: composeTargetWorkspaceId,
            slug: overlaySlug,
            userId,
            definition,
          })
        )
          throw new ExtensionOffError(overlaySlug, baseWs.id);
      }
    }
    // Seeds — adopt what the base already holds, create only what is missing.
    // Per-seed failures are collected (never thrown), like the other doors.
    const seedList = definitionSeedEntities(applied);
    const pendingPack =
      recordPack && !stampIdentity && input.overlay?.version
        ? { slug: overlaySlug!, version: input.overlay.version }
        : undefined;
    if (seedList.length === 0)
      return {
        ...report,
        identityStamped: stampIdentity,
        ...leftOutItems(leftOut),
        ...(pendingPack ? { pendingPack } : {}),
        ...(firstInstall ? { firstInstall: true as const } : {}),
      };
    // The pass weighed each one, unless this is the space's own template.
    const weighed = recordPack && !stampIdentity ? report.items : undefined;
    const seeds = await applyDefinitionSeeds({
      database: db,
      eventRepo: eventRepository,
      userId,
      workspaceId: composeTargetWorkspaceId,
      seeds: seedList,
      relations: (applied as { suggestedRelations?: DefinitionSeedRelation[] })
        .suggestedRelations,
      ...(weighed
        ? {
            mayCreate: (s: DefinitionSeedEntity) =>
              templateItemKey.seed(s) in weighed.added,
          }
        : {}),
    });
    if (weighed)
      await addTemplateGiven(db, {
        workspaceId: composeTargetWorkspaceId,
        packageSlug: overlaySlug!,
        // Only what is there: one that failed is tried again next time.
        keys: seedList
          .filter((s) => (s.refKey ?? seedKey(s)) in seeds.entityIds)
          .map((s) => templateItemKey.seed(s)),
        listed: false,
      });
    return {
      ...report,
      seeds,
      identityStamped: stampIdentity,
      ...leftOutItems(leftOut),
      ...(pendingPack ? { pendingPack } : {}),
      ...(firstInstall ? { firstInstall: true as const } : {}),
    };
  } catch (e) {
    throw new ComposeOverlayError((e as Error).message, { cause: e });
  }
}
