/**
 * What the pod-care card may offer, DECLARED as data: per condition, the
 * remedies a person can pick, each a sequence of host actions from the host
 * action door's allowlist (`HOST_ACTIONS`, `pod-health/clean-request.ts`).
 * The card machinery (`plan.ts`) and the answer reactor (`index.ts`) read
 * this table and name no remedy: a remedy is added here, never as a branch.
 *
 * Slice one offers only what can run now (decision 9c39c3b4, scope §3):
 * Docker's build cache and old release images. Trimming backups (it needs a
 * fresh sign-in and a new host action) and growing the disk are slices two
 * and three; they are NOT declared until they can run.
 *
 * `frees` names the host's `reclaimable` figures the remedy frees (its
 * estimate, summed), and `freesDisk` the disk label that space sits on: the
 * card promises days only when that disk is the alerting one (`plan.ts`).
 */
import { HOST_ACTIONS, type HostAction } from "../pod-health/clean-request.js";
import type { PodCareCopyKey } from "./copy.js";

/** The host's reclaimable figures a remedy can name as its estimate. */
export const RECLAIMABLE_FIGURES = [
  "buildCacheBytes",
  "imagesReclaimableBytes",
] as const;
export type ReclaimableFigure = (typeof RECLAIMABLE_FIGURES)[number];

export interface PodCareRemedy {
  /** The option's value: what the answer names. Unique per condition. */
  key: string;
  /** Its words (`copy.ts`). */
  label: PodCareCopyKey;
  /** Run in this order, one host request at a time. */
  actions: readonly HostAction[];
  frees: readonly ReclaimableFigure[];
  /** The disk label the freed space sits on. */
  freesDisk: string;
  /** At most one per condition: drawn first, pre-selected. */
  recommended: boolean;
}

export interface PodCareConditionDeclaration {
  /** The alert metrics it answers: every metric key starting with this. */
  metricPrefix: string;
  remedies: readonly PodCareRemedy[];
}

export const POD_CARE_DECLARATIONS: readonly PodCareConditionDeclaration[] = [
  {
    metricPrefix: "disk:",
    remedies: [
      {
        key: "free-docker-cache-and-images",
        label: "podCare.remedy.freeDocker",
        actions: ["prune-build-cache", "prune-old-images"],
        frees: ["buildCacheBytes", "imagesReclaimableBytes"],
        freesDisk: "docker",
        recommended: true,
      },
      {
        key: "free-docker-build-cache",
        label: "podCare.remedy.freeBuildCache",
        actions: ["prune-build-cache"],
        frees: ["buildCacheBytes"],
        freesDisk: "docker",
        recommended: false,
      },
    ],
  },
];

/** The declaration that answers a metric, or null. */
export function declarationFor(
  metric: string,
  declarations: readonly PodCareConditionDeclaration[] = POD_CARE_DECLARATIONS
): PodCareConditionDeclaration | null {
  return declarations.find((d) => metric.startsWith(d.metricPrefix)) ?? null;
}

/**
 * What is wrong with a declaration table; [] when it can be used. A remedy
 * the host door would refuse (an action off the allowlist, a restart that
 * names no service) is a problem, never silently offered.
 */
export function declarationProblems(
  declarations: readonly PodCareConditionDeclaration[]
): string[] {
  const problems: string[] = [];
  for (const d of declarations) {
    const keys = new Set<string>();
    if (d.remedies.length === 0 || d.remedies.length > 8)
      problems.push(`${d.metricPrefix}: 1 to 8 remedies`);
    if (d.remedies.filter((r) => r.recommended).length > 1)
      problems.push(`${d.metricPrefix}: at most one recommended remedy`);
    for (const r of d.remedies) {
      if (keys.has(r.key)) problems.push(`${r.key}: duplicate key`);
      keys.add(r.key);
      if (r.actions.length === 0) problems.push(`${r.key}: no action`);
      for (const a of r.actions) {
        if (!(HOST_ACTIONS as readonly string[]).includes(a))
          problems.push(`${r.key}: ${a} is not a host action`);
        if (a === "restart-service")
          problems.push(`${r.key}: restart-service needs a service`);
      }
    }
  }
  return problems;
}
