/**
 * reconcileInstalledPacks — boot convergence for the OVERLAY packs a workspace
 * carries in `settings.installedPacks` (composed packs, `--onto` attaches onto
 * an identified workspace, D8 packs layered onto their primary domain).
 *
 * The boot pass reconciles ONE template per workspace — its identity
 * (`packageSlug`). A pack layered onto that workspace (business-model on
 * Foundation, grants on Operations, enterprise-os on its primary domain) was
 * invisible to it: no update to the pack could ever reach the workspace, and
 * nothing claimed otherwise only because nothing was recorded. This pass
 * re-syncs each recorded pack the same way the compose door installed it:
 *   - layer 1 ADDITIVELY through `reconcileWorkspaceFromDefinition` with the
 *     base's shell stripped (`overlayDefinitionForIdentifiedBase`) — never the
 *     pack's identity;
 *   - its playbooks through `reconcileWorkspacePlaybooksToTemplate` (source-
 *     linked 3-way merge; owner edits reported, never overwritten);
 *   - then — and ONLY when both converged, and the pack declares no other
 *     layer-2 kind (rules, skills, capabilities… which this pass does not
 *     apply) — the ledger entry's `version` advances to the version just
 *     reconciled, through the one finisher's boot channel
 *     (`finishBootConvergence`; invariant 1: the stamp asserts only what was
 *     checked).
 *
 * An extension switched OFF on the space is not touched: this pass would bring
 * back what switching it off hid.
 *
 * Non-fatal per pack. A pack whose template cannot be resolved (retired,
 * private, cache miss, a profile/view pack recorded by the browser) is skipped,
 * its ledger untouched — and the skip SAYS WHY, through the same catalog
 * standing template health reports (`classifyTemplateLifecycle`): retired
 * (and by what), not in the catalog, or catalog unknown. A catalog that could
 * not be read is `unknown`, never "not there".
 */

