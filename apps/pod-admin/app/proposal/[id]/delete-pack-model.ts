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
  hasAppliedItems,
  readDeletePack,
  readItemDispositions,
  readItemOutcomes,
  type DeletePackKeptReason,
  type DeletePackSpaceCount,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import {
  nounParams,
  resolveRecordNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { resolveServiceName } from "@synap-core/types/service-marks";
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

/** Spaces named on the line; the rest are counted. */
const SPACES_NAMED = 6;

/**
 * PURE: "In 3 spaces: Studio (400) · No space (20) · 1 you can’t open (3)".
 * `names`: the spaces the READER may open, null while unread or unreadable
 * (then only how many are said, never that they cannot be opened).
 */
export function removalSpacesLine(
  spaces: readonly DeletePackSpaceCount[],
  names: ReadonlyMap<string, string> | null
): string | null {
  if (spaces.length < 2) return null;
  const t = proposalPageT();
  const real = spaces.filter((s) => s.id !== null);
  const head = t("removalPack.spaces", { n: real.length });
  if (!names) return head;
  const total = (of: readonly DeletePackSpaceCount[]) =>
    of.reduce((n, s) => n + s.count, 0);
  const named = real.filter((s) => names.has(s.id!));
  const closed = real.filter((s) => !names.has(s.id!));
  const loose = spaces.filter((s) => s.id === null);
  const more = named.slice(SPACES_NAMED);
  const parts = named
    .slice(0, SPACES_NAMED)
    .map((s) =>
      t("removalPack.spaces.named", { name: names.get(s.id!)!, n: s.count })
    );
  if (more.length > 0)
    parts.push(
      t("removalPack.spaces.more", { spaces: more.length, n: total(more) })
    );
  if (closed.length > 0)
    parts.push(
      t("removalPack.spaces.closed", {
        spaces: closed.length,
        n: total(closed),
      })
    );
  if (loose.length > 0)
    parts.push(t("removalPack.spaces.none", { n: total(loose) }));
  return t("removalPack.spaces.list", { head, parts: parts.join(" · ") });
}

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
    link: null,
    decision: dispositions[it.ref]?.status === "reject" ? "leave_out" : "apply",
    outcome: said(outcomes[it.ref]),
    // The act is undone whole, from the request's own Undo.
    canUndo: false,
  }));
  const leftOut = rows.filter((r) => r.decision === "leave_out").length;

  const lines: string[] = [];
  const done = Object.values(outcomes);
  if (done.length === 0) {
    const kinds = (pack?.kinds ?? []).map(({ kind, count, name }) =>
      kind
        ? t("removalPack.kind", {
            n: count,
            ...nounParams(resolveRecordNoun(kind, { name })),
          })
        : t("removalPack.records", { n: count })
    );
    if (kinds.length > 0) lines.push(kinds.join(" · "));
    if (leftOut > 0) lines.push(t("removalPack.leftOut", { n: leftOut }));
    if (status === "pending") {
      if (pack?.synced) {
        lines.push(
          pack.synced.providers.length > 0
            ? t("removalPack.synced", {
                n: pack.synced.count,
                sources: pack.synced.providers
                  .map(resolveServiceName)
                  .join(", "),
              })
            : t("removalPack.synced.unnamed", { n: pack.synced.count })
        );
      }
      lines.push(t("removalPack.stays"));
    }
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
              heading:
                kinds.length === 1 && kinds[0]!.kind
                  ? resolveRecordNoun(kinds[0]!.kind, {
                      name: kinds[0]!.name,
                    }).other
                  : resolveObjectNounPlural("entity"),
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
      spaces: status === "pending" ? (pack?.spaces ?? []) : [],
      undoes:
        !applied &&
        status !== "pending" &&
        status !== "reverted" &&
        hasAppliedItems(data),
    },
  };
}
