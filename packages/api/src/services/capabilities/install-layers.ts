/**
 * install-layers — the ONE derivation of `InstallLayerReport[]` from an
 * `applyPackagePostWorkspace` result bag.
 *
 * WHY THIS EXISTS. A package install has two layers, and layer 2
 * (capabilities / playbooks / automations / loops / cells / action placements)
 * can fail at TWO different granularities:
 *
 *   • WHOLE-LAYER — `applyPackagePostWorkspace` threw. The applier stamps
 *     `provisioningStatus:"failed"` into `workspace.settings` before rethrowing,
 *     so this half is durably recorded; the callers turn it into a `failed`
 *     layer entry themselves (they hold the error).
 *   • PER-ITEM — the applier catches each item individually and records
 *     `{status:"error", message}` in its RESULT BAG rather than throwing. This
 *     half was invisible on every door: `market.install` returned the bag
 *     verbatim (nothing reads item statuses) and `createFromDefinition`
 *     discarded it entirely. An install where every capability errored returned
 *     a clean, resolved payload.
 *
 * This module reads the bag and reports the second half. It is pure — no db, no
 * clock, no logger — so both doors can call it and neither can drift into its
 * own copy of the walk.
 *
 * SHAPE, NOT A SECOND SHAPE. The output is `InstallLayerReport` from
 * `@synap/database` (the K8s `status.conditions[]` prior art), which is the same
 * type `createFromDefinition` returns in `layers[]` and the same type
 * `ReconcileReport.layers` carries. There is deliberately no per-door variant.
 */

import type { InstallLayerReport } from "@synap/database";

/**
 * An item the applier reports on: `{status, message?}`, possibly identified.
 *
 * THE IDENTIFIER LIVES UNDER TWO KEYS, and this was read from one producer and
 * asserted over all of them once already. Verified against every
 * `status:"error"` site in `package-apply-post-workspace.ts`:
 *   • `key`  — capabilities (:471, :489), loops (:730), cells (:771, :800)
 *   • `name` — automations (:595), playbooks (:706)
 *   • neither — `projectLink` (:908) is a SCALAR,
 *     one per bag, so the bag key alone already identifies it.
 * Both are read below; a new bag must add its identifier field here too.
 */
export interface AppliedItem {
  status?: unknown;
  message?: unknown;
  name?: unknown;
  key?: unknown;
  /**
   * An `error` item that waits on the person, not on a retry: a capability
   * whose key or account was not given (`SetupRequiredError`), or an
   * automation that runs its verbs. Still not landed.
   */
  needsSetup?: unknown;
}

function isErrorItem(value: unknown): value is AppliedItem {
  return (
    !!value &&
    typeof value === "object" &&
    (value as AppliedItem).status === "error"
  );
}

/** An errored item's name (when it has one) and why it did not apply. */
export function layerItemParts(item: AppliedItem): {
  name: string;
  why: string;
} {
  const identifier =
    typeof item.name === "string" && item.name
      ? item.name
      : typeof item.key === "string" && item.key
        ? item.key
        : "";
  return {
    name: identifier,
    why:
      typeof item.message === "string" && item.message
        ? item.message
        : "failed",
  };
}

/** `<bagKey>[:<item name>]: <message>` — enough for an operator to act on. */
export function describeLayerItem(bagKey: string, item: AppliedItem): string {
  const { name, why } = layerItemParts(item);
  return `${bagKey}${name ? `:${name}` : ""}: ${why}`;
}

/**
 * Walk a post-workspace result bag and report a `post-workspace` FAILED layer
 * when any item inside it errored. Returns `[]` when everything applied —
 * absent means "nothing failed", never "unknown" (`InstallLayerReport`'s
 * contract).
 *
 * Only ERRORS are summarized. A successful layer is not reported as an
 * `applied` entry: `layers[]` is an exception channel, and emitting a row per
 * clean install would make "layers is non-empty" stop meaning "something is
 * wrong" — which is the only thing every consumer needs to branch on.
 */
export function summarizePostWorkspaceLayers(
  bag: Record<string, unknown> | null | undefined
): InstallLayerReport[] {
  const failures = failedItemLines(bag);
  if (failures.length === 0) return [];
  return [
    {
      layer: "post-workspace",
      status: "failed",
      message: `${failures.length} item(s) failed to apply — ${failures.join("; ")}`,
    },
  ];
}

