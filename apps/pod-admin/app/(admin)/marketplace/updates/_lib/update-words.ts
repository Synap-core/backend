/**
 * The few phrases the list, the Review page and the package page build the
 * same way from the folder's catalogs. Lists of separate messages joined by
 * " · " (never one sentence assembled from parts, rule i18n §3).
 */

import type { Locale, TFunction } from "@synap-core/types/i18n";
import {
  resolveObjectNoun,
  resolveToolLabel,
} from "@synap-core/types/vocabulary";
import {
  packageUpdateNeedsLabel,
  resolveTemplateStepLabel,
  type PackageFieldState,
  type PackageUpdatePlan,
  type PackageUpdateSummary,
} from "./contract";
import { catalogKindLabel } from "../../_lib/catalog-model";
import type { en } from "./copy";
import {
  stateCounts,
  updateGroupOf,
  type UpdateGroup,
  type UpdateHolds,
} from "./updates-model";

type T = TFunction<typeof en>;

/** One state's count, in words. A literal key per state keeps `t` typed. */
export function stateCountLabel(
  t: T,
  state: PackageFieldState,
  n: number
): string {
  switch (state) {
    case "both":
      return t("count.both", { n });
    case "updates":
      return t("count.updates", { n });
    case "yours":
      return t("count.yours", { n });
    case "same":
      return t("count.same", { n });
  }
}

/** "1 to choose · 4 new in the catalog · 2 stay yours" (+ records). */
export function countsLine(
  t: T,
  s: Pick<PackageUpdateSummary, "counts" | "dataChanges">,
  { withSame = false }: { withSame?: boolean } = {}
): string {
  const parts = stateCounts(s.counts)
    .filter((c) => withSame || c.state !== "same")
    .map((c) => stateCountLabel(t, c.state, c.count));
  if (s.dataChanges > 0) parts.push(t("count.data", { n: s.dataChanges }));
  return parts.join(" · ");
}

/**
 * "Skill · 1 to choose · 2 stay yours": a row's second line. A space or a
 * capability has no fields to count: "Space · New version in the catalog"
 * (+ its changes to records).
 */
export function rowSecondary(t: T, s: PackageUpdateSummary): string {
  const counts =
    s.comparedBy === "package"
      ? [t("row.newVersion"), countsLine(t, s)].filter(Boolean).join(" · ")
      : countsLine(t, s);
  return t("row.secondary", { kind: catalogKindLabel(s.kind), counts });
}

/** The words of an update's mark, from the group it sits in. */
export function groupMarkLabel(
  t: T,
  group: UpdateGroup | "current",
  waitsFor?: PackageUpdateSummary["waitsFor"]
): string {
  switch (group) {
    case "elsewhere":
      return t(waitsFor === "owner" ? "mark.owner" : "mark.nobody");
    case "choice":
      return t("mark.choice");
    case "consent":
      return t("mark.consent");
    case "approval":
      return resolveTemplateStepLabel("awaiting-approval");
    case "review":
      return t("mark.review");
    case "nothing":
      return t("mark.nothing");
    case "current":
      return t("mark.current");
  }
}

/** The group and the words of an update's mark, in one read. */
export function summaryMark(
  t: T,
  s: Pick<PackageUpdateSummary, "needs" | "counts"> &
    Partial<Pick<PackageUpdateSummary, "slug" | "comparedBy" | "waitsFor">>,
  holds?: UpdateHolds
): { group: UpdateGroup | "current"; label: string } {
  const group = updateGroupOf(s, holds);
  return { group, label: groupMarkLabel(t, group, s.waitsFor) };
}

/** A group's heading: the pod's words for what it needs, or the step's. */
export function groupHeading(t: T, group: UpdateGroup): string {
  if (group === "elsewhere") return t("group.elsewhere");
  return group === "approval"
    ? resolveTemplateStepLabel("awaiting-approval")
    : packageUpdateNeedsLabel(group);
}

/** One line of a capability update said as actions, its names behind "See them". */
export interface ActionChangeLine {
  key: "added" | "changed" | "removed";
  text: string;
  /** The actions, named by their label, never their id. */
  items: string[];
}

