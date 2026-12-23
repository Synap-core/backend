/**
 * Every preflight door hands the preflight the kinds the definition's
 * dependencies declare, so it judges a create exactly as the create door does.
 *
 * Synap report ad4b96dc: the create door (`applyLayerOne` →
 * `createWorkspaceFromDefinition`) resolves a kind a definition borrows from a
 * `require`d dependency (crm → foundation's `offer`) through
 * `dependencyProfiles`. A preflight door that does not pass them refuses (422)
 * what the apply would build, and `admitTemplateApply` runs the preflight
 * BEFORE `/apply`: the official crm would stay uninstallable through that door.
 * What the preflight does with them is pinned behaviourally by @synap/database
 * `__tests__/preflight-compose-target.test.ts`.
 *
 * Pinned by source scan: each `preflightWorkspaceFromDefinition({ … })` call
 * in `packages/api/src` (the set is DERIVED, so a new door joins by existing)
 * names both `composeTarget` and `dependencyProfiles` in its argument object.
 *
 * NOT covered, measured: the scan reads the call's own object literal; an
 * argument object assembled elsewhere and passed by name is not seen (none
 * today: the self-check below counts the literal calls). It checks the key is
 * PASSED, not what it is computed from.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const API_SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !/\.test\.ts$/.test(name) &&
      !p.includes("__tests__") &&
      !p.includes("__tripwires__")
    )
      out.push(p);
  }
  return out;
}

const CALL = /\bpreflightWorkspaceFromDefinition\s*\(\s*\{/g;

/** The argument object of each call, braces balanced (strings are kept intact by stripComments). */
function callObjects(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(CALL)) {
    let depth = 0;
    const start = m.index! + m[0].length - 1;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        out.push(src.slice(start, i + 1));
        break;
      }
    }
  }
  return out;
}

describe("preflight doors pass the dependencies' kinds", () => {
  const calls = walk(API_SRC).flatMap((path) =>
    callObjects(stripComments(readFileSync(path, "utf8"), "ts")).map((obj) => ({
      file: relative(API_SRC, path),
      obj,
    }))
  );

  it("sees the doors (non-vacuity: the four preflight doors of Dec 2026)", () => {
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(
      callObjects(
        "preflightWorkspaceFromDefinition({ a: { b: 1 }, dependencyProfiles: x })"
      )
    ).toEqual(["{ a: { b: 1 }, dependencyProfiles: x }"]);
  });

  it("every call names composeTarget and dependencyProfiles", () => {
    const missing = calls
      .filter(
        ({ obj }) =>
          !/\bcomposeTarget\b/.test(obj) ||
          !/\bdependencyProfiles\s*:/.test(obj)
      )
      .map(({ file }) => file);
    expect(missing).toEqual([]);
  });
});