/** One line per item of the bag that errored, with its name and why. */
export function failedItemLines(
  bag: Record<string, unknown> | null | undefined
): string[] {
  const failures: string[] = [];
  for (const [key, value] of Object.entries(bag ?? {})) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isErrorItem(item)) failures.push(describeLayerItem(key, item));
      }
    } else if (isErrorItem(value)) {
      failures.push(describeLayerItem(key, value));
    }
  }
  return failures;
}

/**
 * One line per automation of a capability made in a space where nobody can
 * tell whether a person had deleted it: the capability is the pod's, and this
 * space is not on its record yet (`automations-given`). From now on it is.
 */
export function madeAgainLines(
  bag: Record<string, unknown> | null | undefined
): string[] {
  const caps = Array.isArray(bag?.capabilities) ? bag.capabilities : [];
  return (
    caps as Array<{
      created?: { automations?: Array<{ name: string; untold?: true }> };
    }>
  ).flatMap((c) =>
    (c.created?.automations ?? [])
      .filter((a) => a.untold)
      .map(
        (a) =>
          `Automation "${a.name}" was made in this space. If you had deleted it, delete it again: it then stays away.`
      )
  );
}

/**
 * One line per button the update left out because the person took away what it
 * calls, and per installed capability it left alone that makes something this
 * space does not have.
 */
export function leftOutLines(
  bag: Record<string, unknown> | null | undefined
): string[] {
  const buttons = Array.isArray(bag?.buttons) ? bag.buttons : [];
  const caps = Array.isArray(bag?.capabilities) ? bag.capabilities : [];
  return [
    ...(buttons as AppliedItem[]).flatMap((b) =>
      b.status === "kept" ? [`Button "${b.name}" left out: ${b.message}`] : []
    ),
    ...(caps as AppliedItem[]).flatMap((c) =>
      c.status === "kept" && c.message
        ? [
            `"${c.name}" was already installed and stays as it is: ${c.message}.`,
          ]
        : []
    ),
  ];
}

/**
 * A track template this install made startable — a playbook the applier
 * created or reused with `scope: "project"` and a real row id.
 */
export interface InstalledTrackTemplate {
  playbookId: string;
  name: string;
}

/**
 * The project-scope playbooks in an `applyPackagePostWorkspace` result bag —
 * what a client offers to "Start on a project…" after an install (offered,
 * never auto-started: from-intent.md). Pure, like `summarizePostWorkspaceLayers`,
 * so every install door reads the bag the same way.
 *
 * Only rows with an id: a `proposed` playbook has none yet (nothing to start),
 * and an `error` row reports through `layers[]` instead. `[]` means "this
 * install made no track template startable" — a failed layer is `layers[]`'s
 * fact, not this one's.
 */
export function installedTrackTemplates(
  bag: { playbooks?: unknown } | null | undefined
): InstalledTrackTemplate[] {
  const list = bag?.playbooks;
  if (!Array.isArray(list)) return [];
  const out: InstalledTrackTemplate[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const pb = item as Record<string, unknown>;
    if (pb.scope !== "project") continue;
    if (pb.status === "error") continue;
    if (typeof pb.playbookId !== "string" || !pb.playbookId) continue;
    if (typeof pb.name !== "string") continue;
    out.push({ playbookId: pb.playbookId, name: pb.name });
  }
  return out;
}

/**
 * Did layer 2 actually LAND? True only when no item in the bag errored AND no
 * item is still `proposed` (a governed write that filed a proposal created
 * nothing yet). This is what a template version stamp may assert: the ONE
 * finisher (`finishTemplateApply`) stamps `settings.packageVersion` only when
 * this holds — otherwise the stamp
 * would claim a playbook the next `market update` then never re-sends. The
 * same rule boot's playbook report applies (`playbookReportConverged`: no
 * failed, no missing, nothing proposed).
 */
export function postWorkspaceLayersConverged(
  bag: Record<string, unknown> | null | undefined
): boolean {
  if (summarizePostWorkspaceLayers(bag).length > 0) return false;
  for (const value of Object.values(bag ?? {})) {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (
        item &&
        typeof item === "object" &&
        (item as AppliedItem).status === "proposed"
      ) {
        return false;
      }
    }
  }
  return true;
}
