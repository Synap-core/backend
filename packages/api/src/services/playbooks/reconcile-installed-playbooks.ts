/**
 * reconcile-installed-playbooks — converge package-installed playbooks to their
 * template (the effectful half of `playbook-market-source.ts`).
 *
 * Two callers, one engine:
 *  - the package applier's REUSE branch (`package-apply-post-workspace.ts`): a
 *    re-install / version update of a package now reaches the playbook it
 *    already installed instead of silently reusing it as-is;
 *  - the boot pass (`apps/api/src/startup/reconcile-workspaces-to-templates.ts`)
 *    for every workspace's base template and every pack recorded in
 *    `settings.installedPacks` — so a playbook installed by ANY door (including
 *    the browser/loop door, which stamps nothing) is adopted and converged.
 *
 * Every write goes through the GOVERNED `playbooks.update` caller (never a raw
 * UPDATE), exactly like the standalone-config reconcile. Owner-edited fields are
 * reported, never overwritten. Tracks are never touched (they run off their own
 * `definition_snapshot`). Non-fatal per row.
 *
 * Boot does NOT create a playbook the template added after install: creation
 * needs grant resolution and an install context — that is the apply door's job
 * (`POST /packages/apply` creates it, also on a same-version re-apply). Such a
 * playbook is reported `missing`, and a `missing` playbook WITHHOLDS the version
 * stamp (`playbookReportConverged`): a stamp that claimed the template while a
 * playbook it declares was never created would make the next apply short-circuit
 * as up to date, and the playbook would reach the pod never.
 *
 * A template playbook the OWNER archived is not missing: it is reported
 * `ownerArchived`, never recreated by the apply door, and does not withhold the
 * stamp (`findArchivedTemplatePlaybookRow` is the one lookup both use).
 */

import type { Context } from "../../types/context.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { planPlaybookReconcile } from "./playbook-market-source.js";
import {
  findArchivedTemplatePlaybookRow,
  findTemplatePlaybookRow,
  withSureFormerNames,
} from "./template-playbook-names.js";
import type { TemplateNameChange } from "@synap/database";

export interface InstalledPlaybookReconcileResult {
  playbookId: string;
  name: string;
  kind:
    | "up-to-date"
    | "updated"
    | "adopted"
    | "foreign"
    | "proposed"
    /** `atStart` only: it changes when the playbook starts, so it all waits. */
    | "held";
  applied: string[];
  ownerOwned: string[];
  /**
   * Who-runs-it changes the template made that were NOT applied (the pod
   * owns its runners): `runner` or `stages.<key>.runner`, each a keep-or-drop
   * line for a person (`planPlaybookReconcile`).
   */
  held: string[];
  /** `proposed` only: the review the change waits on. */
  proposalId?: string;
}

/** Reconcile ONE installed row against its template element. */
export async function reconcileInstalledPlaybook(args: {
  ctx: Context;
  row: Record<string, unknown>;
  templateElement: unknown;
  packageSlug: string;
  packageVersion: string | null;
  installedAt: string;
  dryRun?: boolean;
  /**
   * A pod start, nobody accepting anything: a change to when the playbook
   * starts (which compiles into live automations) is not written. The row and
   * its baseline stay, so the update a person accepts still brings it.
   */
  atStart?: boolean;
}): Promise<InstalledPlaybookReconcileResult> {
  const plan = planPlaybookReconcile(args);
  const base = {
    playbookId: args.row.id as string,
    name: (args.row.name as string) ?? "",
    applied: plan.applied,
    ownerOwned: plan.ownerOwned,
    held: plan.held,
  };
  if (args.atStart && changesWhatStartsIt(args.row, plan.patch)) {
    return {
      ...base,
      applied: [],
      held: [...plan.held, "activators"],
      kind: "held",
    };
  }
  const needsWrite = Object.keys(plan.patch).length > 0 || !!plan.metadata;
  if (plan.kind === "foreign" || !needsWrite || args.dryRun) {
    // Nothing to write — but the declared activators may still owe a rule (a
    // denied/failed compile on an earlier pass, a rule its owner deleted).
    // Converge them; the write path below does it inside `playbooks.update`.
    if (plan.kind !== "foreign" && !args.dryRun) {
      await convergeActivators(base.playbookId, args.ctx, args.atStart);
    }
    return { ...base, kind: plan.kind };
  }
  const { playbooksRouter } = await import("../../routers/playbooks.js");
  const res = (await playbooksRouter.createCaller(args.ctx).update({
    id: base.playbookId,
    ...plan.patch,
    ...(plan.metadata ? { metadata: plan.metadata } : {}),
  } as Parameters<
    ReturnType<typeof playbooksRouter.createCaller>["update"]
  >[0])) as { status?: string; proposalId?: string | null };
  if (res?.status === "proposed")
    return {
      ...base,
      kind: "proposed",
      ...(res.proposalId ? { proposalId: res.proposalId } : {}),
    };
  return { ...base, kind: plan.kind };
}

/**
 * Would writing `patch` make `playbooks.update` compile activators? It does on
 * any `subjectProfile` write (they live inside it); with none before or after,
 * and no retired schedule to fold into one, there is nothing to compile.
 */
function changesWhatStartsIt(
  row: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!("subjectProfile" in patch)) return false;
  return (
    (row.schedule !== null && row.schedule !== undefined) ||
    [row.subjectProfile, patch.subjectProfile].some((sp) => {
      const p = readPlaybookProcess(sp);
      return p.activatorsInvalid || p.activators.length > 0;
    })
  );
}

