/**
 * What allowing a website lets out, in one plain sentence for the person who
 * decides. We check a site's name, not where it leads: any site allowed can
 * receive what the cell reads on the pod.
 */
import type { CellBridgeDeclaredReads } from "@synap-core/types/cell-bridge";

/** What one read brings, in the words a person uses. */
function thingRead(read: CellBridgeDeclaredReads[number]): string {
  const [subject] = read.op.split(".");
  if (subject === "entities" || subject === "lifecycle") {
    const kind = read.params?.profileSlug;
    return kind && kind !== "*"
      ? `your ${kind.replaceAll(/[-_]/g, " ")} records`
      : "your records";
  }
  if (subject === "documents" || subject === "document")
    return "your documents";
  if (subject === "views") return "your views";
  return "other things on your pod";
}

export function cellSitesNote(
  reads: CellBridgeDeclaredReads | null | undefined
): string {
  const things = [...new Set((reads ?? []).map(thingRead))];
  return things.length === 0
    ? "The cell reads nothing on your pod today, so it has nothing of yours to send."
    : `These websites can receive what the cell reads on your pod: ${things.join(", ")}.`;
}
