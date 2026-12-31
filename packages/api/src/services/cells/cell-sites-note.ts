/**
 * What allowing a website lets out, in one plain sentence for the person who
 * decides. We check a site's name, not where it leads: any site allowed can
 * receive what the cell reads on the pod.
 *
 * Nothing the cell's author wrote is in it: a kind is named only when the pod
 * has it, by the pod's own label.
 */
import { and, eq, getDb, inArray, isNull, or, profiles } from "@synap/database";
import {
  storedDeclaredReads,
  type CellBridgeDeclaredRead,
} from "@synap-core/types/cell-bridge";
import type { DbOrTx } from "./place-cell-on-view.js";

const ALL_RECORDS = "your records";

/** The kinds a read of records is held to, or [] when it is held to none. */
function kindsOf(read: CellBridgeDeclaredRead): string[] {
  const named = read.params?.profileSlug;
  return typeof named === "string" && named !== "*" ? [named] : [];
}

const readsRecords = (read: CellBridgeDeclaredRead) =>
  /^(entities|lifecycle)\./.test(read.op);

/** What one read brings, in the words a person uses. */
function thingRead(
  read: CellBridgeDeclaredRead,
  labels: ReadonlyMap<string, string>
): string {
  if (readsRecords(read)) {
    const label = labels.get(kindsOf(read)[0] ?? "");
    return label ? `your ${label} records` : ALL_RECORDS;
  }
  if (/^documents?\./.test(read.op)) return "your documents";
  if (/^views\./.test(read.op)) return "your views";
  return "other things on your pod";
}

export async function cellSitesNote(
  stored: unknown,
  workspaceId: string | null,
  reader?: Pick<DbOrTx, "select">
): Promise<string> {
  const reads = storedDeclaredReads(stored) ?? [];
  if (reads.length === 0) {
    return "The cell reads nothing on your pod today, so it has nothing of yours to send.";
  }
  const slugs = [...new Set(reads.filter(readsRecords).flatMap(kindsOf))];
  const db = reader ?? (await getDb());
  const rows =
    slugs.length === 0
      ? []
      : await db
          .select({ slug: profiles.slug, label: profiles.displayName })
          .from(profiles)
          .where(
            and(
              inArray(profiles.slug, slugs),
              eq(profiles.isActive, true),
              workspaceId
                ? or(
                    isNull(profiles.workspaceId),
                    eq(profiles.workspaceId, workspaceId)
                  )
                : isNull(profiles.workspaceId)
            )
          );
  const labels = new Map(rows.map((r) => [r.slug, r.label]));
  const things = [...new Set(reads.map((read) => thingRead(read, labels)))];
  return `These websites can receive what the cell reads on your pod: ${things.join(", ")}.`;
}
