/**
 * A grid row of "Connectors by space" (Sources wave 9783abbc, defects 6, 8).
 * Each row rules one wrong outcome out: an error with no reason, the
 * broker's name shown, a member's connection opening a page that is not
 * theirs, an orphan nobody can remove, or one removed by someone else.
 */
import { describe, expect, it } from "vitest";
import {
  gridConnectionView,
  type GridConnectionInput,
} from "./connection-grid-model";

const row = (over: Partial<GridConnectionInput> = {}): GridConnectionInput => ({
  registryConnectionId: "reg-1",
  registryConnectionIds: ["reg-1"],
  sourceName: "Google",
  orphan: false,
  ownedByCaller: true,
  status: "active",
  failure: null,
  ...over,
});

describe("gridConnectionView", () => {
  it("an error row carries its reason and opens the caller's Source page", () => {
    expect(
      gridConnectionView(
        row({ status: "error", failure: { remedy: "rate_limit" } }),
        new Set(["reg-1"])
      )
    ).toEqual({
      name: "Google",
      status: "waiting",
      remedy: "rate_limit",
      sourceHref: "/sources/reg-1",
      removable: false,
    });
  });

  it("is named by the pod's ONE name, whatever the tool is called", () => {
    expect(
      gridConnectionView(row({ sourceName: "Canva" }), new Set()).name
    ).toBe("Canva");
  });

  it("another member's connection opens its detail, never a Source page", () => {
    expect(
      gridConnectionView(row({ ownedByCaller: false }), new Set(["reg-1"]))
        .sourceHref
    ).toBeNull();
  });

  it("a connection that brings nothing in opens its detail", () => {
    expect(gridConnectionView(row(), new Set()).sourceHref).toBeNull();
  });

  it("a collapsed row opens the Source page of whichever registry row is the source", () => {
    expect(
      gridConnectionView(
        row({ registryConnectionIds: ["reg-1", "reg-2"] }),
        new Set(["reg-2"])
      ).sourceHref
    ).toBe("/sources/reg-2");
  });

  it("an orphan offers Remove to its owner only", () => {
    expect(gridConnectionView(row({ orphan: true }), new Set()).removable).toBe(
      true
    );
    expect(
      gridConnectionView(row({ orphan: true, ownedByCaller: false }), new Set())
        .removable
    ).toBe(false);
  });
});

/**
 * Sources dogfood round 3 (19 Dec 2026): a Google connection the provider
 * rate-limited, still bringing records in, showed a red "Error". Its chip word
 * follows the remedy, as the Source page's does.
 */
describe("a grid row's chip follows its remedy", () => {
  it.each([
    ["rate_limit", "waiting"],
    ["temporary", "waiting"],
    ["reconnect", "error"],
    ["provider_setup", "error"],
    ["permission", "error"],
    ["our_bug", "error"],
  ] as const)("%s → %s", (remedy, status) => {
    expect(
      gridConnectionView(
        row({ status: "error", failure: { remedy } }),
        new Set()
      ).status
    ).toBe(status);
  });

  it("a row that is not in error keeps the pod's own word", () => {
    expect(gridConnectionView(row(), new Set()).status).toBe("active");
    expect(
      gridConnectionView(
        row({ status: "needs_reauth", failure: { remedy: "reconnect" } }),
        new Set()
      ).status
    ).toBe("needs_reauth");
  });
});
