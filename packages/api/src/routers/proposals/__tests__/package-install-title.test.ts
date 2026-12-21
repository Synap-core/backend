/**
 * A package install request names the package it installs (finding
 * bc420849). `market.install` files every kind as `capability` +
 * `capability.install`, so the display door titled a renderer pack's install
 * "Install Tool": the person approving could not see what it installs. The
 * ONE title reader (`proposalHeading`) now reads the package's kind and name
 * from the payload, and the display door takes its heading.
 *
 * Driven with the payload `runMarketInstall` files (`marketplace-install.ts`).
 */
import { describe, it, expect } from "vitest";
import { proposalDisplaySummary } from "../display.js";

const summaryOf = (data: Record<string, unknown>, targetName?: string) =>
  proposalDisplaySummary({
    proposalType: "capability.install",
    request: {
      targetType: "capability",
      changeType: "install",
      data,
    } as never,
    ...(targetName ? { targetName } : {}),
  });

describe("capability.install: the request names the package, never 'Install Tool'", () => {
  it("a renderer pack (no catalog row) is named by its slug", () => {
    const title = summaryOf({
      slug: "synap-renderers",
      kind: "renderer-bundle",
      version: "h-63d10edd06dd",
      source: "synap",
      installReach: "pod",
      params: {},
    });
    expect(title).toBe('Install Renderer pack "synap-renderers"');
    expect(title).not.toMatch(/Tool/);
  });

  it("a catalog package is named by the name the filing door stored", () => {
    expect(
      summaryOf(
        {
          slug: "weekly-digest",
          kind: "automation",
          targetName: "Weekly digest",
          installReach: "workspace",
        },
        "Weekly digest"
      )
    ).toBe('Install Automation "Weekly digest"');
  });
});
