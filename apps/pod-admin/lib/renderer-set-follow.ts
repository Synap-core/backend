/**
 * The console's renderer set follows the pod's (founder, 11 Dec 2026: he
 * pressed Update in Building blocks › Renderers and an open page still drew the old
 * engine map). The host modules' manifest (`renderers.hostModuleManifest`)
 * is read once per page life (`staleTime: Infinity`, `use-host-modules.ts`):
 * only the tab whose Update button was pressed asked it again. Any other
 * tab, and every tab open while the pod updated on its own (the pass every
 * 10 minutes), drew the previous set until a full reload. On the live pod
 * the new set was installed at 12:26:14Z; an Engine visit at 12:29:39Z still
 * ran the old kit (its new sha was first downloaded at 12:34:48Z).
 *
 * `renderers.status` is read on most pages (staleTime 60 s) and names the
 * installed set (`bundle.setSha256`). When an answer of it names another set
 * than the manifest this tab holds, and is newer than that manifest, the
 * manifest is read again; every frame then draws the new set (its srcdoc is
 * built from the set). No new request is made to find out: it listens to the
 * reads the pages already make.
 */

import type { Query, QueryClient } from "@tanstack/react-query";
import { trpcPathOf } from "./query-persist";

const STATUS_PATH = "renderers.status";
const MANIFEST_KEY = [["renderers", "hostModuleManifest"]] as const;

/** The set a `renderers.status` answer names, or null. */
function statusSet(data: unknown): string | null {
  const bundle = (data as { bundle?: { setSha256?: unknown } | null } | null)
    ?.bundle;
  return typeof bundle?.setSha256 === "string" ? bundle.setSha256 : null;
}

/** The set a manifest answer names, or null. */
function manifestSet(data: unknown): string | null {
  const set = (data as { setSha256?: unknown } | null)?.setSha256;
  return typeof set === "string" ? set : null;
}

/**
 * Does this status answer show a NEWER set than the manifest held? Both name
 * a set, they differ, and the status was read after the manifest (a status
 * restored from this browser's store, older than the manifest, never asks).
 */
export function manifestBehindStatus(
  status: { data: unknown; dataUpdatedAt: number },
  manifest: { data: unknown; dataUpdatedAt: number }
): boolean {
  const installed = statusSet(status.data);
  const held = manifestSet(manifest.data);
  return (
    installed !== null &&
    held !== null &&
    installed !== held &&
    status.dataUpdatedAt > manifest.dataUpdatedAt
  );
}

/**
 * Listen to the query cache: each fresh `renderers.status` answer is
 * compared with the manifest held; a manifest behind it is read again.
 * Returns the unsubscribe.
 */
export function followRendererSet(
  queryClient: Pick<QueryClient, "getQueryCache" | "invalidateQueries">
): () => void {
  const cache = queryClient.getQueryCache();
  return cache.subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const query = event.query as Query;
    if (trpcPathOf(query.queryKey) !== STATUS_PATH) return;
    // The default pack's manifest (asked with no input), as the status's
    // `bundle` is the default pack.
    const held = cache
      .findAll({ queryKey: [...MANIFEST_KEY] })
      .filter(
        (manifest) =>
          (manifest.queryKey[1] as { input?: unknown } | undefined)?.input ===
            undefined && manifest.state.data !== undefined
      );
    const behind = held.filter((manifest) =>
      manifestBehindStatus(query.state, manifest.state)
    );
    for (const manifest of behind) {
      void queryClient.invalidateQueries({
        queryKey: manifest.queryKey,
        exact: true,
      });
    }
  });
}
