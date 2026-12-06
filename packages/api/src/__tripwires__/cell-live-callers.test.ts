/**
 * TRIPWIRE — every caller of `defineCell` says WHO may make the cell live.
 *
 * `defineCell` (services/cells/define-cell.ts) is the one writer of a live
 * cell version and does not check the person: its callers do (founder,
 * 7 Dec 2026: an owner or admin of the cell's space makes a version live, a
 * pod admin for a pod-wide cell; agents and editors propose;
 * `services/cells/cell-live-rule.ts`). A new caller that checks nothing would
 * let anyone it admits make a cell live, silently.
 *
 * DERIVED: every non-test `.ts` under packages/ and apps/ that imports
 * `define-cell.js` and calls `defineCell(` (comments stripped) joins the scan
 * by existing, and must be CLASSIFIED below with the evidence its class
 * requires:
 *   - install  : stamps `trustLevel: "installed"` (a person approved an
 *                install; the install doors keep their own gates);
 *   - gate     : asks the governance gate for `cell` / `define`, which asks
 *                `manage` of a person and files anyone else's write as a
 *                proposal (`utils/permission-check.ts`);
 *   - approver : asks `cellLiveRefusal(` of the person approving;
 *   - studio   : Cell Studio's upsert, owner or admin of the space only.
 *
 * NOT COVERED (stated): granularity is the FILE, not the call site: a file
 * with two `defineCell(` calls, one unguarded, passes if the evidence is
 * anywhere in it; and the evidence is textual, not proof the check runs
 * BEFORE the write (the behaviour is pinned by `cell-version-lifecycle.pglite`,
 * `cell-define-scope`, `cells.governance` and `permission-check.cell-live`).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..", "..", "..", "..");
const THE_WRITER = "packages/api/src/services/cells/define-cell.ts";

type Class = "install" | "gate" | "approver" | "studio";

const CLASSIFIED: Record<string, { class: Class; why: string }> = {
  "packages/api/src/services/cells/install-cell-from-definition.ts": {
    class: "install",
    why: "market.install, /packages/apply, cells.install, renderer bundles",
  },
  "packages/api/src/services/cells/marketplace-cell-lifecycle.ts": {
    class: "install",
    why: "Hub POST /cells/install and its cell/install approval",
  },
  "packages/api/src/routers/mcp/handlers/build.ts": {
    class: "gate",
    why: "MCP synap_create_cell",
  },
  "packages/api/src/routers/hub-protocol/rest/cells.ts": {
    class: "gate",
    why: "Hub POST /cells/define, every caller (a person's key included)",
  },
  "packages/api/src/routers/hub-protocol/widget-definitions.ts": {
    class: "gate",
    why: "Hub tRPC upsertWidgetDef",
  },
  "packages/api/src/routers/proposals/executors/cell.ts": {
    class: "approver",
    why: "the cell/define (and widget/register) approval",
  },
  "packages/api/src/utils/rule-loop-callers.ts": {
    class: "approver",
    why: "a playbook app's approval (create_cell)",
  },
  "packages/api/src/services/cells/cell-version-lifecycle.ts": {
    class: "approver",
    why: "cells.versions.approve and a named draft's approval",
  },
  "packages/api/src/routers/widget-definitions.ts": {
    class: "studio",
    why: "Cell Studio (tRPC widgetDefinitions.upsert)",
  },
};

const EVIDENCE: Record<Class, (code: string) => boolean> = {
  install: (c) => /trustLevel:\s*"installed"/.test(c),
  gate: (c) =>
    /checkPermissionOrPropose\(\{[\s\S]*?subjectType:\s*"cell",\s*action:\s*"define"/.test(
      c
    ),
  approver: (c) => /\bcellLiveRefusal\(/.test(c),
  studio: (c) =>
    /requireAdminRole\(\s*ctx\.workspaceRole,\s*cellLiveRuleMessage\("space"\)\s*\)/.test(
      c
    ),
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules" || name.startsWith("."))
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !/\.(test|spec)\./.test(name) &&
      !full.includes(`${sep}__tests__${sep}`)
    )
      out.push(full);
  }
  return out;
}

/** Does this source call the one writer? */
export function callsDefineCell(source: string): boolean {
  const code = stripComments(source, "ts");
  return (
    /define-cell\.js["']/.test(code) && /(?<![\w.])defineCell\(/.test(code)
  );
}

const scanned = [
  ...walk(join(REPO, "packages")),
  ...(statSync(join(REPO, "apps"), { throwIfNoEntry: false })
    ? walk(join(REPO, "apps"))
    : []),
];
const rel = (f: string) => relative(REPO, f).split(sep).join("/");
const callers = scanned
  .filter((f) => callsDefineCell(readFileSync(f, "utf8")))
  .map(rel)
  .filter((f) => f !== THE_WRITER)
  .sort();

describe("tripwire: every defineCell caller says who may make the cell live", () => {
  it("every caller is classified", () => {
    expect(
      callers.filter((f) => !(f in CLASSIFIED)),
      "A new caller of defineCell. Classify it in this file: an install door " +
        '(trustLevel: "installed"), the governance gate for cell/define, or ' +
        "cellLiveRefusal(...) of the approving person (cell-live-rule.ts)."
    ).toEqual([]);
  });

  it("every classified file still calls it and carries its class's evidence", () => {
    for (const [file, { class: cls }] of Object.entries(CLASSIFIED)) {
      expect(
        callers,
        `${file} no longer calls defineCell: drop its row`
      ).toContain(file);
      const code = stripComments(readFileSync(join(REPO, file), "utf8"), "ts");
      expect(EVIDENCE[cls](code), `${file} (${cls}) lost its check`).toBe(true);
    }
  });

  it("is not vacuous: the scan is wide and the detectors see their shapes", () => {
    expect(scanned.length).toBeGreaterThan(500);
    expect(callers.length).toBeGreaterThanOrEqual(9);
    expect(
      callsDefineCell(
        'import { defineCell } from "./define-cell.js";\nawait defineCell({})'
      )
    ).toBe(true);
    expect(
      callsDefineCell(
        'import { defineCell } from "./define-cell.js";\n// defineCell(x)'
      )
    ).toBe(false);
    expect(callsDefineCell("await client.defineCell(input)")).toBe(false);
    expect(EVIDENCE.approver("await cellLiveRefusal(userId, ws)")).toBe(true);
    expect(
      EVIDENCE.gate(
        'checkPermissionOrPropose({ userId, subjectType: "cell", action: "define" })'
      )
    ).toBe(true);
    expect(
      EVIDENCE.gate(
        'checkPermissionOrPropose({ userId, subjectType: "view", action: "create" })'
      )
    ).toBe(false);
  });
});
