/**
 * Where a sync status row's kind lands. Kept apart from the facts join
 * (`sync-status-facts.ts`): it reads the sync kind registry, which that leaf
 * must not load.
 */
import { getDb, ProfileResolutionService } from "@synap/database";
import type { ConnectionSyncStatusDraft } from "./connection-sync.js";
import { recordKindOfIntakeKey } from "@synap-core/types/capability-intents";
import { getSyncKinds } from "./sync-kind-registry.js";

/**
 * Where each row's kind lands (`landsScope`, Sources wave 9783abbc, defect 10),
 * from the kinds' DECLARED scope (`getEntityScope`, one read per kind slug and
 * space, cached): a kind whose items land as conversations (`writesRecords`)
 * is `channel`; one that writes only pod-wide kinds is `pod`; else
 * `workspace`. A failed read throws, never a guessed scope.
 */
export async function withLandsScope(
  rows: ConnectionSyncStatusDraft[]
): Promise<ConnectionSyncStatusDraft[]> {
  const scopes = new ProfileResolutionService(await getDb());
  const memo = new Map<string, Promise<"pod" | "workspace">>();
  const scopeOf = (slug: string, workspaceId: string | null) => {
    const key = `${slug}|${workspaceId ?? ""}`;
    let scope = memo.get(key);
    if (!scope) {
      scope = scopes.getEntityScope(slug, workspaceId);
      memo.set(key, scope);
    }
    return scope;
  };
  return Promise.all(
    rows.map(async (row) => {
      // A declared record kind (`record.<kind>`) is no code's: its profile is
      // its row's, and its space is where the last run resolved it (the row's
      // `workspaceId`, set from the run's `landedIn`).
      const declared = recordKindOfIntakeKey(row.kind) !== undefined;
      const handler = getSyncKinds(row.provider).find(
        (h) => h.kind === row.kind
      );
      if (!handler && !declared) return row;
      if (handler?.writesRecords) {
        return { ...row, landsScope: "channel" as const };
      }
      const each = await Promise.all(
        row.profileSlugs.map((slug) => scopeOf(slug, row.workspaceId))
      );
      return {
        ...row,
        landsScope: each.every((s) => s === "pod")
          ? ("pod" as const)
          : ("workspace" as const),
      };
    })
  );
}
