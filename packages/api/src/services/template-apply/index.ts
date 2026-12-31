/**
 * applyTemplate — the ONE template apply (APPLY-ONE-DOOR-PLAN §1):
 *
 *   resolve dependencies / compose  (`materializeWorkspaceCore`, deferCreate)
 *   → resolveTarget → plan → layer 1 (`applyLayerOne`)
 *   → layer 2 (`applyPackagePostWorkspace`)
 *   → finish (`finishTemplateApply`, the only writer of the stamp)
 *
 * Every door is a thin wrapper: its own governance (`checkPermissionOrPropose`,
 * the approve executor, …) runs BEFORE, then it translates its input, calls
 * this, and maps the result to its response. Founder decisions (2026-10-13):
 *   - a layer-2 failure NEVER throws once layer 1 exists: the space is usable,
 *     the failure is recorded (`state: failed`, `failedLayer: 2`) and reported
 *     (`layer2.status: "failed"`), and `synap templates update` finishes it;
 *   - governance stays per door: nothing here decides who may apply.
 *
 * Layer-1 failures (dependency graph, compose, create) still throw — there is
 * no space to report on — with the typed errors the doors already map.
 */
import { tellGuides, type GuidesOff } from "../capabilities/guides-left-off.js";
import {
  db,
  HOME_OVERRIDE,
  layerOneUnconvergedLines,
  leaveOutDeletedTypes,
  overriddenKeys,
  recordTemplateGiven,
  withoutAutomationsOn,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  materializeWorkspaceCore,
  materializeReportStatus,
  type MaterializeCoreResult,
  type MaterializeReportStatus,
} from "../workspace-materialization-service.js";
import type { ComposeReport } from "../compose-overlay.js";
import type { ResolvedPackageDependency } from "../package-dependency-resolver.js";
import {
  applyPackagePostWorkspace,
  type PackagePostWorkspaceBody,
} from "../package-apply-post-workspace.js";
import {
  finishTemplateApply,
  type FinishTemplateApplyResult,
} from "../template-apply-finisher.js";
import {
  dataChangesHeldSentence,
  templateApplyWarningFor,
} from "../template-health.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import { applyLayerOne, type LayerOneResult } from "./layer-one.js";
import { applyTemplateHome, shippedCellKeys } from "./template-home.js";
import { applyTemplateKindPages } from "./template-kind-pages.js";
import type { FromCatalog } from "./chosen-version.js";
import { declaresLayerTwo } from "./layer-two-keys.js";
import {
  failedItemLines,
  leftOutLines,
  madeAgainLines,
} from "../capabilities/install-layers.js";
import { planTemplateApply, type TemplateApplyAction } from "./plan.js";
import { resolveTarget } from "./resolve-target.js";
import type { DeclaredAutomation } from "../automations/template-automation-row.js";
import {
  giveFirstInstallNames,
  itemsWaiting,
  movesRefused,
  readTemplateItems,
} from "./template-items.js";
import { heldForAdminLines } from "../package-updates/space-update-preview-rows.js";

export { planTemplateApply, type TemplateApplyAction } from "./plan.js";
export { resolveTarget, findLegacyWorkspaceMatch } from "./resolve-target.js";
export { applyLayerOne, type LayerOneResult } from "./layer-one.js";

const logger = createLogger({ module: "template-apply" });

