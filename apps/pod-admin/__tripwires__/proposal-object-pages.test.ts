/**
 * TRIPWIRE: every object page a request is routed to draws the change there
 * (founder, 7 Dec 2026: "the link to an update is a link to the view with,
 * inside of it, the update").
 *
 * THE rule of where a request opens (`proposalOpenPath`,
 * `@synap-core/types/proposals`) sends a request to `/open/<page>/<id>` for
 * every page in `PROPOSAL_OBJECT_PAGES`. A page that does not hold the
 * waiting changes (`useProposedChanges`) and draw their door
 * (`<ProposedChangesDoor`) would open the object with the change nowhere on
 * it: the request's link would land on a page that cannot show or decide it.
 *
 * DERIVED, never hand-listed: the pages are the table's values; each page's
 * component is read from the `/open/:type/:id` switch (`OpenSurface.tsx`,
 * `case "<page>": return <XView`), its file from that component's import,
 * then the files that file imports from this app, two levels deep (a view
 * that delegates to an object body: `SkillView` → `SkillObject`). Source is
 * scanned with comments stripped.
 *
 * Not covered: that the door is drawn on the branch the page renders for a
 * request (a door behind an unused branch passes); a door two imports deeper
 * than the view's own body. A page joins the table only through the types
 * rule, so a new page is checked by existing there.
 */

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PROPOSAL_OBJECT_PAGES } from "@synap-core/types/proposals";
import { stripComments } from "../../../scripts/strip-comments.mjs";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SWITCH = join(APP_ROOT, "app/open/[type]/[id]/OpenSurface.tsx");
const DEPTH = 2;

/** `case "skill":` then `return <SkillView` (parenthesised or not). */
const CASE = /case\s+"([a-z_]+)"\s*:\s*return\s*\(?\s*<([A-Z]\w*)/g;
/** A value import's names and its relative source. */
const IMPORT = /import\s*\{([^}]*)\}\s*from\s*["'](\.{1,2}\/[^"']+)["']/g;
const HOLDS = /\buseProposedChanges\s*\(/;
const DRAWS = /<ProposedChangesDoor\b/;

const read = (file: string) => stripComments(readFileSync(file, "utf8"), "ts");
const rel = (file: string) => relative(APP_ROOT, file).split(sep).join("/");

function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const c of [
    `${base}.tsx`,
    `${base}.ts`,
    join(base, "index.tsx"),
    join(base, "index.ts"),
  ])
    if (existsSync(c)) return c;
  return null;
}

/** Each relative import's names → its file, for one source. */
function importsOf(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of read(file).matchAll(IMPORT)) {
    const target = resolveImport(file, m[2]!);
    if (!target) continue;
    for (const name of m[1]!.split(",")) {
      const local = name
        .replace(/^\s*type\s+/, "")
        .split(/\s+as\s+/)
        .pop()!
        .trim();
      if (local) out.set(local, target);
    }
  }
  return out;
}

/** The file and the app files it imports, `DEPTH` levels deep. */
function reach(file: string): string[] {
  const seen = new Set([file]);
  let frontier = [file];
  for (let d = 0; d < DEPTH; d++) {
    const next: string[] = [];
    for (const f of frontier)
      for (const target of importsOf(f).values())
        if (!seen.has(target) && target.startsWith(join(APP_ROOT, "app"))) {
          seen.add(target);
          next.push(target);
        }
    frontier = next;
  }
  return [...seen];
}

const SWITCH_SRC = read(SWITCH);
const CASES = new Map(
  [...SWITCH_SRC.matchAll(CASE)].map((m) => [m[1]!, m[2]!] as const)
);
const SWITCH_IMPORTS = importsOf(SWITCH);
const PAGES = [...new Set(Object.values(PROPOSAL_OBJECT_PAGES))];

describe("TRIPWIRE: every page a request opens on draws the change", () => {
  it("reads the table, the switch and the imports (non-vacuity)", () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(4);
    expect(CASES.size).toBeGreaterThan(10);
    expect(SWITCH_IMPORTS.size).toBeGreaterThan(10);
    const sample = 'case "skill":\n          return <SkillView id={x} />;';
    expect([...sample.matchAll(CASE)].map((m) => m[2])).toEqual(["SkillView"]);
    const wrapped = 'case "playbook":\n  return (\n    <PlaybookView a />';
    expect([...wrapped.matchAll(CASE)].map((m) => m[2])).toEqual([
      "PlaybookView",
    ]);
    expect(HOLDS.test("const proposed = useProposedChanges(id, {")).toBe(true);
    expect(DRAWS.test("<ProposedChangesDoor changes={proposed}>")).toBe(true);
  });

  it.each(PAGES)(
    "/open/%s holds the waiting changes and draws their door",
    (page) => {
      const component = CASES.get(page);
      expect(component, `OpenSurface.tsx renders /open/${page}`).toBeDefined();
      const file = SWITCH_IMPORTS.get(component!);
      expect(file, `OpenSurface.tsx imports ${component}`).toBeDefined();
      const doors = reach(file!).filter((f) => {
        const src = read(f);
        return HOLDS.test(src) && DRAWS.test(src);
      });
      expect(
        doors.map(rel),
        `/open/${page} (${rel(file!)}) is where proposalOpenPath sends a request: it must call useProposedChanges and draw <ProposedChangesDoor>, or the request lands on a page that shows no change. Mount the door, or take the kind out of PROPOSAL_OBJECT_PAGES.`
      ).not.toEqual([]);
    }
  );
});
