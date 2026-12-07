/**
 * The pod-care card, PURE: from the pod health evaluation and the host's
 * readings to the conditions worth a card, the remedies that can run now, and
 * the card's words. No database, no file, no clock.
 *
 * THE DAYS RULE (decision 9c39c3b4, scope §5 "disk mounts unknown"): an
 * option says how many days it buys ONLY when the space it frees is on the
 * alerting disk. The host lists the deploy dir (`data`) and Docker's root
 * (`docker`); when they are one filesystem it keeps the first and lists the
 * other in `mergedLabels` (`host-readings.ts`). So the disk is the SAME when
 * the remedy frees the alerting label itself, or when the remedy's label was
 * merged and only the alerting disk is left. Anything else is "unknown",
 * never "different" (two figures sampled a moment apart can differ on one
 * filesystem): the option states what it frees and that the days are not
 * known. A number is never invented.
 */
import type { AlertLevel, Evaluation } from "../pod-health/evaluate.js";
import type { HostReadingsRead } from "../pod-health/host-readings.js";
import { formatBytes } from "@synap-core/types/value-format";
import { podCareText } from "./copy.js";
import {
  declarationFor,
  POD_CARE_DECLARATIONS,
  type PodCareConditionDeclaration,
  type PodCareRemedy,
} from "./remedies.js";

export type CareLevel = Exclude<AlertLevel, "ok">;

const RANK: Record<AlertLevel, number> = { ok: 0, warning: 1, critical: 2 };
export const levelAbove = (a: AlertLevel, b: AlertLevel | null): boolean =>
  RANK[a] > (b ? RANK[b] : 0);

/** One alerting disk, as the tick saw it. */
export interface DiskCondition {
  metric: string;
  label: string;
  level: AlertLevel;
  usedPct: number | null;
  availBytes: number | null;
  daysLeft: number | null;
  growthBytesPerDay: number | null;
}