export interface ApplyTemplateInput {
  /** The layer-1 definition (also the overlay, on a compose). */
  definition: WorkspaceDefinitionInput;
  /**
   * The caller's layer-2 body. Defaults to `definition`. Replaced by the
   * catalog's own package when layer 1 re-synced against it (layer 2 must
   * come from the same source as layer 1, or it skips what the new version
   * added). A function is called once the space is known (a body keyed by
   * the space, e.g. the tRPC doors' loop).
   */
  layerTwoBody?: LayerTwoBody | ((workspaceId: string) => LayerTwoBody);
  actor: {
    userId: string;
    /** The agent acting / proposing, if any. */
    agentUserId?: string;
    /**
     * A person approved this apply (the approve executor). Then the layers of
     * a CATALOG package apply under that approval and the agent is only
     * enrolled; the agent's own body keeps the agent's governance.
     */
    approved?: boolean;
    scopes?: string[];
  };
  /** The door, for logs. */
  source: string;
  /**
   * The catalog source (an added source's id) this package is installed from;
   * omitted for the official catalog. Its dependencies resolve from the
   * official catalog first, then from this source (`resolvePackageDependencies`).
   */
  catalogSource?: string;
  /** Install onto this existing space (compose), whatever the package declares. */
  targetWorkspaceId?: string;
  /**
   * ADOPT this existing space into the template `identity.packageSlug` (Hub
   * `/pod/adopt`, approve `workspace/adopt`): it takes the identity, layer 1
   * re-syncs it from the catalog, layer 2 runs, the stamp lands on
   * convergence. No dependency or compose step — the space is the target.
   */
  adoptWorkspaceId?: string;
  /**
   * Run layer 2 even when the body declares nothing for it (agent enrollment,
   * the applier's own bookkeeping) — the `/packages/apply` family always did.
   * Other doors run it only when the body brings layer-2 content.
   */
  alwaysRunLayerTwo?: boolean;
  /**
   * A person saw this update's changes to what the space already holds
   * (`template-items.ts`) and ticked the ones they want, already written.
   * Without it, what waits keeps the apply unfinished: the update stays
   * offered, with its tick boxes.
   */
  itemChoicesMade?: boolean;
  /**
   * The owner of this space accepts its update, not a pod admin: nothing
   * other spaces read is written. `held` is what the caller already left for
   * a pod admin; with what layer 1 leaves, it keeps the update offered.
   */
  withinSpace?: {
    workspaceId: string;
    held: readonly string[];
    /**
     * A pod admin answered for what other spaces read
     * (`package-updates/admin-part.ts`): "yes" writes it with the rest, "no"
     * leaves it and no longer keeps the update offered.
     */
    admin?: "yes" | "no";
  };
  /**
   * The server resolved `definition` from the catalog itself (installFrom-
   * Catalog, adopt, a catalog install): the catalog's version names it, and
   * is what the stamp says on convergence. Only server code that fetched the
   * body sets it — never a value a caller sent.
   */
  catalogVersion?: string;
  /** `definition` was read from the catalog (`LayerOneInput.fromCatalog`). */
  fromCatalog?: FromCatalog;
  /**
   * The caller sent this body to be applied: a space that already holds the
   * template is re-synced to it, never to what the catalog holds
   * (`LayerOneInput.sentVersion`). Not set by a door that only makes sure the
   * space exists.
   */
  applySentBody?: boolean;
  /** With it: the version label the body came with, before the door's own. */
  sentLabel?: string;
  /** The approved body is a former one: the catalog has moved since. */
  outdatedBody?: boolean;
  /**
   * The body exactly as the caller sent it (before schema defaults and the
   * door's wrapper fields are stripped) — what a stamp request is hashed
   * over. Defaults to `definition`.
   */
  sentDefinition?: Record<string, unknown>;
  identity: {
    packageSlug?: string;
    /**
     * A caller asks for its apply to be versioned. The label itself is NEVER
     * stamped (incident 2026-10-06): the stamp is the version of the body it
     * sent (`appliedPackageVersion(sentDefinition)`, the CP's own rule) — the
     * catalog's definition sent verbatim hashes to the catalog's version,
     * anything else to its own. Ignored when `catalogVersion` is set.
     */
    packageVersion?: string;
    proposalId?: string;
    workspaceName?: string;
    templateId?: string;
    templateName?: string;
    workspaceType?: "personal" | "agent" | "project" | "operational";
    createdBy?: "user" | "provisioning" | "plugin";
    linkedAgentId?: string;
  };
  /** The create core's per-step progress (a door's realtime events). */
  onProgress?: (step: string, pct: number, label: string) => void;
  /**
   * Runs once the space exists, before layer 2 (the doors' engagement-project
   * step, the tRPC doors' seed bodies). May return the project the layers
   * should stamp. Its errors never propagate (decision 3: the space exists):
   * they come back as `layer2: {status: "failed", error}` — the door maps
   * its own error types from there — and, unless the space was unchanged,
   * the space is recorded failed in layer 2.
   */
  beforeLayerTwo?: (
    workspaceId: string,
    applied: { outcome: TemplateApplyOutcome; layerOne?: LayerOneResult }
  ) => Promise<{ projectId?: string } | void>;
}

/** A layer-2 body: the applier's shape, plus whatever else the package carries. */
export type LayerTwoBody = PackagePostWorkspaceBody & Record<string, unknown>;

export type TemplateApplyOutcome =
  "created" | "reconciled" | "unchanged" | "composed";

export type LayerTwoReport =
  | { status: "applied"; post: Record<string, unknown> }
  /** Nothing to apply (no layer-2 content, or an unchanged space). */
  | { status: "skipped" }
  | { status: "failed"; error: unknown };

export interface TemplateApplyResult {
  workspaceId: string;
  outcome: TemplateApplyOutcome;
  /** The honest "created / reused / composed" a report shows. */
  materializeStatus: MaterializeReportStatus;
  /** Standalone only: what the plan decided. */
  action?: TemplateApplyAction;
  /** Standalone only: layer one's result. */
  layerOne?: LayerOneResult;
  /** Compose only. */
  compose?: { onto: string; report: ComposeReport };
  /** The version this apply was converging to (stamped only on convergence). */
  pendingVersionStamp?: string;
  dependencies: ResolvedPackageDependency[];
  layer2: LayerTwoReport;
  finished: FinishTemplateApplyResult | null;
  /** The pod's one sentence for why the apply is not finished, when it is not. */
  warning: string | null;
  /**
   * The guides it brought that are off. Not a reason it is unfinished, and
   * never stored: names and links are for the person this apply ran for.
   */
  guidesOff?: GuidesOff;
}