/** Non-fatal (the ONE wrapper): an activator pass never fails the reconcile. */
async function convergeActivators(
  playbookId: string,
  ctx: Context,
  atStart?: boolean
) {
  const userId = ctx.userId;
  if (!userId) return; // no actor to attribute a rule to — the next write converges
  const { convergePlaybookActivatorsSafely } =
    await import("./playbook-activators.js");
  await convergePlaybookActivatorsSafely({
    playbookId,
    userId,
    ...(atStart ? { atStart } : {}),
  });
}

export interface WorkspacePlaybooksReconcileReport {
  results: InstalledPlaybookReconcileResult[];
  /** Template playbooks with no row in the workspace (the apply door creates them). */
  missing: string[];
  /** Template playbooks the owner archived — respected, never recreated. */
  ownerArchived: string[];
  /** Rows whose reconcile threw — reported, never fatal. */
  failed: Array<{ name: string; error: string }>;
  /** Names the template changed. This pass writes none: a rename is `offered`. */
  names?: TemplateNameChange[];
  /**
   * Playbooks this template takes over from another one, still there: they
   * wait for the person, so the stamp does too.
   */
  moves?: string[];
}

/**
 * Did this workspace's playbooks CONVERGE? The only question a version stamp may
 * answer (backend-rules invariant 1: never stamp a marker you did not earn).
 * A `proposed` row is a change QUEUED for review, not applied — counting it as
 * converged advanced the stamp and re-filed the proposal every boot. A
 * `missing` playbook was never created, so it is not converged either (an
 * owner-archived one is not missing), and a `held` one waits for a person. Every
 * stamping caller (the installed-packs ledger, the boot base-template pass)
 * asks this one predicate.
 */
export function playbookReportConverged(
  report: Pick<
    WorkspacePlaybooksReconcileReport,
    "results" | "failed" | "missing" | "names" | "moves"
  >
): boolean {
  return (
    // A rename waits for an accepted update: a stamp would hide that update.
    !(report.names ?? []).some((n) => n.outcome === "offered") &&
    !report.moves?.length &&
    report.failed.length === 0 &&
    report.missing.length === 0 &&
    report.results.every((r) => r.kind !== "proposed" && r.kind !== "held")
  );
}

/**
 * Reconcile every playbook a template declares into ONE workspace. `workspaceId`
 * null = the pod-wide rows (a pack's project-scope methods). Its callers are
 * the pod-start passes (a space's template, its packs), so it runs `atStart`.
 */
export async function reconcileWorkspacePlaybooksToTemplate(args: {
  workspaceId: string | null;
  /** Governed-write attribution: the workspace owner (or the installing user). */
  userId: string;
  templatePlaybooks: unknown[];
  packageSlug: string;
  packageVersion: string | null;
  installedAt: string;
  dryRun?: boolean;
}): Promise<WorkspacePlaybooksReconcileReport> {
  const report: WorkspacePlaybooksReconcileReport = {
    results: [],
    missing: [],
    ownerArchived: [],
    failed: [],
  };
  if (args.templatePlaybooks.length === 0) return report;
  const { db } = await import("@synap/database");
  const ctx = {
    db,
    authenticated: true,
    userId: args.userId,
    workspaceId: args.workspaceId,
    workspaceRole: "owner",
    // Read by `playbooks.update`: its activator pass starts nothing.
    atStart: true,
  } as unknown as Context;

  const { planItemMoves, withoutItemsElsewhere } =
    await import("../template-apply/template-item-moves.js");
  const { moves } = args.workspaceId
    ? await planItemMoves({
        workspaceId: args.workspaceId,
        packageSlug: args.packageSlug,
        playbooks: args.templatePlaybooks,
      })
    : { moves: [] };
  report.moves = moves.map((m) => m.from);
  const templatePlaybooks = await withSureFormerNames(
    withoutItemsElsewhere({ playbooks: args.templatePlaybooks }, moves)
      .playbooks
  );
  const { readTemplateNames, stampTemplateNames } =
    await import("@synap/database");
  const names = await readTemplateNames(db, {
    workspaceId: args.workspaceId,
    packageSlug: args.packageSlug,
    // As the template wrote them: names it cannot read are said there.
    template: { playbooks: args.templatePlaybooks },
  });
  report.names = names.changes;

  for (const el of templatePlaybooks) {
    const name =
      el && typeof el === "object"
        ? ((el as { name?: unknown }).name as string | undefined)
        : undefined;
    if (!name) continue;
    try {
      const ref = {
        workspaceId: args.workspaceId,
        packageSlug: args.packageSlug,
        element: el,
      };
      const row = await findTemplatePlaybookRow(ref);
      if (!row) {
        if (args.workspaceId && (await findArchivedTemplatePlaybookRow(ref))) {
          report.ownerArchived.push(name);
        } else {
          report.missing.push(name);
        }
        continue;
      }
      report.results.push(
        await reconcileInstalledPlaybook({
          ctx,
          row: row as unknown as Record<string, unknown>,
          templateElement: el,
          packageSlug: args.packageSlug,
          packageVersion: args.packageVersion,
          installedAt: args.installedAt,
          dryRun: args.dryRun,
          atStart: true,
        })
      );
    } catch (err) {
      report.failed.push({
        name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // A start records no name: a person may have given it. The key it does, on
  // the package's own playbooks it left nothing waiting for: their version
  // counts as reached, so no update would bring it.
  const reached = new Set(
    report.results
      .filter((r) => r.kind === "up-to-date" || r.kind === "updated")
      .map((r) => r.playbookId)
  );
  const unkeyed = names.unkeyed.filter((k) => reached.has(k.rowId));
  if (!args.dryRun && unkeyed.length > 0)
    await stampTemplateNames(db, { unstamped: [], unkeyed });
  return report;
}
