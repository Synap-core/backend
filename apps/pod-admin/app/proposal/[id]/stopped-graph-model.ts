/**
 * A graph that STOPPED part-way, in pod admin's words. The model (what
 * landed, what could not be filed with its reason, what waits, what was never
 * tried) is the shared `stoppedGraphReport`
 * (`@synap-core/types/proposals/readings`, moved there in wave 7 slice 6a);
 * this file only says it from the page's catalog.
 */

import type {
  KindMissingView,
  StoppedGraphReport,
} from "@synap-core/types/proposals/readings";
import type { proposalPageT } from "./copy";

type T = ReturnType<typeof proposalPageT>;

/** "4 of 11 items filed · 1 could not be filed · 6 not tried". */
export function stoppedHeader(report: StoppedGraphReport, t: T): string {
  return [
    t("stopped.filed", { filed: report.filed, total: report.total }),
    ...(report.couldNot > 0
      ? [t("stopped.couldNot", { n: report.couldNot })]
      : []),
    ...(report.waitingCount > 0
      ? [t("stopped.waiting", { n: report.waitingCount })]
      : []),
    ...(report.notTried > 0
      ? [t("stopped.notTried", { n: report.notTried })]
      : []),
  ].join(" · ");
}

/** "Kind “Trend” isn’t available in Foundation. It exists in Ecosystem." */
export function kindMissingLine(view: KindMissingView, t: T): string {
  const here = view.space
    ? t("stopped.kindMissing", { kind: view.kind, space: view.space })
    : t("stopped.kindMissingHere", { kind: view.kind });
  const there =
    view.elsewhere.length > 0
      ? t("stopped.kindElsewhere", {
          spaces: joinNames(view.elsewhere, t("stopped.and")),
        })
      : t("stopped.kindNowhere");
  return `${here} ${there}`;
}

/** "Ecosystem", "Ecosystem and Studio", "A, B and C". */
export function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}