/** The catalog package, through the Hub schema's defaults (statuses → active). */
async function normalizeCatalogBody(
  pkg: Record<string, unknown>
): Promise<PackagePostWorkspaceBody & Record<string, unknown>> {
  const { PackageApplySchema } =
    await import("../../routers/hub-protocol/rest/packages.js");
  return PackageApplySchema.parse(pkg) as unknown as PackagePostWorkspaceBody &
    Record<string, unknown>;
}

/**
 * The catalog's own definition of `slug`, when the body a person approved IS
 * that definition — else undefined. What decides it is the server's own read
 * of the catalog (`resolveWorkspaceTemplate`: the pod's catalog cache, else
 * the frozen bundle) compared by CONTENT with the body, both through the same
 * normalization layer 2 applies and the same content hash the version stamp
 * uses (`appliedPackageVersion`: `_meta` and the request-only fields are not
 * content). Nothing the caller sends can make it true except the catalog's
 * content itself: a label, a slug or a version claimed in `_meta` is not
 * compared, and one changed field (an automation the agent added or edited)
 * makes it false. A read that fails, or a body that does not parse, is "not
 * the catalog's": the body keeps the agent's governance.
 *
 * Why it exists: a FRESH create (and a compose, and an unchanged space)
 * never carries `layerOne.packageDefinition` — only a re-sync does — so an
 * approved agent install of a catalog package ran layer 2 as the agent, and
 * every catalog automation was refused as "AI-authored" for lacking the data
 * contract an AI's own automation must declare (finding 15e7ba09). A catalog
 * automation is the publisher's, not the agent's; the person approved it.
 */
async function approvedCatalogDefinition(
  slug: string,
  body: Record<string, unknown>
): Promise<
  { definition: Record<string, unknown>; version?: string } | undefined
> {
  try {
    const { resolveWorkspaceTemplate } =
      await import("../capabilities/resolve-workspace-template.js");
    const resolved = await resolveWorkspaceTemplate(slug);
    if (!resolved) return undefined;
    const catalog = resolved.packageDefinition as unknown as Record<
      string,
      unknown
    >;
    const [sent, own] = await Promise.all([
      normalizeCatalogBody(body),
      normalizeCatalogBody(catalog),
    ]);
    return appliedPackageVersion(sent) === appliedPackageVersion(own)
      ? { definition: catalog, version: resolved.version ?? undefined }
      : undefined;
  } catch (err) {
    logger.warn(
      { err, slug },
      "template apply: could not compare the approved body with the catalog — it keeps the agent's governance"
    );
    return undefined;
  }
}

/** Run layer 2 on a space. A throw is REPORTED, never thrown (decision 3). */
async function applyLayerTwo(args: {
  workspaceId: string;
  userId: string;
  body: PackagePostWorkspaceBody;
  posture: { agentUserId?: string };
  scopes: string[];
  source: string;
  /** The space was here before this apply. */
  update?: boolean;
}): Promise<LayerTwoReport> {
  try {
    const post = await applyPackagePostWorkspace({
      workspaceId: args.workspaceId,
      body: args.body,
      userId: args.userId,
      ...args.posture,
      scopes: args.scopes,
      ...(args.update ? { keepInstalledCapabilities: true } : {}),
    });
    return { status: "applied", post };
  } catch (error) {
    // The space is usable; the finisher records the failure under its lock.
    logger.warn(
      { err: error, workspaceId: args.workspaceId, source: args.source },
      "template apply: layer 2 failed — the space stays usable"
    );
    return { status: "failed", error };
  }
}

type FinishInput = Omit<
  Parameters<typeof finishTemplateApply>[0],
  "workspaceId" | "userId" | "post" | "layerTwoFailed"
>;

/**
 * The ONE finisher, told the truth about layer 2: a failure is passed as such
 * (recorded `failed`, never stamped), never as an empty result bag (`{}`
 * reads "nothing to land" = converged). A finisher that cannot write is
 * logged and reported as unfinished — never thrown (decision 3), and never a
 * stamp, because the stamp IS its write.
 */
async function finishWithTruth(
  ctx: {
    workspaceId: string;
    userId: string;
    source: string;
    layer2: LayerTwoReport;
  },
  rest: FinishInput
): Promise<FinishTemplateApplyResult> {
  const { workspaceId, userId, layer2 } = ctx;
  try {
    return await finishTemplateApply({
      workspaceId,
      userId,
      ...rest,
      ...(layer2.status === "failed"
        ? { post: null, layerTwoFailed: { error: layer2.error } }
        : { post: layer2.status === "applied" ? layer2.post : {} }),
    });
  } catch (err) {
    logger.error(
      { err, workspaceId, source: ctx.source },
      "template apply: the finisher could not record the outcome — nothing stamped"
    );
    return { state: "failed", versionStamped: false };
  }
}

