/**
 * TRIPWIRE — `widget_definitions` has ONE authoring writer: `defineCell`.
 *
 * Two writers used to insert into this table. `defineCell` (MCP
 * `synap_create_cell`, Hub `POST /cells/define`, Cell Studio, the `cell/define`
 * approve executor) derives the rendererType, validates deps and emits
 * `widget_definition.*.completed`. The Hub `upsertWidgetDef` door and the
 * `widget/register` executor had their own `.insert(widgetDefinitions)`, which
 * skipped all three (effects map fbadd1c7 §3). Both now delegate.
 *
 * Derived, not hand-listed: every non-test `.ts` under packages/ and apps/ is
 * scanned, so a new writer anywhere is caught.
 *
 * The one allowed exception is `routers/sync.ts`: it REPLICATES rows keyed by
 * their existing id from a peer pod (not authoring; it already floors
 * trustLevel and rejects `native`, see widget-definitions.native-rejected.test).
 * That entry is pinned: if sync.ts stops inserting, the test fails so the
 * allowance cannot go stale.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..", "..", "..", "..");
const THE_WRITER = "packages/api/src/services/cells/define-cell.ts";
const REPLICATION_EXCEPTION = "packages/api/src/routers/sync.ts";
/** Gives a row that declares no reads the ones its code makes, once. */
const READS_CONVERSION = "packages/database/src/conversions/engine.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules" || name.startsWith("."))
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      /\.tsx?$/.test(name) &&
      !name.endsWith(".d.ts") &&
      !/\.(test|spec)\./.test(name) &&
      !full.includes(`${sep}__tests__${sep}`)
    )
      out.push(full);
  }
  return out;
}

/** The table as SQL may name it: quoted or not, with its schema or not. */
const SQL_TABLE = String.raw`(?:"?public"?\.)?"?widget_definitions\b"?`;

/** An INSERT into widget_definitions: drizzle call or raw SQL. */
export function insertsWidgetDefinitions(source: string): boolean {
  const code = stripComments(source, "ts");
  return (
    /\.insert\(\s*(?:\w+\.)*widgetDefinitions\s*\)/.test(code) ||
    new RegExp(`insert\\s+into\\s+${SQL_TABLE}`, "i").test(code)
  );
}

/**
 * An UPDATE of widget_definitions that sets a CONTENT column: what the frame
 * runs, reads or may reach (decision Q9,
 * `services/cells/cell-content-fingerprint.ts`), or the fingerprint itself. A
 * `.set(` that is not a plain object literal (a variable, a spread) cannot be
 * read here, so it counts as one.
 * An update elsewhere may retire a row (`isActive`); changing what an approved
 * cell runs is a new write through `defineCell`, which stamps its fingerprint.
 */
