/**
 * TRIPWIRE: a Hub REST route that writes a space's settings goes through a
 * write gate. The routes are DERIVED from the served app; a handler is a
 * settings writer when its own source writes the space through the repository.
 *
 * Shrink-only: a route on the list below writes before any gate and waits for
 * its own change. A new one fails, and so does a row that is fixed or gone.
 *
 * Cannot see: a settings write one call deeper than the handler, nor whether a
 * gate named in a handler runs on every branch.
 */
import { describe, expect, it } from "vitest";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";

const WRITES_SETTINGS =
  /\bmergeSettings\)?\s*\(|\bapplyDeliveryPreferences\)?\s*\(|\bsetWorkspacePublicProjection\)?\s*\(|\bmergeWorkspaceSourceEdges\)?\s*\(|\.update\(\s*(?:\(0,\s*)?(?:\w+\.)?workspaces\b/;
/**
 * A digit may follow the name: a handler that imports the gate again inside
 * itself is served with the inner one renamed (`checkPermissionOrPropose2(`).
 */
const GATE = /\b(?:checkPermissionOrPropose|assertWorkspaceWrite)\d*\)?\s*\(/;

/** Written before any gate today. Only ever shorter. */
const NOT_YET_GATED = ["PATCH /workspaces/:workspaceId/eve-provider-routing"];

const writers = (
  hubProtocolRestApp.routes as Array<{
    method: string;
    path: string;
    handler: (...a: unknown[]) => unknown;
  }>
)
  .filter((r) => !["ALL", "GET", "HEAD"].includes(r.method))
  .map((r) => ({ key: `${r.method} ${r.path}`, source: String(r.handler) }))
  .filter((r) => WRITES_SETTINGS.test(r.source));

describe("Hub routes that write a space's settings", () => {
  it("sees the known writers (non-vacuity)", () => {
    expect(writers.map((r) => r.key)).toEqual(
      expect.arrayContaining([
        "PATCH /workspaces/:workspaceId/delivery-preferences",
        "PATCH /workspaces/:workspaceId/source-edges",
        "PATCH /workspaces/:workspaceId/public-projection",
        "PATCH /workspaces/:workspaceId/eve-provider-routing",
      ])
    );
  });

  it("self-check: the served spellings of a gate count, a mention does not", () => {
    for (const s of [
      "await checkPermissionOrPropose({",
      "await (0, __vi_import_5__.checkPermissionOrPropose)({",
      "const perm = await checkPermissionOrPropose2({",
    ])
      expect(GATE.test(s), s).toBe(true);
    for (const s of [
      "const { checkPermissionOrPropose: checkPermissionOrPropose2 } = await x();",
      "checkPermissionOrProposeLater({",
    ])
      expect(GATE.test(s), s).toBe(false);
  });

  it("each names a write gate, but for the shrinking list", () => {
    expect(
      writers.filter((r) => !GATE.test(r.source)).map((r) => r.key)
    ).toEqual(NOT_YET_GATED);
  });
});