/**
 * Layer 2 of a CATALOG package + the finisher, for a space layer one (or a
 * compose) already holds — the dependency resolver's step. The same rules as
 * `applyTemplate`: the catalog body goes through the Hub schema's defaults
 * (`normalizeCatalogBody` — statuses → active, never DRAFT), layer 2 runs
 * when the body declares any of its kinds (`declaresLayerTwo`), and the
 * finisher is told the truth (a failure is recorded, never stamped).
 */
export async function applyCatalogLayerTwo(input: {
  workspaceId: string;
  userId: string;
  agentUserId?: string;
  source: string;
  catalogPackage: Record<string, unknown>;
  packageSlug: string;
  /** The version the stamp / pack record names, on convergence. */
  version?: string;
  finish: FinishInput;
}): Promise<LayerTwoReport> {
  const { workspaceId, userId, catalogPackage } = input;
  let layer2: LayerTwoReport = { status: "skipped" };
  let body: LayerTwoBody | null = null;
  try {
    body = await normalizeCatalogBody({
      ...catalogPackage,
      _meta: {
        ...((catalogPackage._meta as Record<string, unknown>) ?? {}),
        slug: input.packageSlug,
        ...(input.version ? { version: input.version } : {}),
      },
    });
  } catch (error) {
    layer2 = { status: "failed", error };
  }
  if (body && declaresLayerTwo(body))
    layer2 = await applyLayerTwo({
      workspaceId,
      userId,
      body,
      posture: { agentUserId: input.agentUserId },
      // Operator (tRPC) and agent (Hub) installs both reach the resolver;
      // capability creation is `checkPermissionOrPropose`-governed, so it
      // self-scopes. No agent scopes to forward.
      scopes: [],
      source: input.source,
      update: !input.finish.built,
    });
  // Nothing claimed (no build, no version, no pack): no outcome of THIS
  // apply to write — finishing would mark the host space "active", or
  // "failed", over a record that is not this apply's (the failure is in the
  // dependency's outcome, never on the host's own record).
  const { built, pendingVersionStamp, pendingPack } = input.finish;
  const claims = built || !!pendingVersionStamp || !!pendingPack;
  // The finisher's outcome is the space's record (or logged, unwritable);
  // the caller reports layer 2 itself.
  if (claims)
    await finishWithTruth(
      { workspaceId, userId, source: input.source, layer2 },
      {
        ...input.finish,
        definition: catalogPackage,
        // A pack layered onto its domain: the outcome is the pack's.
        overlay: !built && !pendingVersionStamp && !!pendingPack,
      }
    );
  return layer2;
}

/** Between the layers only: it may hold a type the person may not know. */
function withoutLeftOut<T extends { leftOut?: unknown }>(result: T): T {
  const { leftOut: _internal, ...rest } = result;
  return rest as T;
}

export async function applyTemplate(
  input: ApplyTemplateInput
): Promise<TemplateApplyResult> {
  const { identity, definition } = input;
  const name =
    identity.templateName ??
    (definition as { _meta?: { name?: string } })._meta?.name ??
    identity.workspaceName ??
    definition.workspaceName;
  const slug = identity.packageSlug ?? name ?? "template";
  const { result, guidesOff } = await tellGuides(
    { pack: { slug, name: name ?? slug }, userId: input.actor.userId },
    () => applyOnce(input)
  );
  return { ...result, ...(guidesOff ? { guidesOff } : {}) };
}