export function updatesWidgetDefinitionContent(source: string): boolean {
  const code = stripComments(source, "ts");
  const content =
    /\b(?:rendererSource|rendererType|deps|reads|externalHosts|contentSha256)\b|\.\.\.|\.set\((?!\s*\{)/;
  const drizzle = /\.update\(\s*(?:\w+\.)*widgetDefinitions\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = drizzle.exec(code))) {
    const rest = code.slice(m.index + m[0].length);
    const end = rest.search(/\.where\(|\.returning\(|;/);
    if (content.test(end === -1 ? rest : rest.slice(0, end))) return true;
  }
  // An alias may sit between the table and SET (`widget_definitions w SET`).
  return new RegExp(
    String.raw`update\s+(?:only\s+)?${SQL_TABLE}(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\s+[^;\x60]*\b(?:renderer_source|renderer_type|deps|reads|external_hosts|content_sha256)\b`,
    "i"
  ).test(code);
}

const scanned = [
  ...walk(join(REPO, "packages")),
  ...(statSync(join(REPO, "apps"), { throwIfNoEntry: false })
    ? walk(join(REPO, "apps"))
    : []),
];
const rel = (f: string) => relative(REPO, f).split(sep).join("/");

describe("tripwire: widget_definitions has one authoring writer", () => {
  it("only define-cell.ts (and the sync replicator) insert into it", () => {
    const writers = scanned
      .filter((f) => insertsWidgetDefinitions(readFileSync(f, "utf8")))
      .map(rel)
      .sort();
    expect(
      writers,
      "A second door inserts into widget_definitions. Route it through " +
        "defineCell (services/cells/define-cell.ts) so rendererType is derived, " +
        "deps are validated and widget_definition.*.completed is emitted."
    ).toEqual([REPLICATION_EXCEPTION, THE_WRITER].sort());
  });

  it("is not vacuous: the scan is wide and sees the real writer", () => {
    expect(scanned.length).toBeGreaterThan(500);
    expect(scanned.map(rel)).toContain(THE_WRITER);
    expect(scanned.some((f) => f.endsWith(".tsx"))).toBe(true);
    expect(
      insertsWidgetDefinitions(readFileSync(join(REPO, THE_WRITER), "utf8"))
    ).toBe(true);
  });

  it("the detector fires on each insert shape and ignores comments/reads", () => {
    expect(
      insertsWidgetDefinitions("await db.insert(widgetDefinitions).values(v)")
    ).toBe(true);
    expect(
      insertsWidgetDefinitions(
        "db.insert(schema.widgetDefinitions)\n.values(v)"
      )
    ).toBe(true);
    expect(
      insertsWidgetDefinitions("sql`INSERT INTO widget_definitions (x)`")
    ).toBe(true);
    expect(
      insertsWidgetDefinitions("sql`INSERT INTO public.widget_definitions (x)`")
    ).toBe(true);
    expect(
      insertsWidgetDefinitions(
        "// db.insert(widgetDefinitions)\n/* insert into widget_definitions */"
      )
    ).toBe(false);
    expect(
      insertsWidgetDefinitions("db.select().from(widgetDefinitions)")
    ).toBe(false);
  });

  it("only define-cell.ts changes a cell's content in place", () => {
    const writers = scanned
      .filter((f) => updatesWidgetDefinitionContent(readFileSync(f, "utf8")))
      .map(rel)
      .sort();
    expect(
      writers,
      "A second door rewrites a cell's content (source, mechanism, deps, " +
        "egress or its fingerprint) in place. Write it through defineCell " +
        "(services/cells/define-cell.ts), which stamps content_sha256, or file " +
        "a cell/define proposal."
    ).toEqual([THE_WRITER, READS_CONVERSION].sort());
  });

  it("the conversion only gives reads to a row that declares none, and no new site", () => {
    const code = stripComments(
      readFileSync(join(REPO, READS_CONVERSION), "utf8"),
      "ts"
    );
    const updates = code.match(/UPDATE widget_definitions[\s\S]*?`/g) ?? [];
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatch(/SET reads = [^,]*\s+WHERE [^`]*reads IS NULL/);
  });

  it("every writer that can change a stored cell's code or reads asks the one rule for its websites", () => {
    // Every insert that may land on a stored row, and every content update.
    const writers = scanned.filter((f) => {
      const src = readFileSync(f, "utf8");
      return (
        insertsWidgetDefinitions(src) || updatesWidgetDefinitionContent(src)
      );
    });
    const without = writers
      .filter(
        (f) =>
          !/\bkeepsItsSites\(/.test(
            stripComments(readFileSync(f, "utf8"), "ts")
          )
      )
      .map(rel);
    expect(
      without,
      "This file changes what a stored cell runs or reads. A person allowed " +
        "its websites for the code and reads it had: ask keepsItsSites(...) " +
        "(services/cells/cell-keeps-sites.ts) and clear externalHosts when it says no."
    ).toEqual([READS_CONVERSION]);
  });

  it("the content-update detector fires on each shape and ignores retire/reads", () => {
    expect(
      updatesWidgetDefinitionContent(
        "await db.update(widgetDefinitions).set({ rendererSource: s }).where(x)"
      )
    ).toBe(true);
    expect(
      updatesWidgetDefinitionContent(
        "db.update(schema.widgetDefinitions)\n.set({\n  deps,\n}).where(x)"
      )
    ).toBe(true);
    expect(
      updatesWidgetDefinitionContent(
        "sql`UPDATE widget_definitions SET renderer_source = ${s}`"
      )
    ).toBe(true);
    for (const table of [
      "widget_definitions w",
      "widget_definitions AS w",
      "public.widget_definitions",
      '"public"."widget_definitions" w',
      "ONLY widget_definitions",
    ]) {
      const sql = `sql\`UPDATE ${table} SET external_hosts = null\``;
      expect(updatesWidgetDefinitionContent(sql), table).toBe(true);
    }
    // Another table, and a retire under an alias.
    for (const sql of [
      "sql`UPDATE widget_definition_versions SET reads = null`",
      "sql`UPDATE widget_definitions w SET is_active = false`",
    ]) {
      expect(updatesWidgetDefinitionContent(sql), sql).toBe(false);
    }
    for (const shape of [
      "db.update(widgetDefinitions).set(patch).where(x)",
      "db.update(widgetDefinitions).set({ ...patch }).where(x)",
      "db.update(widgetDefinitions).set({ reads: r }).where(x)",
    ]) {
      expect(updatesWidgetDefinitionContent(shape), shape).toBe(true);
    }
    expect(
      updatesWidgetDefinitionContent(
        "db.update(widgetDefinitions).set({ isActive: false, updatedAt: d }).where(eq(widgetDefinitions.rendererType, t))"
      )
    ).toBe(false);
    expect(
      updatesWidgetDefinitionContent(
        "// db.update(widgetDefinitions).set({ rendererSource: s })"
      )
    ).toBe(false);
  });

  it("the replication exception is still real (no stale allowance)", () => {
    expect(
      insertsWidgetDefinitions(
        readFileSync(join(REPO, REPLICATION_EXCEPTION), "utf8")
      )
    ).toBe(true);
  });

  it("the Hub door and the legacy executor carry no insert of their own", () => {
    for (const f of [
      "packages/api/src/routers/hub-protocol/widget-definitions.ts",
      "packages/api/src/routers/proposals/executors/widget.ts",
    ]) {
      const code = stripComments(readFileSync(join(REPO, f), "utf8"), "ts");
      expect(code, f).not.toMatch(/onConflictDoUpdate/);
      expect(insertsWidgetDefinitions(code), f).toBe(false);
    }
  });
});

// ── Who may make a cell live: every caller of the one writer says ─────────
//
// `defineCell` is the one writer of a live cell version and does not check
// the person: its callers do (founder, 7 Dec 2026: an owner or admin of the
// cell's space makes a version live, a pod admin for a pod-wide cell; agents
// and editors propose; `services/cells/cell-live-rule.ts`). A new caller that
// checks nothing would let anyone it admits make a cell live, silently.
//
// DERIVED: every non-test `.ts` under packages/ and apps/ that imports
// `define-cell.js` and calls `defineCell(` (comments stripped) joins the scan
// by existing, and must be CLASSIFIED below with the evidence its class
// requires:
//   - install  : stamps `trustLevel: "installed"` (a person approved an
//                install; the install doors keep their own gates), and refuses
//                an acting agent (`refuseAgentCell(`: it never asks the check);
//   - marketplace: the same stamp, reached only through a door that asks the
//                gate for `cell` / `install`, or its approval;
//   - gate     : asks the governance gate for `cell` / `define`, which asks
//                `manage` of a person and files anyone else's write as a
//                proposal (`utils/permission-check.ts`);
//   - approver : asks `cellLiveRefusal(` of the person approving;
//   - studio   : Cell Studio's upsert, owner or admin of the space only, never
//                an acting agent (`refuseAgentCell(`).
//
// NOT COVERED (stated): granularity is the FILE, not the call site: a file
// with two `defineCell(` calls, one unguarded, passes if the evidence is
// anywhere in it; and the evidence is textual, not proof the check runs
// BEFORE the write (the behaviour is pinned by `cell-version-lifecycle.pglite`,
// `cell-define-scope`, `cells.governance`, `cells.key-confinement.pglite` and
// `permission-check.cell-live`). Kept in this file, not a tripwire of its
// own: same subject (the one cell writer), same scan.

type Class = "install" | "marketplace" | "gate" | "approver" | "studio";

const CLASSIFIED: Record<string, { class: Class; why: string }> = {
  "packages/api/src/services/cells/install-cell-from-definition.ts": {
    class: "install",
    why: "market.install, /packages/apply, cells.install, renderer bundles",
  },
  "packages/api/src/services/cells/marketplace-cell-lifecycle.ts": {
    class: "marketplace",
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
  install: (c) =>
    /trustLevel:\s*"installed"/.test(c) && /\brefuseAgentCell\(/.test(c),
  marketplace: (c) => /trustLevel:\s*"installed"/.test(c),
  gate: (c) =>
    /checkPermissionOrPropose\(\{[\s\S]*?subjectType:\s*"cell",\s*action:\s*"define"/.test(
      c
    ),
  approver: (c) => /\bcellLiveRefusal\(/.test(c),
  studio: (c) =>
    /requireAdminRole\(\s*ctx\.workspaceRole,\s*cellLiveRuleMessage\("space"\)\s*\)/.test(
      c
    ) && /\brefuseAgentCell\(/.test(c),
};

/** Does this source call the one writer? */
export function callsDefineCell(source: string): boolean {
  const code = stripComments(source, "ts");
  return (
    /define-cell\.js["']/.test(code) && /(?<![\w.])defineCell\(/.test(code)
  );
}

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

  it("the websites alone are written from one place, which asks who may", () => {
    const from = scanned
      .filter((f) =>
        /(?<!function )\bwriteSitesOnly\(/.test(
          stripComments(readFileSync(f, "utf8"), "ts")
        )
      )
      .map(rel);
    expect(from).toEqual([
      "packages/api/src/services/cells/cell-sites-request.ts",
    ]);
    expect(
      stripComments(readFileSync(join(REPO, from[0]!), "utf8"), "ts")
    ).toMatch(/\bcellLiveRefusal\([\s\S]*\bwriteSitesOnly\(/);
  });

  it("the marketplace install is reached only from the gated door and its approval", () => {
    const from = scanned
      .filter((f) =>
        /(?<!function )\binstallMarketplaceCell\(/.test(
          stripComments(readFileSync(f, "utf8"), "ts")
        )
      )
      .map(rel)
      .sort();
    expect(from).toEqual([
      "packages/api/src/routers/hub-protocol/rest/cells.ts",
      "packages/api/src/routers/proposals/executors/cell.ts",
    ]);
    expect(
      stripComments(readFileSync(join(REPO, from[0]!), "utf8"), "ts")
    ).toMatch(
      /checkPermissionOrPropose\(\{[\s\S]*?subjectType:\s*"cell",\s*action:\s*"install"/
    );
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
