/**
 * An open tab follows the pod's renderer set (founder, 11 Dec 2026: Update
 * pressed, an open Engine page still drew the old map). Each case rules out
 * a wrong outcome:
 *  - a status naming another, newer set reads the manifest again: rules out
 *    "the tab draws the old set until a reload";
 *  - CONTROL: the same set, or a status older than the manifest (restored
 *    from this browser's store), asks nothing: rules out a refetch loop;
 *  - another pack's manifest (asked with an input) is never compared with
 *    the default pack's status.
 */
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { followRendererSet, manifestBehindStatus } from "./renderer-set-follow";

const STATUS = [["renderers", "status"], { type: "query" }];
const MANIFEST = [["renderers", "hostModuleManifest"], { type: "query" }];
const status = (set: string) => ({
  bundle: { slug: "synap-renderers", version: "h-x", setSha256: set },
});
const manifest = (set: string) => ({
  setSha256: set,
  kitExports: [],
  modules: [],
});

function tab(held: string) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const asked: string[] = [];
  cache.setQueryDefaults(MANIFEST, {
    queryFn: async () => {
      asked.push("manifest");
      return manifest("new");
    },
  });
  cache.setQueryData(MANIFEST, manifest(held), { updatedAt: 1_000 });
  const stop = followRendererSet(cache);
  // A page's read of renderers.status settling (a fetch, as `useQuery` does).
  const statusSettles = async (set: string) => {
    await cache.fetchQuery({
      queryKey: STATUS,
      queryFn: async () => status(set),
    });
    await new Promise((r) => setTimeout(r, 0));
  };
  return { cache, asked, stop, statusSettles };
}

describe("an open tab's renderer set follows the pod's", () => {
  it("a newer status naming another set marks the manifest stale", async () => {
    const { cache, statusSettles, stop } = tab("old");
    await statusSettles("new");
    const state = cache
      .getQueryCache()
      .find({ queryKey: MANIFEST, exact: true })!.state;
    expect(state.isInvalidated).toBe(true);
    // The next read of the manifest (a frame mounting) asks the pod again.
    await cache.fetchQuery({ queryKey: MANIFEST, staleTime: Infinity });
    expect(cache.getQueryData(MANIFEST)).toEqual(manifest("new"));
    stop();
  });

  it("CONTROL: the same set asks nothing", async () => {
    const { cache, statusSettles, asked, stop } = tab("same");
    await statusSettles("same");
    const state = cache
      .getQueryCache()
      .find({ queryKey: MANIFEST, exact: true })!.state;
    expect(state.isInvalidated).toBe(false);
    expect(asked).toEqual([]);
    stop();
  });

  it("CONTROL: a status older than the manifest asks nothing", () => {
    expect(
      manifestBehindStatus(
        { data: status("old"), dataUpdatedAt: 500 },
        { data: manifest("new"), dataUpdatedAt: 1_000 }
      )
    ).toBe(false);
    expect(
      manifestBehindStatus(
        { data: status("new"), dataUpdatedAt: 2_000 },
        { data: manifest("old"), dataUpdatedAt: 1_000 }
      )
    ).toBe(true);
    // No bundle installed: nothing to compare.
    expect(
      manifestBehindStatus(
        { data: { bundle: null }, dataUpdatedAt: 2_000 },
        { data: manifest("old"), dataUpdatedAt: 1_000 }
      )
    ).toBe(false);
  });

  it("another pack's manifest is never compared with the default pack's status", async () => {
    const { cache, statusSettles, stop } = tab("default-set");
    const other = [
      ["renderers", "hostModuleManifest"],
      { input: { bundleSlug: "acme" }, type: "query" },
    ];
    cache.setQueryData(other, manifest("acme-set"), { updatedAt: 1_000 });
    await statusSettles("default-set");
    const state = cache
      .getQueryCache()
      .find({ queryKey: other, exact: true })!.state;
    expect(state.isInvalidated).toBe(false);
    stop();
  });
});
