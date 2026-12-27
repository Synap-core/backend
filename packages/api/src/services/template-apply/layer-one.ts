/**
 * Layer one of a template apply: find the space (`resolveTarget`), decide
 * (`planTemplateApply`), then build or re-sync its structure — profiles,
 * views, bento, links — under the per-(user, key) advisory lock. Never layer 2
 * and never the stamp: the version comes back as `pendingVersionStamp` for the
 * ONE finisher (`finishTemplateApply`), which stamps it only once layer 2
 * converged.
 *
 * `applyTemplate` runs it for every standalone (non-compose) apply, and the
 * dependency resolver for each workspace dependency — so every path decides
 * "create / resume / re-sync / skip" with the same lookup and the same plan.
 */
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import { TRPCError } from "@trpc/server";
import {
  createWorkspaceFromDefinition,
  hasTemplateRecord,
  leaveOutDeletedTypes,
  leftOutItems,
  type LeftOutItems,
  recordTemplateGiven,
  sayLeftOut,
  type LeftOutOfInstall,
  reconcileWorkspaceFromDefinition,
  writeTemplateState,
  db,
  drizzleSql,
  workspaces,
  eq,
  readTemplateState,
  withAdvisoryLock,
  type ReconcileReport,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { getBoss } from "@synap/jobs";
import { createLogger } from "@synap-core/core";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";
import {
  reopenFailedLayerTwo,
  takeTemplateIdentity,
} from "../template-apply-finisher.js";
import { resolveDependencyProfiles } from "../dependency-profiles.js";
import { applyDeclaredStartPage } from "../workspace-start-page.js";
import { reconcileBaseDefaults } from "./base-defaults.js";
import { planItemMoves, withoutItemsElsewhere } from "./template-item-moves.js";
import {
  planTemplateApply,
  FIRST_INSTALL_FAILED_STEP,
  isFirstInstall,
  RESYNC_FAILED_STEP,
  type TemplateApplyAction,
} from "./plan.js";
import { resolveTarget } from "./resolve-target.js";
import {
  catalogVersionNow,
  mayBeOlder,
  OlderCatalogError,
  recordGiven,
} from "./given-version.js";
import { isChosen, type FromCatalog } from "./chosen-version.js";

const logger = createLogger({ module: "template-apply/layer-one" });

export interface LayerOneInput {
  /**
   * The catalog source (an added source's id) the template was installed
   * from; omitted for the official catalog. A kind the definition borrows
   * from a dependency the official catalog lacks is read from it.
   */
  catalogSource?: string;
  /** WorkspaceProposal-shaped definition (profiles, views, bento, etc.). */
  definition: WorkspaceDefinitionInput;
  /** Owning user — the space becomes member-owned by this user. */
  userId: string;
  /** The agent that applies it, when one does (the creation fact names it). */
  agentUserId?: string | null;
  /** Stable idempotency key (`provisioning_proposal_id`). */
  proposalId?: string;
  /** Name override (defaults to `definition.workspaceName`). */
  workspaceName?: string;
  /** Template provenance — stored in settings, not used for identity. */
  templateId?: string;
  templateName?: string;
  /** The catalog identity. */
  packageSlug?: string;
  /**
   * The version of `definition`. A create or resume (both build `definition`)
   * stamps it as given and nothing else; a re-sync uses it only as the
   * FALLBACK when the catalog cache resolves no version (a private template
   * the pod's anonymous cache never sees) — then it re-syncs `definition`.
   */
  packageVersion?: string;
  /**
   * The caller sent `definition` to be applied, and this is its version: it is
   * what a space that exists is re-synced to, whatever the catalog holds.
   */
  sentVersion?: string;
  /** With it: the version label it came with (`SentBody.label`). */
  sentLabel?: string;
  /**
   * `definition` was read from the catalog (or, when it gave none, from the
   * copy built into the image): a space given something newer is left as it is,
   * unless a person chose this very version for it.
   */
  fromCatalog?: FromCatalog;
  /** A person approved `definition`, and nothing says the catalog moved since. */
  approvedBody?: boolean;
  workspaceType?: "personal" | "agent" | "project" | "operational";
  linkedAgentId?: string;
  /** Audit field — who/what triggered this creation. */
  createdBy?: "user" | "provisioning" | "plugin";
  /** The create core's per-step progress (a door's realtime events). */
  onProgress?: (step: string, pct: number, label: string) => void;
  /**
   * ADOPT this existing space into `packageSlug` (Hub `/pod/adopt`, approve
   * `workspace/adopt`): no lookup — the door names the space. A space that
   * does not hold the identity yet takes it (slug + key, the one writer) and
   * is re-synced, its own capabilities kept (merged, not replaced).
   */
  adoptWorkspaceId?: string;
  /** Do not set the declared Home here: the caller applies it after layer two. */
  deferHome?: boolean;
  /**
   * The owner of this space accepts its update: only this space is written
   * (`ReconcileOptions.withinSpace`), and only when the template is held by it.
   */
  withinSpace?: string;
  /** With it: a pod admin agreed to what other spaces read, so all is written. */
  forEverySpaceToo?: boolean;
}

export interface LayerOneResult {
  workspaceId: string;
  /** True iff a new space was provisioned (or a layer-1 build resumed). */
  created: boolean;
  /**
   *   - `"created"`    — built (or resumed) just now;
   *   - `"reconciled"` — the space existed and layer 1 was re-synced onto it;
   *   - `"unchanged"`  — the space existed and was current (or could not be
   *     compared): no write.
   */
  outcome: "created" | "reconciled" | "unchanged";
  /** What the plan decided. */
  action: TemplateApplyAction;
  /**
   * `"unchanged"` only: the space has something else than `definition`, so no
   * part of `definition` may be applied to it.
   */
  otherBody?: boolean;
  /** `otherBody`, because what the catalog offers could not replace it either. */
  leftAsIs?: string;
  /** Set on `"reconciled"`: the re-sync's report. */
  reconciled?: ReconcileReport;
  /**
   * `"reconciled"` only: the server-resolved template layer 1 ran against —
   * the source a caller syncing layer 2 must use, or it would skip what the
   * new version added. Undefined when layer 1 ran off the caller's definition.
   */
  packageDefinition?: ResolvedWorkspaceTemplate["packageDefinition"];
  /** The version layer 1 materialized / re-synced to — never stamped here. */
  pendingVersionStamp?: string;
  /**
   * `"reconciled"` only: the definition the re-sync ran against — what a
   * pending template DATA change is matched on (the finisher's stamp hold).
   */
  resyncedDefinition?: WorkspaceDefinitionInput;
  /**
   * Built just now (create / resume) only: what the create core made, in the
   * definition's order — a door's seed step reads the entities positionally.
   */
  built?: {
    profileIds: string[];
    viewIds: string[];
    entityIds: string[];
    /** What the build left out, and why. */
    notAdded?: string[];
  };
  /** What a first install left out: its types were deleted on this pod. */
  leftOut?: LeftOutItems;
}

/**
 * Run `fn` while holding a per-(userId, proposalId) advisory lock, so a hung
 * retry cannot race the original and double-create. No key → no lock
 * (nothing to protect). The lock is taken and released on one reserved
 * connection (`withAdvisoryLock`): taken and released with two `db.execute`
 * calls, it could leak on an idle pooled connection, and on 27 Oct 2026 every
 * approve of the founder's CRM update hung on it for 13 minutes.
 */
export async function withWorkspaceProposalIdLock<T>(
  userId: string,
  proposalId: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  if (!proposalId) return fn();
  return withAdvisoryLock(
    `synap:workspace-from-definition:${userId}`,
    proposalId,
    fn
  );
}

/**
 * `settings || {proposalId}` — the key written into the stored blob in the
 * same statement, so a write never carries back a settings object read before
 * someone else (the reconcile) merged into it.
 */
function withProposalId(proposalId: string) {
  return drizzleSql`COALESCE(${workspaces.settings}, '{}'::jsonb) || jsonb_build_object('proposalId', ${proposalId}::text)`;
}

/** Key-only, atomic: never a read-then-write-back of the blob. Best-effort. */
async function stampKey(workspaceId: string, key: string): Promise<void> {
  try {
    await db
      .update(workspaces)
      .set({ provisioningProposalId: key, settings: withProposalId(key) })
      .where(eq(workspaces.id, workspaceId));
  } catch (err) {
    logger.warn(
      { err, workspaceId, key },
      "template apply: failed to stamp the idempotency key (non-fatal)"
    );
  }
}

/**
 * A space was just built from a template: the row takes the key the next apply
 * finds it by, and `workspace.create` is owed with it, once per space, whatever
 * door applied it. The core inserts the row on its own connection
 * (`createWorkspaceFromDefinition`), so this is the first write the apply owns:
 * a crash before it leaves a space still "building", and the apply that resumes
 * it owes the fact then.
 */
async function claimBuiltSpace(
  workspaceId: string,
  by: {
    key: string | undefined;
    userId: string;
    agentUserId: string | null | undefined;
    packageSlug: string | undefined;
    createdBy: string;
  }
): Promise<void> {
  try {
    const owed = await db.transaction(async (tx) => {
      await tx
        .update(workspaces)
        .set({
          updatedAt: new Date(),
          ...(by.key
            ? {
                provisioningProposalId: by.key,
                settings: withProposalId(by.key),
              }
            : {}),
        })
        .where(eq(workspaces.id, workspaceId));
      return oweEvent(tx, {
        subjectType: "workspace",
        action: "create",
        subjectId: workspaceId,
        userId: by.userId,
        agentUserId: by.agentUserId ?? null,
        workspaceId,
        data: {
          id: workspaceId,
          packageSlug: by.packageSlug,
          createdBy: by.createdBy,
        },
        dedupeKey: `workspace.create:${workspaceId}`,
        delivery: "full",
      });
    });
    if (!owed.duplicate) await dispatchOwed(owed);
  } catch (err) {
    // The space is built and usable: losing its announcement never fails the
    // install, and the next apply still finds it by its key.
    logger.error(
      { err, type: "workspace.create.completed", workspaceId },
      "template apply: a new space was not announced"
    );
    if (by.key) await stampKey(workspaceId, by.key);
  }
}

/** The catalog's freshest copy of the template; a failed read = unknown. */
async function resolveFresh(
  packageSlug: string | undefined
): Promise<ResolvedWorkspaceTemplate | null> {
  if (!packageSlug) return null;
  try {
    return await resolveWorkspaceTemplate(packageSlug);
  } catch (err) {
    logger.warn(
      { err, packageSlug },
      "template apply: catalog template unresolvable — falling back to the caller's copy"
    );
    return null;
  }
}

/**
 * The definition without the views that still sit in another template: a copy
 * made here would double them. The person brings them over from the update.
 */
async function withoutViewsElsewhere<T extends WorkspaceDefinitionInput>(
  definition: T,
  packageSlug: string | undefined,
  workspaceId: string | null
): Promise<T> {
  const { moves } = await planItemMoves({
    workspaceId,
    packageSlug,
    views: definition.views,
  });
  return withoutItemsElsewhere(definition, moves);
}

function builtOf(result: {
  profileIds: string[];
  viewIds: string[];
  entityIds: string[];
  notAdded?: string[];
}): NonNullable<LayerOneResult["built"]> {
  return {
    profileIds: result.profileIds,
    viewIds: result.viewIds,
    entityIds: result.entityIds,
    ...(result.notAdded ? { notAdded: result.notAdded } : {}),
  };
}

/**
 * The space an adopt names. When it does not hold `packageSlug` yet, it takes
 * the identity now (slug through the one writer — a slug another active space
 * holds is the typed 409 — and the key, so the next apply finds it by key).
 */
async function adoptTarget(
  workspaceId: string,
  packageSlug: string | undefined,
  userId: string
): Promise<{
  target: Extract<Awaited<ReturnType<typeof resolveTarget>>, { found: true }>;
  adopting: boolean;
}> {
  if (!packageSlug)
    throw new Error("template apply: an adopt needs the template slug");
  const [row] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
      provisioningStatus: workspaces.provisioningStatus,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!row)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Workspace not found: ${workspaceId}`,
    });
  const settings = (row.settings ?? null) as WorkspaceSettings | null;
  const state = readTemplateState(settings, row);
  const adopting = state?.slug !== packageSlug;
  if (adopting) {
    await takeTemplateIdentity(workspaceId, userId, packageSlug);
    await stampKey(workspaceId, packageSlug);
  }
  return {
    target: { found: true, workspaceId, via: "key", settings, state },
    adopting,
  };
}

export async function applyLayerOne(
  input: LayerOneInput
): Promise<LayerOneResult> {
  const {
    definition,
    userId,
    proposalId,
    workspaceName,
    templateId,
    templateName,
    packageSlug,
    packageVersion,
    sentVersion,
    sentLabel,
    fromCatalog,
    approvedBody,
    workspaceType,
    linkedAgentId,
    createdBy = "user",
    onProgress,
    adoptWorkspaceId,
  } = input;

  // What the template gave a space being born: what is THERE once it is built,
  // read by the re-sync itself (dry), so birth and update name an item the same
  // way. An item the build did not make is left off: listed, it would read as
  // removed and stay hidden; left off, the next pass brings it as new. A
  // failure costs only the record: the next pass writes it, as on an older space.
  // What a deleted type kept out is listed as unsure, so an update asks.
  const recordBirth = async (
    workspaceId: string,
    leftOut?: LeftOutItems
  ): Promise<void> => {
    if (!packageSlug) return;
    try {
      const { items } = await reconcileWorkspaceFromDefinition({
        validateFlow: unfilteredAiFanoutError,
        workspaceId,
        userId,
        definition,
        installedByPackage: packageSlug,
        accepted: "install",
        dryRun: true,
      });
      await recordTemplateGiven(db, {
        workspaceId,
        packageSlug,
        seen: {
          ...items,
          added: {},
          left: {},
          passedOver: [...(items.passedOver ?? []), ...(leftOut?.keys ?? [])],
        },
        install: true,
      });
    } catch (err) {
      logger.warn(
        { err, workspaceId, packageSlug },
        "template apply: what the template gave was not recorded (non-fatal)"
      );
    }
  };

  // What this space is given, beside what the catalog offers now.
  const keepGiven = async (
    workspaceId: string,
    version: string | undefined,
    offered?: string
  ): Promise<void> => {
    if (!packageSlug || !version) return;
    await recordGiven(workspaceId, {
      slug: packageSlug,
      version,
      sent: sentVersion === undefined ? undefined : { label: sentLabel },
      offered,
    });
  };
  const ownVersion = sentVersion ?? packageVersion;

  const findTarget = () =>
    resolveTarget({
      userId,
      proposalId,
      packageSlug,
      workspaceName:
        workspaceName ??
        (definition as { workspaceName?: string }).workspaceName,
    });

  return withWorkspaceProposalIdLock(userId, proposalId, async () => {
    let adopting = false;
    const target = adoptWorkspaceId
      ? await adoptTarget(adoptWorkspaceId, packageSlug, userId).then((t) => {
          adopting = t.adopting;
          return t.target;
        })
      : await findTarget();

    if (
      input.withinSpace &&
      (!target.found || target.workspaceId !== input.withinSpace)
    )
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "This space no longer holds this template. Nothing was written.",
      });

    // ── No space: build one ───────────────────────────────────────────────
    if (!target.found) {
      // A create builds the CALLER's definition, so it stamps only the
      // version the caller passed — never the catalog's, which names a body
      // this create did not apply (a door that applies the catalog body
      // passes the catalog version itself). A kind the definition borrows
      // from a dependency it `require`s resolves from that dependency's
      // declaration (Synap report ad4b96dc: crm → foundation's `offer`).
      const result = await createWorkspaceFromDefinition({
        definition: await withoutViewsElsewhere(definition, packageSlug, null),
        dependencyProfiles: await resolveDependencyProfiles(definition, {
          source: input.catalogSource,
        }),
        userId,
        packageSlug,
        packageVersion,
        templateId,
        templateName,
        workspaceName,
        workspaceType,
        linkedAgentId,
        createdBy,
        onProgress,
      }).catch(async (err: unknown) => {
        // A build that stopped half way left a space: its retry must know what
        // it was given too.
        try {
          const left = await findTarget();
          if (left.found) await keepGiven(left.workspaceId, ownVersion);
        } catch (lookupErr) {
          logger.warn(
            { err: lookupErr, packageSlug },
            "template apply: a build stopped, and what it was given could not be recorded"
          );
        }
        throw err;
      });
      await claimBuiltSpace(result.workspaceId, {
        key: proposalId,
        userId,
        agentUserId: input.agentUserId,
        packageSlug,
        createdBy,
      });
      await keepGiven(result.workspaceId, ownVersion);
      // `deferHome`: the caller applies it after layer two (`template-home.ts`).
      if (!input.deferHome)
        await applyDeclaredStartPage({
          workspaceId: result.workspaceId,
          startPage: result.startPage,
          userId,
        });
      await recordBirth(result.workspaceId, result.leftOut);
      // The universal `base` defaults at birth (boot re-converges them).
      await reconcileBaseDefaults({ workspaceId: result.workspaceId, userId });
      try {
        await getBoss().send("workspace-init", {
          workspaceId: result.workspaceId,
          userId,
          packageSlug,
        });
      } catch (err) {
        logger.warn(
          { err, workspaceId: result.workspaceId },
          "Failed to enqueue workspace-init (non-fatal)"
        );
      }
      return {
        workspaceId: result.workspaceId,
        created: true,
        outcome: "created",
        action: { kind: "create" },
        built: builtOf(result),
        ...(result.leftOut ? { leftOut: result.leftOut } : {}),
        ...(result.pendingVersionStamp
          ? { pendingVersionStamp: result.pendingVersionStamp }
          : {}),
      };
    }

    // ── A space holds it: plan against its state ──────────────────────────
    const { workspaceId } = target;
    // Cache-first: a fresh catalog version always wins over the caller's —
    // but only a body that HAS a version may win. The resolver answers the
    // frozen bundle (no version) when the cache body cannot be read; re-syncing
    // the bundle while stamping the caller's version claimed a body no layer
    // applied (incident 2026-10-27: an approved CRM update ran layer 2 off the
    // 0.11 bundle, its playbooks never converged, and the stamp moved anyway).
    // With a version of its own, the caller's body is the one applied.
    // A body SENT to be applied is applied, the second time too: the catalog
    // this pod knows may be behind it (a retry right after a publish put the
    // old playbooks back).
    const fresh = await resolveFresh(packageSlug);
    const given = packageSlug ? target.state?.given?.[packageSlug] : undefined;
    const recordedVersion =
      target.state?.version ?? target.state?.pendingVersion ?? null;
    // Listed, though its body may be out of reach (then `fresh` has no version).
    // `null` = the catalog lists none; `undefined` = that could not be read.
    const listed =
      fresh?.version ??
      (fromCatalog
        ? packageVersion
        : packageSlug
          ? await catalogVersionNow(packageSlug)
          : null);
    const offered = listed ?? undefined;
    const chosen = isChosen(fromCatalog, offered);
    const older =
      !!packageSlug &&
      !chosen &&
      mayBeOlder({
        slug: packageSlug,
        state: target.state,
        recordedVersion,
        offered,
      });
    // Any other body may be a copy its caller has carried for months. When the
    // catalog cannot be used (behind the space, or its body out of reach), such
    // a copy is applied only when it IS what the space was given; an approved
    // one, as it was approved; a template the catalog does not list has no
    // other source than the caller.
    const callersOwn = sentVersion === undefined && !fromCatalog;
    const catalogUsable = fresh?.version !== undefined && !older;
    if (
      callersOwn &&
      !approvedBody &&
      !adopting &&
      listed !== null &&
      !catalogUsable &&
      (given || recordedVersion) &&
      packageVersion !== (given?.version ?? recordedVersion)
    ) {
      logger.info(
        { workspaceId, packageSlug, offered },
        "template apply: left as it is, neither the catalog nor the caller's copy is known to be as new"
      );
      return {
        workspaceId,
        created: false,
        outcome: "unchanged",
        action: { kind: "unchanged", checked: false },
        otherBody: true,
        leftAsIs: `"${packageSlug}" was left as it is on this space: what the catalog offers may be older than what the space was given.`,
      };
    }
    const resolved =
      sentVersion !== undefined || (older && !fromCatalog)
        ? null
        : fresh?.version !== undefined || packageVersion === undefined
          ? fresh
          : null;
    const version = resolved?.version ?? ownVersion;
    const action = planTemplateApply({
      target: { state: target.state },
      version,
      adopting,
    });
    // A legacy match adopts the key so the next call hits the fast path.
    if (target.via === "legacy" && packageSlug)
      await stampKey(workspaceId, packageSlug);
    logger.info(
      {
        userId,
        workspaceId,
        via: target.via,
        action: action.kind,
        packageSlug,
      },
      "template apply: existing space"
    );

    if (action.kind === "unchanged")
      return {
        workspaceId,
        created: false,
        outcome: "unchanged",
        action,
        ...(ownVersion && recordedVersion && ownVersion !== recordedVersion
          ? { otherBody: true }
          : {}),
      };

    // A catalog that may be behind the space: said, and nothing written.
    if (older && fromCatalog && !adopting)
      throw new OlderCatalogError(packageSlug!, workspaceId);

    if (action.kind === "resume-layer1") {
      if (input.withinSpace)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This space's first setup did not finish: a pod admin finishes it. Nothing was written.",
        });
      const result = await createWorkspaceFromDefinition({
        definition: await withoutViewsElsewhere(definition, packageSlug, null),
        dependencyProfiles: await resolveDependencyProfiles(definition, {
          source: input.catalogSource,
        }),
        userId,
        packageSlug,
        // The resume continues the caller's definition: its version only.
        packageVersion,
        templateId,
        templateName,
        workspaceName,
        workspaceType,
        linkedAgentId,
        createdBy,
        onProgress,
        resumeFrom: { workspaceId, completedSteps: action.completedSteps },
      });
      await claimBuiltSpace(result.workspaceId, {
        key: undefined,
        userId,
        agentUserId: input.agentUserId,
        packageSlug,
        createdBy,
      });
      await keepGiven(workspaceId, ownVersion, fresh?.version);
      await recordBirth(result.workspaceId, result.leftOut);
      // `deferHome`: the caller applies it after layer two (`template-home.ts`).
      if (!input.deferHome)
        await applyDeclaredStartPage({
          workspaceId: result.workspaceId,
          startPage: result.startPage,
          userId,
        });
      return {
        workspaceId: result.workspaceId,
        created: true,
        outcome: "created",
        action,
        built: builtOf(result),
        ...(result.leftOut ? { leftOut: result.leftOut } : {}),
        ...(result.pendingVersionStamp
          ? { pendingVersionStamp: result.pendingVersionStamp }
          : {}),
      };
    }

    // A space exists, so the plan never answers "create" here.
    if (action.kind === "create")
      throw new Error(
        "template apply: plan answered create for an existing space"
      );

    // resync — additive, never destructive. Recorded as unfinished before the
    // first write: one that stops half way is offered again, and says so. It
    // also leaves "failed", which the finisher never overwrites; a layer 2 that
    // throws again re-marks it.
    await reopenFailedLayerTwo(workspaceId, userId, version);
    // A chosen version is only given once it is whole (`givenWhole`).
    if (!chosen) await keepGiven(workspaceId, version, fresh?.version);
    const resyncDefinition = (resolved?.workspaceDefinition ??
      definition) as WorkspaceDefinitionInput;
    const firstInstall =
      isFirstInstall(action) &&
      !hasTemplateRecord(target.settings, packageSlug);
    let report: ReconcileReport;
    let leftOut: LeftOutOfInstall | undefined;
    try {
      const here = await withoutViewsElsewhere(
        resyncDefinition,
        packageSlug,
        workspaceId
      );
      if (firstInstall)
        leftOut = await leaveOutDeletedTypes(db, {
          definition: here,
          workspaceId,
          userId,
        });
      report = await reconcileWorkspaceFromDefinition({
        validateFlow: unfilteredAiFanoutError,
        workspaceId,
        userId,
        definition: leftOut?.definition ?? here,
        movedViewsChecked: true,
        installedByPackage: packageSlug,
        // An adopted space keeps the capabilities it had before it was this
        // template's; a later update converges them to the template.
        ...(action.reason === "adopt" ? { mergeCapabilities: true } : {}),
        ...(input.withinSpace && !input.forEverySpaceToo
          ? { withinSpace: true }
          : {}),
        // An update of a built space shares nothing new with it.
        accepted: firstInstall ? "install" : "update",
      });
      if (leftOut)
        await sayLeftOut(db, { report, leftOut, workspaceId, packageSlug });
    } catch (err) {
      // The space exists: record the layer-1 failure honestly, then surface
      // it. The next apply plans a re-sync of it (`RESYNC_FAILED_STEP`); the
      // create's resume ledger is dropped — a built space has nothing to
      // resume, and a full ledger would read as "resume a finished build".
      await writeTemplateState(
        db,
        workspaceId,
        {
          state: "failed",
          failedLayer: 1,
          failedStep: isFirstInstall(action)
            ? FIRST_INSTALL_FAILED_STEP
            : RESYNC_FAILED_STEP,
          completedSteps: null,
          error: (err instanceof Error ? err.message : String(err)).slice(
            0,
            500
          ),
        },
        { userId }
      ).catch((recordErr: unknown) =>
        logger.warn(
          { err: recordErr, workspaceId },
          "template apply: re-sync failed and its failure could not be recorded"
        )
      );
      throw err;
    }
    return {
      workspaceId,
      created: false,
      outcome: "reconciled",
      action,
      reconciled: report,
      ...leftOutItems(leftOut),
      resyncedDefinition: resyncDefinition,
      ...(resolved?.packageDefinition
        ? { packageDefinition: resolved.packageDefinition }
        : {}),
      ...(version ? { pendingVersionStamp: version } : {}),
    };
  });
}