async function applyOnce(
  input: ApplyTemplateInput
): Promise<TemplateApplyResult> {
  const { definition, actor, identity } = input;
  const { userId } = actor;
  const admin = input.withinSpace?.admin;
  /** Only what this space alone reads is written. */
  const onlyTheSpace = !!input.withinSpace && admin !== "yes";
  // The version this apply converges to — decided HERE, for every door, so
  // no door can stamp a label it was handed (review2 Q2).
  // An approved body went through the door's schema when it was asked: its hash
  // is not the one the catalog gave the same content, so the catalog names it.
  const approvedAs =
    actor.approved && identity.packageSlug && !input.catalogVersion
      ? await approvedCatalogDefinition(
          identity.packageSlug,
          definition as Record<string, unknown>
        )
      : undefined;
  const sentVersion = () =>
    approvedAs?.version ??
    appliedPackageVersion(
      input.sentDefinition ?? (definition as Record<string, unknown>)
    );
  const version =
    input.catalogVersion ??
    (identity.packageVersion !== undefined ? sentVersion() : undefined);

  // ── Dependencies + compose (layer 1 of an overlay / pack / --onto) ──────
  // An adopt names its space: nothing to resolve or compose.
  const core: MaterializeCoreResult = input.adoptWorkspaceId
    ? { status: "resolved", dependencies: [] }
    : await materializeWorkspaceCore({
        definition,
        userId,
        agentUserId: actor.agentUserId,
        selfSlug: identity.packageSlug,
        catalogSource: input.catalogSource,
        targetWorkspaceId: input.targetWorkspaceId,
        packageSlug: identity.packageSlug,
        packageVersion: version,
        fromCatalog: input.fromCatalog,
        sent: input.applySentBody ? { label: input.sentLabel } : undefined,
        withinSpace: onlyTheSpace,
        deferCreate: true,
      });

  let workspaceId: string;
  let outcome: TemplateApplyOutcome;
  let layerOne: LayerOneResult | undefined;
  let pendingVersionStamp: string | undefined;
  let pendingPack: { slug: string; version: string } | undefined;
  let materializeStatus: MaterializeReportStatus;
  if (core.status === "composed") {
    workspaceId = core.workspaceId;
    outcome = "composed";
    pendingVersionStamp = core.pendingVersionStamp;
    pendingPack = core.pendingPack;
    materializeStatus = materializeReportStatus(core);
  } else {
    // ── Standalone: resolveTarget → plan → layer 1 ───────────────────────
    layerOne = await applyLayerOne({
      definition,
      userId,
      agentUserId: actor.agentUserId,
      // The idempotency key (and the per-key lock that keeps two creates of
      // one template apart) defaults to the slug — what Hub and MCP send — so
      // no door applies a template unlocked.
      proposalId: identity.proposalId ?? identity.packageSlug,
      workspaceName: identity.workspaceName,
      templateId: identity.templateId,
      templateName: identity.templateName,
      packageSlug: identity.packageSlug,
      packageVersion: version,
      ...(input.applySentBody
        ? { sentVersion: sentVersion(), sentLabel: input.sentLabel }
        : {}),
      fromCatalog: input.fromCatalog,
      approvedBody: actor.approved && !input.outdatedBody && !input.fromCatalog,
      workspaceType: identity.workspaceType,
      createdBy: identity.createdBy,
      linkedAgentId: identity.linkedAgentId,
      onProgress: input.onProgress,
      adoptWorkspaceId: input.adoptWorkspaceId,
      deferHome: true,
      catalogSource: input.catalogSource,
      withinSpace: input.withinSpace?.workspaceId,
      forEverySpaceToo: admin === "yes",
    });
    workspaceId = layerOne.workspaceId;
    outcome = layerOne.outcome;
    pendingVersionStamp = layerOne.pendingVersionStamp;
    materializeStatus = layerOne.created ? "created" : "reused";
  }

  // Decision 3 covers the door's pre-layer-2 step too: the space exists, so
  // its error is recorded (layer 2 did not run) and reported — never thrown
  // past a space the caller could then not even name.
  let hook: { projectId?: string } | void = undefined;
  let beforeLayerTwoError: { error: unknown } | undefined;
  try {
    hook = input.beforeLayerTwo
      ? await input.beforeLayerTwo(workspaceId, { outcome, layerOne })
      : undefined;
  } catch (error) {
    beforeLayerTwoError = { error };
    logger.warn(
      { err: error, workspaceId, source: input.source },
      "template apply: the step before layer 2 failed — layer 2 not run, recorded"
    );
  }
  const projectId = hook?.projectId;

  // ── Layer 2 ──────────────────────────────────────────────────────────────
  const callerBody = {
    ...(typeof input.layerTwoBody === "function"
      ? input.layerTwoBody(workspaceId)
      : ((input.layerTwoBody ?? definition) as LayerTwoBody)),
  };
  const meta = (callerBody._meta ?? {}) as { slug?: string; version?: string };
  callerBody._meta = {
    ...meta,
    ...(meta.slug || !identity.packageSlug
      ? {}
      : { slug: identity.packageSlug }),
  };
  if (projectId) callerBody.projectId = projectId;

  let layer2: LayerTwoReport = { status: "skipped" };
  let finished: FinishTemplateApplyResult | null = null;
  // A first install left out the types a person deleted: so are its
  // automations on them, by name, and an update asks about them.
  const deletedHere =
    layerOne?.leftOut ??
    (core.status === "composed" ? core.reconcile.leftOut : undefined);
  const leftOutKeys = new Set(deletedHere?.keys);
  const automationsOut: string[] = [];
  const runLayerTwo = async (
    asked: PackagePostWorkspaceBody,
    posture: { agentUserId?: string }
  ) => {
    let body = asked;
    // On an update they wait, unsaid, until the type is back.
    const leftOutTypes =
      outcome === "created" || deletedHere || !asked.automations?.length
        ? new Set(deletedHere?.types)
        : (
            await leaveOutDeletedTypes(db, {
              definition: layerOne?.resyncedDefinition ?? definition,
              workspaceId,
              userId,
            })
          ).types;
    if (leftOutTypes.size > 0 && asked.automations?.length) {
      const automations = asked.automations as Array<{
        key?: string;
        name: string;
      }>;
      const { kept, keys } = withoutAutomationsOn(automations, leftOutTypes);
      const { names } = withoutAutomationsOn(
        automations,
        new Set(deletedHere?.known)
      );
      body = { ...asked, automations: kept as typeof asked.automations };
      automationsOut.push(...names);
      for (const key of keys) leftOutKeys.add(key);
      if (identity.packageSlug && keys.length > 0)
        await recordTemplateGiven(db, {
          workspaceId,
          packageSlug: identity.packageSlug,
          seen: { held: {}, added: {}, left: {}, views: [], passedOver: keys },
        });
    }
    return applyLayerTwo({
      workspaceId,
      userId,
      body,
      posture,
      scopes: actor.scopes ?? [],
      source: input.source,
      update: outcome !== "created",
    });
  };
  // An overlay pack composed onto a base that keeps its own template: the
  // outcome is the pack's — never recorded as the base's own (the finisher).
  const overlay = core.status === "composed" && !core.reconcile.identityStamped;
  // What layer 1 itself did not converge (a template lifecycle the re-sync or
  // the compose could not declare, a kind it left out): the finisher withholds the stamp for it,
  // like a layer-2 item that did not land.
  const resync =
    layerOne?.reconciled ??
    (core.status === "composed" ? core.reconcile : undefined);
  const layerOneFailures = layerOneUnconvergedLines(resync);
  // Answered by a pod admin: written with the rest, or left out for good.
  const forAdmin = (
    admin
      ? []
      : [
          ...heldForAdminLines(resync?.heldForAdmin, definition),
          ...(input.withinSpace?.held ?? []),
        ]
  ).map((line) => `Waits for a pod admin: ${line}`);
  /** What this apply left for the person to choose, one line each. */
  let waiting: string[] = [];
  /** What cannot come here: told, and nothing waits on it. */
  let refusedMoves: string[] = [];
  const finish = async (rest: FinishInput) => {
    const layerTwo = (layerOne?.packageDefinition ??
      callerBody) as LayerTwoBody;
    if (
      !input.itemChoicesMade &&
      outcome !== "unchanged" &&
      identity.packageSlug
    ) {
      try {
        const items = await readTemplateItems({
          workspaceId,
          packageSlug: identity.packageSlug,
          definition: layerOne?.resyncedDefinition ?? definition,
          playbooks: layerTwo.playbooks,
          capabilities: layerTwo.capabilities,
          automations: layerTwo.automations as DeclaredAutomation[] | undefined,
          rules: layerTwo.rules,
          userId,
        });
        refusedMoves = movesRefused(items);
        waiting = itemsWaiting(
          // Just made: nothing of a person's to ask about. An item that sits in
          // another template still waits there.
          outcome === "created"
            ? { ...items, names: [], left: [], reach: [] }
            : {
                ...items,
                // Said in this result; the next update asks.
                left: items.left.filter((l) => !leftOutKeys.has(l.key)),
              }
        );
      } catch (err) {
        // Both layers are in: this must not turn them into a failed apply. Nor
        // is it "nothing waits": the update stays offered, with the reason.
        logger.error(
          { err, workspaceId, packageSlug: identity.packageSlug },
          "template apply: what waits for the person could not be read"
        );
        waiting = [
          "What waits for your choice could not be read. Update again to see it",
        ];
      }
    }
    return finishWithTruth(
      { workspaceId, userId, source: input.source, layer2 },
      {
        ...rest,
        overlay,
        overlaySlug: identity.packageSlug,
        layerOneFailures,
        choicesWaiting: [...forAdmin, ...waiting],
      }
    );
  };

  // An APPROVED apply runs what the person approved, even on an unchanged
  // space (the agent's own additions to a same-version body — they keep the
  // agent's governance below). Only an unapproved re-hit takes the cheap path.
  if (beforeLayerTwoError) {
    layer2 = { status: "failed", error: beforeLayerTwoError.error };
    // An unchanged space owed nothing to this apply: reported, its state
    // untouched. Otherwise layer 2 was owed and did not run: recorded.
    if (outcome !== "unchanged" || actor.approved)
      finished = await finish({
        built: outcome === "created",
        pendingVersionStamp,
        pendingPack,
      });
  } else if (
    layerOne?.leftAsIs ||
    (layerOne?.otherBody && (input.outdatedBody || !actor.approved))
  ) {
    // The space has something else than this body: none of it is applied, its
    // playbooks included. An approved body that nothing says is outdated is the
    // agent's own additions, and runs below.
  } else if (outcome === "unchanged" && !actor.approved) {
    // "unchanged" says the STAMP matches — not that every playbook the
    // template declares exists (a stamp written by a pass that did not create
    // a later-added playbook). The playbook layer alone is database-only (no
    // Control Plane fetch, the cost the skip exists to avoid). The other
    // layers are NOT re-checked on an unchanged space — honest
    // under-convergence (backend-rules): nothing claims they were, and a
    // space whose stamp a pre-W2 door wrote without layer 2 is repaired by the
    // next catalog version (or `synap templates update`), not here.
    if (callerBody.playbooks?.length) {
      layer2 = await runLayerTwo(
        { _meta: callerBody._meta, playbooks: callerBody.playbooks },
        { agentUserId: actor.agentUserId }
      );
      finished = await finish({ built: false });
    }
  } else {
    // The catalog body: what a re-sync resolved, else — for an agent's
    // APPROVED apply — the catalog's own definition when the approved body
    // is exactly it (`approvedCatalogDefinition`).
    const catalog = (layerOne?.packageDefinition ??
      (actor.approved && actor.agentUserId && identity.packageSlug
        ? (await approvedCatalogDefinition(identity.packageSlug, callerBody))
            ?.definition
        : undefined)) as Record<string, unknown> | undefined;
    let body: (PackagePostWorkspaceBody & Record<string, unknown>) | null =
      callerBody;
    let posture: { agentUserId?: string } = {
      agentUserId: actor.agentUserId,
    };
    if (catalog) {
      try {
        body = await normalizeCatalogBody({
          ...catalog,
          _meta: {
            ...((catalog._meta as Record<string, unknown>) ?? {}),
            ...(identity.packageSlug ? { slug: identity.packageSlug } : {}),
            ...(pendingVersionStamp ? { version: pendingVersionStamp } : {}),
          },
          // The engagement project is the CALLER's, never the template's.
          ...(callerBody.projectId !== undefined
            ? { projectId: callerBody.projectId }
            : {}),
        });
      } catch (error) {
        body = null;
        layer2 = { status: "failed", error };
      }
      // Approver authority covers ONLY what the server resolved from the
      // catalog: a person approved that package. Anything else is the
      // agent's own body and keeps the agent's governance.
      if (actor.approved) posture = {};
    }
    // A capability is the whole pod's, whatever space its template names.
    if (body && onlyTheSpace) body = { ...body, capabilities: undefined };
    if (body && (input.alwaysRunLayerTwo || declaresLayerTwo(body)))
      layer2 = await runLayerTwo(body, posture);
    // The Home comes after layer two, so a cell it opens on is there first.
    // A composed overlay's only when it overrides it (`template-home.ts`).
    if (
      layerOne ||
      (overlay && overriddenKeys(definition.overrides).includes(HOME_OVERRIDE))
    ) {
      try {
        await applyTemplateHome({
          workspaceId,
          userId,
          packageSlug: identity.packageSlug,
          definition: layerOne?.resyncedDefinition ?? definition,
          shipped: shippedCellKeys(identity.packageSlug, body),
        });
      } catch (err) {
        logger.warn(
          { err, workspaceId, packageSlug: identity.packageSlug },
          "template apply: the template's Home was not applied (non-fatal)"
        );
      }
    }
    // The pages it declares for its kinds, the same way (`template-kind-pages.ts`).
    if (layerOne) {
      try {
        await applyTemplateKindPages({
          workspaceId,
          userId,
          packageSlug: identity.packageSlug,
          definition: layerOne.resyncedDefinition ?? definition,
          shipped: shippedCellKeys(identity.packageSlug, body),
        });
      } catch (err) {
        logger.warn(
          { err, workspaceId, packageSlug: identity.packageSlug },
          "template apply: the template's kind pages were not applied (non-fatal)"
        );
      }
    }
    // A first install's names in the pod's language, now that layer 2 made
    // its playbooks: what an update would tick (`giveFirstInstallNames`).
    if (
      identity.packageSlug &&
      (outcome === "created" ||
        (core.status === "composed" && core.reconcile.firstInstall === true))
    ) {
      try {
        await giveFirstInstallNames({
          workspaceId,
          packageSlug: identity.packageSlug,
          userId,
          template: {
            ...(layerOne?.resyncedDefinition ?? definition),
            playbooks: body?.playbooks,
          },
        });
      } catch (err) {
        // Its items keep the template's words; the next update offers them.
        logger.warn(
          { err, workspaceId, packageSlug: identity.packageSlug },
          "template apply: a first install's names in the pod's language were not given (non-fatal)"
        );
      }
    }
    finished = await finish({
      built: outcome === "created",
      pendingVersionStamp,
      pendingPack,
      // What a pending data change is matched on: the definition layer 1
      // re-synced to (the overlay, on a compose). The finisher holds an
      // update's stamp on it, unless a pod admin refused the change.
      ...(admin === "no"
        ? {}
        : { definition: layerOne?.resyncedDefinition ?? definition }),
    });
  }

  const warning =
    finished && finished.state !== "converged"
      ? await unfinishedWarning(
          workspaceId,
          finished,
          identity.packageSlug,
          overlay,
          [
            ...layerOneFailures,
            ...forAdmin,
            ...waiting,
            ...failedItemLines(
              layer2.status === "applied" ? layer2.post : undefined
            ),
          ]
        )
      : finished?.held
        ? dataChangesHeldSentence(identity.packageSlug)
        : null;
  // What a person took away and the update left so: nothing is unfinished.
  const leftOut = [
    ...(layerOne?.leftAsIs ? [layerOne.leftAsIs] : []),
    // A view goes with a type that was passed over: both are said.
    ...[
      ...(layerOne?.built?.notAdded ?? []),
      ...(resync?.passedOver ?? []),
      ...(resync?.notAdded ?? []),
      ...automationsOut.map(
        (name) => `Automation "${name}": it follows a type that was not added`
      ),
    ].map((line) => `Not added: ${line}.`),
    ...refusedMoves.map((line) => `${line.replace(/\.$/, "")}.`),
    ...leftOutLines(layer2.status === "applied" ? layer2.post : undefined),
    // A space just built had nothing to delete.
    ...(outcome === "created"
      ? []
      : madeAgainLines(layer2.status === "applied" ? layer2.post : undefined)),
  ];

  return {
    workspaceId,
    outcome,
    materializeStatus,
    ...(layerOne
      ? { action: layerOne.action, layerOne: withoutLeftOut(layerOne) }
      : {}),
    ...(core.status === "composed"
      ? {
          compose: {
            onto: core.composeTargetWorkspaceId,
            report: withoutLeftOut(core.reconcile),
          },
        }
      : {}),
    dependencies: core.dependencies,
    ...(pendingVersionStamp ? { pendingVersionStamp } : {}),
    layer2,
    finished,
    warning: [...(warning ? [warning] : []), ...leftOut].join(" ") || null,
  };
}

