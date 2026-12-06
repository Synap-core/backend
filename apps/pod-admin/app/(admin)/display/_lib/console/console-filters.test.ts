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

  it("keeps only Space on a link to another section", () => {
    expect(sharedFilters(query)).toEqual({ space: "ws-1" });
    expect(sharedFilters({ origin: "custom" })).toEqual({});
  });

  it("opens an item on its section's own address, with the filters", () => {
    expect(
      consoleItemHref("cells", "generated:a b", { origin: "custom" })
    ).toBe(`${displayTabHref("cells")}?origin=custom&open=generated%3Aa+b`);
    // A stale open item in the filters is replaced, never doubled.
    expect(consoleItemHref("kinds", "deal", { open: "x", space: "ws" })).toBe(
      "/display/looks/kinds?space=ws&open=deal"
    );
    expect(consoleItemHref("pages", null, { open: "x" })).toBe(
      "/display/pages"
    );
  });
});