/** One action an update may break, and what on the pod uses it (each a door). */
export interface ActionBreakLine {
  action: string;
  text: string;
  usedBy: Array<{ key: string; text: string; href: string }>;
}

/**
 * A capability update said as actions (`plan.actions`, S2): what it adds,
 * changes and removes, and each change that can break something the pod
 * uses. A plan the pod could not compare says so (`unread`), never "nothing
 * changes"; one that changes no action says that.
 */
export function actionChangeWords(
  t: T,
  actions: NonNullable<PackageUpdatePlan["actions"]>,
  locale?: Locale
): {
  unread: string | null;
  lines: ActionChangeLine[];
  breaking: ActionBreakLine[];
} {
  if (actions.state === "unread") {
    return {
      unread: t("actions.unread", { reason: actions.reason }),
      lines: [],
      breaking: [],
    };
  }
  const named = (names: string[]) =>
    names.map((n) => resolveToolLabel(n, "imperative"));
  const lines: ActionChangeLine[] = [];
  if (actions.added.length > 0)
    lines.push({
      key: "added",
      text: t("actions.added", { n: actions.added.length }),
      items: named(actions.added),
    });
  if (actions.changed.length > 0)
    lines.push({
      key: "changed",
      text: t("actions.changed", { n: actions.changed.length }),
      items: named(actions.changed),
    });
  if (actions.removed.length > 0)
    lines.push({
      key: "removed",
      text: t("actions.removed", { n: actions.removed.length }),
      items: named(actions.removed),
    });
  const breaking = actions.breaking.map((b) => {
    const action = resolveToolLabel(b.action, "imperative");
    return {
      action: b.action,
      text:
        b.change === "removed"
          ? t("actions.removedUse", { action })
          : t("actions.argumentsUse", { action }),
      usedBy: b.usedBy.map((u) => ({
        key: `${u.kind}:${u.id}`,
        text: `${resolveObjectNoun(u.kind, locale)} · ${u.name}`,
        href: `/open/${u.kind}/${encodeURIComponent(u.id)}`,
      })),
    };
  });
  return { unread: null, lines, breaking };
}

type PlanSpace = NonNullable<PackageUpdatePlan["spaces"]>[number];

/** One block of a space's changes: a heading and its lines. */
export interface SpaceChangeSection {
  key: string;
  label: string;
  lines: string[];
}

/**
 * A space's changes as the Review step draws them. The pod's lines, in its
 * words, except the ones it also sends as data (`waits`, `labels`): those are
 * said here in the page's language, at the place the pod put them. A pod that
 * sends no data keeps its own lines.
 */
export function spaceChangeSections(
  t: T,
  space: Pick<PlanSpace, "changes" | "waits" | "labels">
): SpaceChangeSection[] {
  const follows = (space.labels ?? []).filter((l) => l.outcome === "follows");
  const kept = (space.labels ?? []).filter((l) => l.outcome === "kept");
  const own: Record<string, SpaceChangeSection | undefined> = {
    "updatePreview.requirementsAdded": space.waits?.length
      ? {
          key: "waits",
          label: t("space.waits"),
          lines: space.waits.map((w) => {
            const at = {
              state: w.state,
              kind: w.kind,
              requirement: w.requirement,
            };
            if (w.unread !== undefined)
              return t("space.waitUnread", { ...at, why: w.unread });
            const n = w.waiting ?? 0;
            return w.atLeast
              ? t("space.waitAtLeast", { ...at, n })
              : t("space.wait", { ...at, n });
          }),
        }
      : undefined,
    "updatePreview.labelsChanged": follows.length
      ? {
          key: "labels",
          label: t("space.labels"),
          lines: follows.map((l) => t("space.label", l)),
        }
      : undefined,
    "updatePreview.labelsKept": kept.length
      ? {
          key: "labelsKept",
          label: t("space.labelsKept"),
          lines: kept.map((l) => t("space.labelKept", l)),
        }
      : undefined,
  };
  return space.changes.flatMap((c): SpaceChangeSection[] => {
    const mine = own[c.path];
    if (mine) return [mine];
    return [
      {
        key: c.path,
        label: c.label,
        lines: (Array.isArray(c.after) ? c.after : [c.after]).map(String),
      },
    ];
  });
}