/**
 * The pod's sentence for an apply that did NOT finish — read fresh from the
 * space (`templateApplyWarningFor`, what `synap templates` keeps showing).
 * An unfinished apply always says something: when the read fails, or finds
 * nothing recorded (the record write itself failed), a fixed sentence from
 * what this apply knows stands in. Only an awaiting-approval apply whose
 * proposals were all decided — READ, and found decided — has nothing left to
 * say; a failed read is never that answer.
 */
export async function unfinishedWarning(
  workspaceId: string,
  finished: Pick<FinishTemplateApplyResult, "state">,
  slug: string | undefined,
  /** An overlay pack: the base's record is not its own — never read. */
  overlay = false,
  /** What layer 1 did not converge: said when the space's record is not read. */
  reasons: readonly string[] = []
): Promise<string | null> {
  let read: string | null = null;
  // Nothing read (an overlay, or a read that threw) is never "none pending".
  let unread = overlay;
  try {
    if (!overlay) read = await templateApplyWarningFor(workspaceId);
  } catch (err) {
    unread = true;
    logger.warn(
      { err, workspaceId },
      "template apply: unfinished, and its warning could not be read"
    );
  }
  if (read) return read;
  if (reasons.length > 0)
    return `Not finished: part of ${slug ?? "the template"} did not apply (${reasons.join("; ")}).`;
  if (finished.state === "awaiting-approval")
    return unread
      ? "Waiting for approval of the proposals this update filed."
      : null;
  return slug
    ? `Not finished: run \`synap templates update ${slug}\` to finish ${slug}.`
    : "Not finished: the template apply did not complete.";
}

