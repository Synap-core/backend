/**
 * TRIPWIRE: a Hub REST route that writes a space's settings goes through a
 * write gate. Both sides are DERIVED: the routes from the served app, the
 * helpers that write settings from the api's source. A handler is a settings
 * writer when it writes the space itself or calls such a helper; a helper that
 * names a gate of its own is not one.
 *
 * Shrink-only: a route on the list below names no gate, with its reason. A new
 * one fails, and so does a row that is fixed or gone.
 *
 * Cannot see: a write two calls below the handler or behind a tRPC procedure,
 * nor whether a gate named in a handler runs on every branch.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * The served source of an import reads `(0, __vi_import_1__.name)(`. A digit
 * may follow the name: one a handler imports again inside itself is served
 * renamed (`checkPermissionOrPropose2(`).
 */
const callOf = (names: readonly string[]) =>
  new RegExp(`\\b(?:${names.join("|")})\\d*\\)?\\s*\\(`);
const WRITES =
  /\.(?:mergeSettings|mergeDelivery)\s*\(|\.update\(\s*(?:\w+\.)?workspaces\s*\)/;
const GATE = callOf(["checkPermissionOrPropose", "assertWorkspaceWrite"]);

/** Names no gate today. Only ever shorter. */
const NO_GATE: Readonly<Record<string, string>> = {
  "POST /workspaces/provision-agent":
    "Sets the space it just made for the caller's own agent (`agentBelongsTo`).",
};

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!/^(?:__tests__|__tripwires__|node_modules)$/.test(e.name))
        sources(full, out);
    } else if (e.name.endsWith(".ts") && !/\.(?:test|d)\.ts$/.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

const withoutComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Exported functions whose own body writes a space's settings, ungated. */
export function settingsWriters(source: string): string[] {
  return [
    ...source.matchAll(/^export (?:async )?function (\w+)[\s\S]*?^}$/gm),
  ].flatMap(([whole, name]) => {
    const body = withoutComments(whole);
    return WRITES.test(body) && !GATE.test(body) ? [name!] : [];
  });
}

const helpers = sources(SRC).flatMap((f) =>
  settingsWriters(readFileSync(f, "utf8"))
);
const CALLS_HELPER = callOf(helpers);

const writers = (
  hubProtocolRestApp.routes as Array<{
    method: string;
    path: string;
    handler: (...a: unknown[]) => unknown;
  }>
)
  .filter((r) => !["ALL", "GET", "HEAD"].includes(r.method))
  .map((r) => ({
    key: `${r.method} ${r.path}`,
    source: withoutComments(String(r.handler)),
  }))
  .filter((r) => WRITES.test(r.source) || CALLS_HELPER.test(r.source));

describe("Hub routes that write a space's settings", () => {
  it("sees the helpers and the known writers (non-vacuity)", () => {
    expect(helpers).toEqual(
      expect.arrayContaining([
        "applyDeliveryPreferences",
        "applyProviderRouting",
        "mergeWorkspaceSourceEdges",
        "setWorkspacePublicProjection",
      ])
    );
    expect(writers.map((r) => r.key)).toEqual(
      expect.arrayContaining([
        "PATCH /workspaces/:workspaceId/delivery-preferences",
        "PATCH /workspaces/:workspaceId/eve-provider-routing",
        "PATCH /workspaces/:workspaceId/source-edges",
        "PATCH /workspaces/:workspaceId/public-projection",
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
      [
        ...new Set(
          writers.filter((r) => !GATE.test(r.source)).map((r) => r.key)
        ),
      ].sort()
    ).toEqual(Object.keys(NO_GATE).sort());
  });

  it("self-check: a helper that writes is found, one that gates first is not", () => {
    expect(
      settingsWriters(
        [
          "export async function plain(a: {",
          "  id: string;",
          "}): Promise<void> {",
          "  await repo.mergeSettings(a.id, {}, u);",
          "}",
          "export async function gated(id: string) {",
          "  await checkPermissionOrPropose({ id });",
          "  await repo.mergeSettings(id, {}, u);",
          "}",
          "export function reads(id: string) {",
          "  // repo.mergeSettings(id)",
          "  return id;",
          "}",
          "",
        ].join("\n")
      )
    ).toEqual(["plain"]);
  });
});
