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
import {
  formatAbsoluteDate,
  formatBytes,
} from "@synap-core/types/value-format";
import type { StorageUsage } from "../pod-health/storage-usage.js";
import { podCareText, type PodCareCopyKey } from "./copy.js";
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
  /** df's used bytes: with `availBytes`, the disk as Storage's forecast says it. */
  usedBytes: number | null;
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
      usedBytes: num(reading?.detail.usedBytes),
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

const DAY_MS = 86_400_000;

/**
 * The disk NOW and AFTER the fix (W3, ui-design 37fb7901 revision 2): "Now
 * 62 GB of 132 GB, full around 27 Dec. After about 53 GB, full around 6 Jan."
 * The tick's one forecast (used, used + free as the total, the days left)
 * and Storage's one byte formatter (finding 4f60c3a3). Null when the freed
 * space is not known to be on this disk (the DAYS RULE) or a figure is
 * missing: the option then says what it frees, as before.
 */
export function nowAndAfter(
  c: DiskCondition,
  same: "same" | "unknown",
  estimate: number | null,
  days: number | null,
  now: Date
): string | null {
  if (same !== "same" || estimate === null) return null;
  if (c.usedBytes === null || c.availBytes === null) return null;
  const used = formatBytes(c.usedBytes);
  const total = formatBytes(c.usedBytes + c.availBytes);
  const after = formatBytes(Math.max(0, c.usedBytes - estimate));
  const at = (d: number) =>
    formatAbsoluteDate(new Date(now.getTime() + d * DAY_MS), now.getTime());
  if (c.daysLeft !== null && days !== null)
    return podCareText("podCare.option.nowAfter", {
      used,
      total,
      after,
      fullNow: at(c.daysLeft),
      fullAfter: at(c.daysLeft + days),
    });
  if (c.growthBytesPerDay === null || c.growthBytesPerDay <= 0)
    return podCareText("podCare.option.nowAfterNotGrowing", {
      used,
      total,
      after,
    });
  return null;
}

/**
 * The remedies that can run now, recommended first. A remedy whose estimate
 * the host says is 0 frees nothing and is not offered; an unknown estimate is
 * offered, saying so.
 */
export function offeredRemedies(
  condition: DiskCondition,
  facts: HostDiskFacts,
  declaration: PodCareConditionDeclaration,
  /** The tick's time: the "full around" dates count from it. */
  now: Date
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
        : (nowAndAfter(condition, same, estimate, days, now) ??
          (days !== null
            ? podCareText("podCare.option.days", { freed, days })
            : same === "same"
              ? podCareText("podCare.option.notGrowing", { freed })
              : podCareText("podCare.option.noDays", { freed })));
    out.push({ remedy, estimate, description });
  }
  return out.sort(
    (a, b) => Number(b.remedy.recommended) - Number(a.remedy.recommended)
  );
}

const CATEGORY_WORDS: Record<
  StorageUsage["disks"][number]["categories"][number]["key"],
  PodCareCopyKey
> = {
  database: "podCare.cat.database",
  files: "podCare.cat.files",
  backups: "podCare.cat.backups",
  images: "podCare.cat.images",
  buildCache: "podCare.cat.buildCache",
};

/**
 * What uses the alerting disk most: its two biggest MEASURED categories
 * (`composeStorageUsage`, what Storage › What uses the disk shows), or says
 * they are not measured. A category not measured is never a 0.
 */
export function biggestOn(label: string, storage: StorageUsage | null): string {
  const disk = storage?.disks.find((d) => d.label === label);
  const measured = (disk?.categories ?? [])
    .filter(
      (c): c is typeof c & { bytes: number } => c.bytes !== null && c.bytes > 0
    )
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 2);
  const [first, second] = measured;
  if (!first) return podCareText("podCare.disk.why.notMeasured");
  const name = (k: (typeof measured)[number]["key"]) =>
    podCareText(CATEGORY_WORDS[k]);
  return second
    ? podCareText("podCare.disk.why.biggest2", {
        first: name(first.key),
        firstSize: formatBytes(first.bytes),
        second: name(second.key),
        secondSize: formatBytes(second.bytes),
      })
    : podCareText("podCare.disk.why.biggest1", {
        first: name(first.key),
        firstSize: formatBytes(first.bytes),
      });
}

/**
 * The card's "why": the condition, in numbers the server measured, then
 * what uses the disk most (`biggestOn`) when Storage's figures were read.
 */
export function diskWhy(
  c: DiskCondition,
  storage?: StorageUsage | null
): string {
  const what = diskCondition(c);
  return storage === undefined
    ? what
    : `${what} ${biggestOn(c.label, storage)}`;
}

function diskCondition(c: DiskCondition): string {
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
