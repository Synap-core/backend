/**
 * Many records removed with one approval (`entity/delete_pack`), titled by
 * what goes: "Delete 6,400 tracks", "Delete 12 notes and 3 tasks", three kinds
 * or more "Delete 40 records". Read from the counts the request carries, so a
 * list row (which leaves the items out) says the same as the page. Pure.
 */

import {
  nounParams,
  resolveActionLabel,
  resolveRecordNoun,
} from "../../vocabulary/index.js";
import { proposalsT } from "../copy.js";
import { readDeletePack, type DeletePackKindCount } from "../item-pack.js";

/** The title, or null when `data` holds no delete pack. */
export function deletePackTitle(
  data: unknown,
  payload?: unknown
): string | null {
  const pack = readDeletePack(data) ?? readDeletePack(payload);
  if (!pack) return null;
  const t = proposalsT();
  const verb = resolveActionLabel("delete", "imperative");
  const [first, second, third] = pack.kinds;
  if (!first?.kind || third || (second && !second.kind)) {
    return t("proposals.reading.deletePack.records", { verb, n: pack.total });
  }
  const said = ({ kind, count, name }: DeletePackKindCount) => ({
    n: count,
    ...nounParams(resolveRecordNoun(kind, { name })),
  });
  return second
    ? t("proposals.reading.capture.twoKinds", {
        verb,
        first: t("proposals.reading.capture.count", said(first)),
        second: t("proposals.reading.capture.count", said(second)),
      })
    : t("proposals.reading.capture.oneKind", { verb, ...said(first) });
}
