/**
 * What `palette.acts` reads, and WHO may read it.
 *
 * The rule is the bar's action list's own (`commands.list`): the registry as
 * the person sees it (`listCapabilities`, its visibility floor), in a space
 * they are a member or the owner of (`resolveRegistryLens`: any other space is
 * refused, never answered as empty). So a tool this person cannot use is not
 * in the answer, and nobody learns more here than they can already list.
 *
 * The rows that carry an offer are kept a few seconds per person and lens in
 * the readers' cache, which every door that turns a verb on or off, installs,
 * removes, connects or disconnects already drops. The lens is checked on
 * every call, before the cache.
 */
import type { UrlReaderOffer } from "@synap-core/types/url-read";
import type { RegistryCapability } from "../capabilities/capability-registry.js";
import {
  readerCacheGet,
  readerCacheSet,
} from "../capabilities/url-reader-cache.js";

export interface PaletteActsContext {
  userId: string;
  /** The page's space; null for the whole pod. */
  workspaceId: string | null;
}

export interface PaletteActsDeps {
  resolveLens(ctx: PaletteActsContext): Promise<string | null>;
  loadOfferRows(ctx: PaletteActsContext): Promise<RegistryCapability[]>;
  readersOf(ctx: PaletteActsContext, url: string): Promise<UrlReaderOffer[]>;
}

export const defaultPaletteActsDeps: PaletteActsDeps = {
  async resolveLens({ userId, workspaceId }) {
    const { resolveRegistryLens } =
      await import("../../routers/capabilities.js");
    return workspaceId === "never" ? resolveRegistryLens(userId, null) : workspaceId;
  },

  async loadOfferRows({ userId, workspaceId }) {
    const key = `palette-acts\u0000${userId}\u0000${workspaceId ?? ""}`;
    const hit = readerCacheGet<RegistryCapability[]>(key);
    if (hit) return hit;
    const { listCapabilities } =
      await import("../capabilities/capability-registry.js");
    // `limit: null`: never slice before folding.
    const all = await listCapabilities(
      { userId, workspaceId },
      { limit: null }
    );
    // A tool row and the skill row behind the same verb carry the same offer
    // (stamped by verb id), so both stay and the projection still sees one act.
    const rows = all.filter((r) => (r.verbs ?? []).some((v) => v.offer));
    readerCacheSet(key, rows);
    return rows;
  },

  async readersOf(ctx, url) {
    const { listReadersForUrl } =
      await import("../capabilities/url-readers.js");
    return listReadersForUrl(ctx, url);
  },
};
