/**
 * MANY RECORDS TO DELETE (`entity/delete_pack`), as the person reviews them on
 * pod admin. PURE: (the stored request) → the SAME review a cleanup pack draws
 * (`CleanupPackReview`), so one component and one per-item mechanic serve every
 * item pack. What is its own is said in `removal.lines`: how many records of
 * which kind go, and what stays.
 *
 * The counts come from the request itself (`kinds`, counted when it was filed),
 * so a copy of it without its records (a lean list row) still says them.
 */

import {
  readDeletePack,
  readItemDispositions,
  readItemOutcomes,
  type DeletePackKeptReason,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import {
  nounParams,
  resolveNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { objectPage } from "../../_lib/object/content/markdown-model";
import type { CleanupPackReview, CleanupPackRow } from "./cleanup-pack-model";
import { UPDATE_PACK_DECISIONS } from "./update-pack-model";
import { proposalPageT } from "./copy";

/** Is this request a removal of many records? The exact pair it is filed with. */
export function isDeletePack(p: {
  targetType?: unknown;
  proposalType?: unknown;
}): boolean {
  return p.targetType === "entity" && p.proposalType === "delete_pack";
}

const KEPT_KEY = {
  gone: "removalPack.kept.gone",
  changed: "removalPack.kept.changed",
  not_allowed: "removalPack.kept.notAllowed",
} as const satisfies Record<DeletePackKeptReason, string>;

const isKeptReason = (v: unknown): v is DeletePackKeptReason =>
  typeof v === "string" && Object.hasOwn(KEPT_KEY, v);

/** PURE: a stored removal → its review. Never throws. */
export function deriveDeletePackReview(proposal: {
  status: string;
  data: unknown;
}): CleanupPackReview {
  const { data, status } = proposal;
  const t = proposalPageT();
  const pack = readDeletePack(data);
  const items = pack?.items ?? [];
  const total = pack?.total ?? 0;
  const dispositions = readItemDispositions(data);
  const outcomes = readItemOutcomes(data);
  const applied = status === "approved" || status === "auto_approved";

  /** The outcome with its reason in the reader's words. */
  const said = (o: StoredItemOutcome | undefined): StoredItemOutcome | null =>
    !o
      ? null
      : isKeptReason(o.reason)
        ? { ...o, reason: t(KEPT_KEY[o.reason], { n: 1 }) }
        : o;

  const rows: CleanupPackRow[] = items.map((it) => ({
    ref: it.ref,
    action: "delete_entities",
    subject: { kind: it.kind ?? "entity", id: it.ref, name: it.name ?? "" },
    href: objectPage("entity", it.ref),
    reasonLine: "",
    origin: null,
    facts: [],
    humanOnly: false,
    legacy: false,
    decision: dispositions[it.ref]?.status === "reject" ? "leave_out" : "apply",
    outcome: said(outcomes[it.ref]),
    // The act is undone whole, from the request's own Undo.
    canUndo: false,
  }));
  const leftOut = rows.filter((r) => r.decision === "leave_out").length;

  const lines: string[] = [];
  const done = Object.values(outcomes);
  if (done.length === 0) {
    const kinds = (pack?.kinds ?? []).map(({ kind, count }) =>
      kind
        ? t("removalPack.kind", { n: count, ...nounParams(resolveNoun(kind)) })
        : t("removalPack.records", { n: count })
    );
    if (kinds.length > 0) lines.push(kinds.join(" · "));
    if (leftOut > 0) lines.push(t("removalPack.leftOut", { n: leftOut }));
    if (status === "pending") lines.push(t("removalPack.stays"));
  } else {
    const count = (o: StoredItemOutcome["outcome"]) =>
      done.filter((d) => d.outcome === o).length;
    const removed = count("applied");
    const back = count("reverted");
    const parts = [
      removed > 0 ? t("removalPack.removed", { n: removed }) : null,
      back > 0 ? t("removalPack.back", { n: back }) : null,
      leftOut > 0 ? t("removalPack.leftOut", { n: leftOut }) : null,
    ].filter((part): part is string => part !== null);
    if (parts.length > 0) lines.push(parts.join(" · "));
    for (const reason of Object.keys(KEPT_KEY) as DeletePackKeptReason[]) {
      const n = done.filter(
        (d) => d.outcome === "refused" && d.reason === reason
      ).length;
      if (n > 0) {
        lines.push(
          t("removalPack.keptLine", { n, why: t(KEPT_KEY[reason], { n }) })
        );
      }
    }
  }

  const kinds = pack?.kinds ?? [];
  return {
    decidable: status === "pending",
    decisions: UPDATE_PACK_DECISIONS,
    applied,
    groups:
      rows.length > 0
        ? [
            {
              action: "delete_entities",
              heading: resolveObjectNounPlural(
                kinds.length === 1 ? (kinds[0]!.kind ?? "entity") : "entity"
              ),
              rows,
            },
          ]
        : [],
    rows,
    total,
    leftOut,
    kept: 0,
    willApply: total - leftOut,
    unreadable: pack?.unreadable ?? 0,
    readFailed: total === 0,
    removal: {
      lines,
      undoes:
        !applied &&
        status !== "pending" &&
        status !== "reverted" &&
        done.some((o) => o.outcome === "applied"),
    },
  };
}
