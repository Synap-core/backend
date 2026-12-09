/**
 * `InstallationView.toolState`: what the tool last said about itself, as the
 * doors return it (pod admin's "Installed here", Hub `GET /installations`,
 * MCP `synap_list_installations`). Driven through the real
 * `toInstallationView` from a stored row. Rules out:
 *   - a paused tool invisible (the health folds only `stopped` into
 *     `degraded`, so `paused` reached nobody before);
 *   - a stale "stopped" shown forever (the same freshness rule the health
 *     reads, `toolStateFresh`: its check window).
 */
import { describe, expect, it } from "vitest";
import type { InstallationRow } from "@synap/database/schema";
import { toInstallationView } from "./installations.js";

const NOW = new Date("2026-12-05T12:00:00.000Z");

function stored(tool: unknown): InstallationRow {
  return {
    id: "i-1",
    userId: "person-1",
    workspaceId: null,
    kind: "tool",
    capabilityId: null,
    capabilityKey: "screen-recorder",
    capabilityVersion: null,
    upstreamVersion: null,
    machineUserId: "pc-1",
    agentUserId: null,
    apiKeyId: null,
    proposalId: null,
    // A one-day check window: what "fresh" means for this tool.
    manifest: { verify: { reverifyEvery: "P1D" } },
    digests: {},
    settings: {},
    locations: {},
    desiredState: "installed",
    desiredVersion: null,
    approvedAt: null,
    approvedBy: null,
    status: "installed",
    statusDetail: null,
    observedVersion: null,
    observedOs: "darwin",
    observedArch: null,
    health: tool ? ({ tool } as InstallationRow["health"]) : null,
    verifiedAt: new Date("2026-12-05T11:00:00.000Z"),
    lastReportAt: null,
    installedAt: new Date("2026-12-01T00:00:00.000Z"),
    removedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: NOW,
  } as InstallationRow;
}

describe("toInstallationView — the tool's own state", () => {
  it("a fresh pause reaches the view, with its reason", () => {
    const view = toInstallationView(
      stored({
        state: "paused",
        reason: "turned off by you",
        reportedAt: "2026-12-05T11:30:00.000Z",
      }),
      "Studio Mac",
      NOW
    );
    expect(view.toolState).toEqual({
      state: "paused",
      reason: "turned off by you",
      since: null,
      reportedAt: "2026-12-05T11:30:00.000Z",
    });
  });

  it("a stale stop is not shown (older than its check window)", () => {
    const view = toInstallationView(
      stored({
        state: "stopped",
        reason: "only 2.8 GB free",
        reportedAt: "2026-12-03T11:30:00.000Z",
      }),
      "Studio Mac",
      NOW
    );
    expect(view.toolState).toBeNull();
    expect(view.health).not.toBe("degraded");
  });

  it("a fresh stop: the state and the degraded health agree", () => {
    const view = toInstallationView(
      stored({
        state: "stopped",
        reason: "only 2.8 GB free",
        reportedAt: "2026-12-05T11:30:00.000Z",
      }),
      "Studio Mac",
      NOW
    );
    expect(view.toolState?.state).toBe("stopped");
    expect(view.health).toBe("degraded");
  });

  it("nothing said: null", () => {
    expect(
      toInstallationView(stored(null), "Studio Mac", NOW).toolState
    ).toBeNull();
  });
});
