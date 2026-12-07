/**
 * A look's ONE state mark, the same on its tile, in the sidebar and on its
 * open page: sent for review (from this page), could not be read, Synap's
 * default (nobody chose), or a custom look. Pure.
 */
import type { StatusKind } from "../../../components/status-pill";
import type { kindLooksT } from "./copy";
import type { KindLookRow } from "./kind-looks-model";
import type { LookWriteState } from "./use-look-write";

export function lookBadge(
  row: Pick<KindLookRow, "look" | "chosenBy">,
  state: LookWriteState | undefined,
  t: ReturnType<typeof kindLooksT>
): { kind: StatusKind; label: string } | null {
  if (state?.kind === "proposed")
    return { kind: "stale", label: t("state.sentForReview") };
  if (row.look === "failed") return { kind: "down", label: t("state.failed") };
  if (row.look === null) return null;
  if (row.chosenBy === "builtIn" || row.chosenBy === null)
    return { kind: "unknown", label: t("state.default") };
  return { kind: "healthy", label: t("state.custom") };
}