export interface PreviewTemplateApplyInput {
  userId: string;
  packageSlug?: string;
  /** The version of the body sent: what an apply of it converges to. */
  packageVersion?: string;
  proposalId?: string;
  workspaceName?: string;
  /**
   * An explicit or declared compose target (`resolvePreflightComposeTarget`):
   * the apply composes onto it. `workspaceId` absent = a declared base that is
   * not installed yet (the apply installs it first).
   */
  compose?: { workspaceId?: string };
}

export type TemplateApplyPreview =
  | { action: { kind: "compose" }; workspaceId: string | null }
  | { action: TemplateApplyAction; workspaceId: string | null }
  | {
      action: { kind: "refused" };
      workspaceId: string | null;
      reason: "identity-held";
    };

/**
 * The dry run (`/packages/preflight`): the SAME lookup and the SAME plan an
 * apply would run, with no lock and no write. A space the caller may not
 * write is reported, never thrown.
 */
export async function previewTemplateApply(
  input: PreviewTemplateApplyInput
): Promise<TemplateApplyPreview> {
  if (input.compose)
    return {
      action: { kind: "compose" },
      workspaceId: input.compose.workspaceId ?? null,
    };
  const target = await resolveTarget({
    userId: input.userId,
    proposalId: input.proposalId,
    packageSlug: input.packageSlug,
    workspaceName: input.workspaceName,
    onForeignHolder: "report",
  });
  if (!target.found) {
    if (target.foreignHolder)
      return {
        action: { kind: "refused" },
        workspaceId: target.foreignHolder.existingWorkspaceId,
        reason: "identity-held",
      };
    return { action: { kind: "create" }, workspaceId: null };
  }
  return {
    action: planTemplateApply({
      target: { state: target.state },
      version: input.packageVersion,
    }),
    workspaceId: target.workspaceId,
  };
}