/** What the host's FRESH sample says about its disks and what can be freed. */
export interface HostDiskFacts {
  keptLabels: string[];
  mergedLabels: string[];
  reclaimable: {
    buildCacheBytes: number | null;
    imagesReclaimableBytes: number | null;
  } | null;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/**
 * The disk conditions of an evaluation, and the host facts when its sample is
 * fresh. `facts` null = the readings cannot be believed now (stale, absent,
 * unreadable): nothing is filed, refreshed or retired on them.
 */
export function diskConditionsOf(read: {
  evaluation: Evaluation;
  host: HostReadingsRead;
}): { conditions: DiskCondition[]; facts: HostDiskFacts | null } {
  const { evaluation, host } = read;
  const conditions: DiskCondition[] = [];
  for (const [metric, m] of Object.entries(evaluation.state.metrics)) {
    if (!declarationFor(metric)) continue;
    const reading = evaluation.readings.find((r) => r.key === metric);
    conditions.push({
      metric,
      label: reading?.label ?? metric.slice(metric.indexOf(":") + 1),
      level: m.level,
      usedPct: reading?.value ?? null,
      availBytes: num(reading?.detail.availBytes),
      daysLeft: num(reading?.detail.daysLeft),
      growthBytesPerDay: num(reading?.detail.growthBytesPerDay),
    });
  }
  const facts =
    evaluation.hostState === "fresh" && host.read === "ok"
      ? {
          keptLabels: host.resources.disks.map((d) => d.label),
          mergedLabels: [...host.resources.mergedLabels],
          reclaimable: evaluation.reclaimable
            ? {
                buildCacheBytes: evaluation.reclaimable.buildCacheBytes,
                imagesReclaimableBytes:
                  evaluation.reclaimable.imagesReclaimableBytes,
              }
            : null,
        }
      : null;
  return { conditions, facts };
}

/** Whether a remedy frees the alerting disk: "same", else "unknown". */
export function sameDisk(
  conditionLabel: string,
  freesDisk: string,
  facts: Pick<HostDiskFacts, "keptLabels" | "mergedLabels">
): "same" | "unknown" {
  if (conditionLabel === freesDisk) return "same";
  if (
    facts.mergedLabels.includes(freesDisk) &&
    facts.keptLabels.length === 1 &&
    facts.keptLabels[0] === conditionLabel
  )
    return "same";
  return "unknown";
}

/** What a remedy would free, from the host's figures; null = not said. */
export function estimateOf(
  remedy: Pick<PodCareRemedy, "frees">,
  reclaimable: HostDiskFacts["reclaimable"]
): number | null {
  if (!reclaimable) return null;
  let total = 0;
  for (const f of remedy.frees) {
    const v = reclaimable[f];
    if (v === null) return null;
    total += v;
  }
  return total;
}

/** Days bought, or null when they cannot be told honestly. */
export function daysBought(
  same: "same" | "unknown",
  estimate: number | null,
  growthBytesPerDay: number | null
): number | null {
  if (same !== "same" || estimate === null) return null;
  if (growthBytesPerDay === null || growthBytesPerDay <= 0) return null;
  return Math.floor(estimate / growthBytesPerDay);
}

export interface OfferedRemedy {
  remedy: PodCareRemedy;
  estimate: number | null;
  description: string;
}

/**
 * The remedies that can run now, recommended first. A remedy whose estimate
 * the host says is 0 frees nothing and is not offered; an unknown estimate is
 * offered, saying so.
 */
export function offeredRemedies(
  condition: DiskCondition,
  facts: HostDiskFacts,
  declaration: PodCareConditionDeclaration
): OfferedRemedy[] {
  const out: OfferedRemedy[] = [];
  for (const remedy of declaration.remedies) {
    const estimate = estimateOf(remedy, facts.reclaimable);
    if (estimate === 0) continue;
    const same = sameDisk(condition.label, remedy.freesDisk, facts);
    const days = daysBought(same, estimate, condition.growthBytesPerDay);
    const freed = estimate === null ? "" : formatBytes(estimate);
    const description =
      estimate === null
        ? podCareText("podCare.option.unknown")
        : days !== null
          ? podCareText("podCare.option.days", { freed, days })
          : same === "same"
            ? podCareText("podCare.option.notGrowing", { freed })
            : podCareText("podCare.option.noDays", { freed });
    out.push({ remedy, estimate, description });
  }
  return out.sort(
    (a, b) => Number(b.remedy.recommended) - Number(a.remedy.recommended)
  );
}

/** The card's "why": the condition, in numbers the server measured. */
export function diskWhy(c: DiskCondition): string {
  const disk = c.label;
  const free = c.availBytes === null ? null : formatBytes(c.availBytes);
  if (
    c.daysLeft !== null &&
    free !== null &&
    c.growthBytesPerDay !== null &&
    c.growthBytesPerDay > 0
  )
    return podCareText("podCare.disk.why.forecast", {
      disk,
      days: c.daysLeft,
      free,
      rate: formatBytes(c.growthBytesPerDay),
    });
  const pct = Math.round(c.usedPct ?? 0);
  return free !== null
    ? podCareText("podCare.disk.why.free", { disk, pct, free })
    : podCareText("podCare.disk.why.full", { disk, pct });
}

/**
 * The ask. `presentation: "recommendation"` is lane A's opt-in flag for the
 * recommendation layout (decision 9c39c3b4); until its contract lands it is
 * carried as plain data, and a surface that does not know it draws the
 * choose as it always did.
 */
export function diskAsk(offered: OfferedRemedy[]): Record<string, unknown> {
  return {
    mode: "choose",
    options: offered.map((o) => ({
      label: podCareText(o.remedy.label),
      value: o.remedy.key,
      description: o.description,
      ...(o.remedy.recommended ? { recommended: true } : {}),
    })),
    allowOther: false,
    stakes: "commitment",
    risk: "low",
    reversible: true,
    consequence: podCareText("podCare.disk.consequence"),
    presentation: "recommendation",
  };
}

/**
 * What makes a card a different question: its level and the remedies on
 * offer. Numbers drifting tick to tick are NOT a new question (rewriting the
 * ask would refuse an answer in flight as `ask_changed`); they refresh `why`.
 */
export function cardSignature(level: AlertLevel, offered: OfferedRemedy[]) {
  return `${level}|${offered.map((o) => o.remedy.key).join(",")}`;
}

export { POD_CARE_DECLARATIONS };
