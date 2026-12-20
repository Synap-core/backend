/**
 * The console's address: the Space filter (an item's own space, or
 * pod-wide), and which filters a link keeps (every one but the open item
 * within a section; only Space to another section).
 */
import { describe, expect, it } from "vitest";
import { consoleItemHref, displayTabHref } from "../display-tabs";
import {
  POD_WIDE_SPACE,
  filtersOf,
  queryOf,
  sharedFilters,
  spaceMatches,
} from "./console-filters";

describe("the Space filter", () => {
  it("lets everything through when unset", () => {
    expect(spaceMatches(null, null)).toBe(true);
    expect(spaceMatches("ws-1", null)).toBe(true);
  });

  it("keeps only pod-wide items for the pod-wide value", () => {
    expect(spaceMatches(null, POD_WIDE_SPACE)).toBe(true);
    expect(spaceMatches("ws-1", POD_WIDE_SPACE)).toBe(false);
  });

  it("keeps only the items living in a chosen space", () => {
    expect(spaceMatches("ws-1", "ws-1")).toBe(true);
    expect(spaceMatches("ws-2", "ws-1")).toBe(false);
    expect(spaceMatches(null, "ws-1")).toBe(false);
  });
});

describe("the filters a link keeps", () => {
  const query = queryOf(
    new URLSearchParams("space=ws-1&origin=custom&open=a&space=ws-2")
  );

  it("reads the first value of each key", () => {
    expect(query).toEqual({ space: "ws-1", origin: "custom", open: "a" });
  });

  it("keeps every filter but the open item within a section", () => {
    expect(filtersOf(query)).toEqual({ space: "ws-1", origin: "custom" });
  });

  it("keeps only Space (and the sidebar's scope) on a link to another section", () => {
    expect(sharedFilters(query)).toEqual({ space: "ws-1" });
    expect(sharedFilters({ origin: "custom" })).toEqual({});
    // The scope a space's or a project's sidebar opened Display in stays.
    expect(
      sharedFilters({ space: "ws-1", scope: "workspace:ws-1", origin: "x" })
    ).toEqual({ space: "ws-1", scope: "workspace:ws-1" });
    expect(sharedFilters({ scope: "project:p-1" })).toEqual({
      scope: "project:p-1",
    });
  });

  it("opens an item on its own page, with the filters", () => {
    expect(
      consoleItemHref("cells", "generated:a b", { origin: "custom" })
    ).toBe(`${displayTabHref("cells")}/generated%3Aa%20b?origin=custom`);
    // A stale open item in the filters is dropped, never carried.
    expect(consoleItemHref("kinds", "deal", { open: "x", space: "ws" })).toBe(
      "/building-blocks/looks/kinds/deal?space=ws"
    );
    expect(consoleItemHref("kinds", null, { open: "x" })).toBe(
      "/building-blocks/looks/kinds"
    );
  });
});