import { createLogger } from "@synap-core/core";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import {
  isPackOff,
  layerOneUnconvergedLines,
  readTemplateState,
  reconcileWorkspaceFromDefinition,
  type ReconcileReport,
  templateNamesOffered,
  templateWaits,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import {
  finishBootConvergence,
  type BootConvergedTemplate,
} from "./template-apply-finisher.js";
import { overlayDefinitionForIdentifiedBase } from "./compose-overlay.js";
import {
  playbookReportConverged,
  reconcileWorkspacePlaybooksToTemplate,
} from "./playbooks/reconcile-installed-playbooks.js";
import type { ResolvedWorkspaceTemplate } from "./capabilities/resolve-workspace-template.js";
import { installedForStart } from "./template-apply/installed-template.js";
import { leaveAsIsAtStart } from "./template-apply/start-left-as-is.js";
import "./template-apply/write-template-document-body.js";
import { labelUnlabelledRows } from "./extensions/label-unlabelled.js";
import {
  classifyTemplateLifecycle,
  type TemplateCatalogView,
  type TemplateLifecycle,
} from "./template-health.js";

const logger = createLogger({ module: "reconcile-installed-packs" });

export interface InstalledPackReconcileOutcome {
  slug: string;
  /** `off` = switched off on this space: nothing was read or applied. */
  status: "reconciled" | "skipped" | "partial" | "failed" | "off";
  version?: string;
  reason?: string;
  /** Skipped only: the overlay's catalog standing, the same one template health shows. */
  lifecycle?: TemplateLifecycle;
  /** Skipped + retired only: the live slug the catalog names as its replacement. */
  replacedBy?: string | null;
  /** This start wrote the record of what the extension gave (`ReconcileReport`). */
  recorded?: ReconcileReport["recorded"];
  playbooks?: {
    missing: string[];
    failed: number;
    /** Changes queued for review, not applied — withhold the stamp. */
    proposed: number;
    ownerOwned: string[];
    /**
     * Who-runs-it changes the template made that a person keeps or drops
     * (`<playbook>.runner`, `<playbook>.stages.<key>.runner`): never applied
     * by this pass, the pod owns its runners.
     */
    held: string[];
  };
}

export async function reconcileInstalledPacks(opts: {
  workspaceId: string;
  ownerId: string;
  settings: Record<string, unknown> | null;
  /** The cache-first resolver (injected so boot can share its per-slug memo). */
  resolve: (slug: string) => Promise<ResolvedWorkspaceTemplate | null>;
  /** The profiles this pod start created so far (`ReconcileOptions`). */
  createdInPass?: Set<string>;
  /**
   * The template catalog view (`resolveTemplateCatalog`) used to say WHY an
   * overlay did not resolve. `null` = the caller's read of it FAILED — every
   * skip then reads "catalog unknown", never "not in the catalog".
   */
  catalog: TemplateCatalogView | null;
  now?: string;
}): Promise<InstalledPackReconcileOutcome[]> {
  const state = readTemplateState(opts.settings);
  const ledger = state?.packs ?? [];
  if (ledger.length === 0) return [];
  const now = opts.now ?? new Date().toISOString();
  const identity = state?.slug ?? null;
  const out: InstalledPackReconcileOutcome[] = [];
  /**
   * Packs whose layer 1 + playbooks converged at a new version — the finisher
   * records the version only when that covers every layer-2 kind the pack
   * declares (`finishBootConvergence`).
   */
  const advanced: Array<BootConvergedTemplate & { slug: string }> = [];

  for (const entry of ledger) {
    const slug = entry.slug;
    if (slug === identity) continue;
    if (isPackOff(entry)) {
      out.push({
        slug,
        status: "off",
        ...(entry.off && "unreadable" in entry.off
          ? { reason: "switched off, but its off record cannot be read" }
          : {}),
      });
      continue;
    }
    try {
      const resolved = await opts.resolve(slug);
      if (!resolved) {
        out.push(unresolvedOverlay(slug, opts.catalog));
        continue;
      }
      if (
        leaveAsIsAtStart({
          workspaceId: opts.workspaceId,
          slug,
          resolved,
          recordedVersion: entry.version,
          state,
        })
      ) {
        out.push(unresolvedOverlay(slug, opts.catalog));
        continue;
      }
      const installed = await installedForStart({
        workspaceId: opts.workspaceId,
        slug,
        resolved,
        layer: overlayDefinitionForIdentifiedBase,
      });
      const report = await reconcileWorkspaceFromDefinition({
        validateFlow: unfilteredAiFanoutError,
        workspaceId: opts.workspaceId,
        userId: opts.ownerId,
        definition: overlayDefinitionForIdentifiedBase(
          resolved.workspaceDefinition as unknown as WorkspaceDefinitionInput
        ),
        mergeCapabilities: true,
        installedByPackage: slug,
        createdInPass: opts.createdInPass,
        ...installed,
      });
      const recorded = report.recorded ? { recorded: report.recorded } : {};
      const pb = await reconcileWorkspacePlaybooksToTemplate({
        workspaceId: opts.workspaceId,
        userId: opts.ownerId,
        templatePlaybooks:
          (resolved.packageDefinition.playbooks as unknown[] | undefined) ?? [],
        packageSlug: slug,
        packageVersion: resolved.version ?? null,
        installedAt: now,
      });
      const playbooks = {
        missing: pb.missing,
        failed: pb.failed.length,
        proposed: pb.results.filter((r) => r.kind === "proposed").length,
        ownerOwned: pb.results.flatMap((r) =>
          r.ownerOwned.map((f) => `${r.name}.${f}`)
        ),
        held: pb.results.flatMap((r) => r.held.map((f) => `${r.name}.${f}`)),
      };
      if (!playbookReportConverged(pb)) {
        out.push({ slug, status: "partial", playbooks, ...recorded });
        continue; // stamp withheld — failed, or only PROPOSED (not applied)
      }
      // A lifecycle the pack declares that layer 1 could not declare did not
      // converge either: same hold, said with its reasons.
      const lifecycleRefusals = layerOneUnconvergedLines(report);
      if (lifecycleRefusals.length > 0) {
        out.push({
          slug,
          status: "partial",
          reason: lifecycleRefusals.join("; "),
          playbooks,
          ...recorded,
        });
        continue;
      }
      // What the pack changed waits for an update a person accepts, and the
      // version must not claim it.
      const namesOffered = [
        ...templateNamesOffered(report),
        ...templateWaits(report, state?.declinedItems),
      ];
      if (namesOffered.length > 0) {
        out.push({
          slug,
          status: "partial",
          reason: `Waits for the update: ${namesOffered.join("; ")}`,
          playbooks,
          ...recorded,
        });
        continue;
      }
      if (resolved.version && resolved.version !== entry.version) {
        advanced.push({
          slug,
          version: resolved.version,
          templatePackage: resolved.packageDefinition,
          converged: ["playbooks"],
        });
      }
      out.push({
        slug,
        status: "reconciled",
        version: resolved.version,
        playbooks,
        ...recorded,
      });
    } catch (err) {
      out.push({
        slug,
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Through the ONE finisher's boot channel, onto the ledger as stored NOW
  // under the template-state writer's row lock — a pack recorded meanwhile is
  // kept, never overwritten.
  await finishBootConvergence({
    workspaceId: opts.workspaceId,
    userId: opts.ownerId,
    packs: advanced,
  });
  // Old rows of these packs that can be PROVED theirs get the package label,
  // so the extension's switch follows them by it and not by their name. Every
  // boot, whether a pack's version moved or not (idempotent: a labelled row is
  // never read again); a pack that is off or cannot be read is not reconciled
  // above, but the pass still counts what it declares. Never fails the boot.
  try {
    const labelled = await labelUnlabelledRows(opts.workspaceId, {
      resolve: opts.resolve,
    });
    if (labelled.labelled.length > 0)
      logger.info(
        { workspaceId: opts.workspaceId, labelled: labelled.labelled },
        "Old extension rows labelled with their package"
      );
  } catch (err) {
    logger.warn(
      { err, workspaceId: opts.workspaceId },
      "Labelling old extension rows failed (non-fatal)"
    );
  }
  return out;
}

/** A skipped overlay, with WHY it did not resolve — from the catalog standing. */
export function unresolvedOverlay(
  slug: string,
  catalog: TemplateCatalogView | null
): InstalledPackReconcileOutcome {
  if (!catalog) {
    return {
      slug,
      status: "skipped",
      lifecycle: "unknown",
      replacedBy: null,
      reason: "catalog unknown: the template catalog could not be read",
    };
  }
  const { lifecycle, replacedBy } = classifyTemplateLifecycle(slug, catalog);
  const reason =
    lifecycle === "retired"
      ? replacedBy
        ? `retired, replaced by "${replacedBy}"`
        : "retired, no replacement"
      : lifecycle === "unlisted"
        ? "not in the template catalog"
        : lifecycle === "unknown"
          ? "catalog unknown: the last template sync was not provably complete"
          : "in the catalog, but its definition could not be fetched";
  return { slug, status: "skipped", lifecycle, replacedBy, reason };
}
