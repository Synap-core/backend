import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * ONE rule says whether an object opens on a page chosen for it or on its
 * normal version (founder, 30 Dec 2026): `object-versions.tsx`. Every page of
 * an object goes through it, and no page decides beside it.
 *
 * The pages are DERIVED: what `OpenSurface.tsx` routes to, so a new kind is
 * here by existing. A page passes when it, or the object body it imports from
 * `app/_lib/object/views`, mounts `<ObjectVersions`.
 *
 * `LEFT` is the ONE list of the pages that do not, each with its reason; an
 * entry whose page goes through the rule fails here.
 *
 * A console page that draws a Home (`<ScopeHome`) goes through it too, or is
 * in `OTHER_HOMES` with its reason.
 *
 * Not seen: a console route that draws an object without any of these files,
 * and a decision made through a helper that uses none of the names in
 * `DECIDES`.
 */

const APP = join(fileURLToPath(new URL(".", import.meta.url)), "..", "app");
const OPEN_VIEWS = join(APP, "open", "_views");
const OBJECT_VIEWS = join(APP, "_lib", "object", "views");

const NO_CHOICE = "no page can be chosen for it";

const LEFT: Record<string, string> = {
  "agent-view": NO_CHOICE,
  "cell-view": NO_CHOICE,
  "skill-view": NO_CHOICE,
  "tool-view": NO_CHOICE,
  "channel-view": "always the room, the pack's own page cell",
  "attached-surface-view": "one surface the address names",
  "document-print-view": "a document on paper",
  "bounce-view": "names an object it does not draw",
};

/** Files that read a choice themselves, and why that is not a second rule. */
const MAY_DECIDE: Record<string, string> = {
  "object-versions.tsx": "the rule",
  "versions-model.ts": "the rule",
  "entity-body.tsx": "one version only: beside a page, an approved request",
  "channel-view.tsx": "places the room, never chosen",
  "goal-object.tsx": "⋯ offers to give or change its Home",
  "map-view.tsx": "its normal version's Home tab: the invitation, Change Home",
  "project-view.tsx":
    "its normal version's Home tab: the invitation, Change Home",
};

/** Console files that draw a Home which is not the page of one object. */
const OTHER_HOMES: Record<string, string> = {
  [join("kinds", "_lib", "kind-page.tsx")]: "a kind's, beside its records",
  [join("projects", "[id]", "spaces", "[spaceId]", "page.tsx")]:
    "a space's, narrowed to one project",
};

const DECIDES =
  /\b(?:readAttachedLooks|chosenPageOf|useObjectRenderer|useDrawnRenderer|useHomeState|ScopeHome\w*|WithCellPresentation|isPageCell|cellPresentation|getEffectiveRenderers|attachedLook)\b|\bframe\.page\b/;

const read = (path: string) => stripComments(readFileSync(path, "utf8"), "ts");

/** The files of `from "…"` in `source` that sit in `dir`. */
function importsIn(source: string, file: string, dir: string): string[] {
  return [...source.matchAll(/from\s+"(\.[^"]+)"/g)]
    .map((m) => join(dirname(file), `${m[1]!}.tsx`))
    .filter((path) => dirname(path) === dir && existsSync(path));
}

const OPEN_SURFACE = join(APP, "open", "[type]", "[id]", "OpenSurface.tsx");
const PAGES = importsIn(read(OPEN_SURFACE), OPEN_SURFACE, OPEN_VIEWS);
const nameOf = (path: string) => basename(path, ".tsx");

function usesTheRule(page: string): boolean {
  const source = read(page);
  return [source, ...importsIn(source, page, OBJECT_VIEWS).map(read)].some(
    (body) => /<ObjectVersions\b/.test(body)
  );
}

describe("an object's page and its normal version: one rule", () => {
  it("finds the pages it is about", () => {
    expect(PAGES.length).toBeGreaterThan(15);
    expect(PAGES.map(nameOf)).toContain("playbook-view");
  });

  it("every object page goes through it, or is listed as left with a reason", () => {
    const without = PAGES.filter((page) => !usesTheRule(page)).map(nameOf);
    expect(without.sort()).toEqual(Object.keys(LEFT).sort());
  });

  it("every console page that draws a Home goes through it, or says why not", () => {
    const admin = join(APP, "(admin)");
    const drawing = (
      readdirSync(admin, { recursive: true, encoding: "utf8" }) as string[]
    )
      .filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f))
      .filter((f) => /<ScopeHome\b/.test(read(join(admin, f))));
    expect(drawing).toContain(join("workspaces", "[id]", "page.tsx"));
    const without = drawing.filter(
      (f) => !/<ObjectVersions\b/.test(read(join(admin, f)))
    );
    expect(without.sort()).toEqual(Object.keys(OTHER_HOMES).sort());
  });

  it("no object view decides beside it", () => {
    const files = [OPEN_VIEWS, OBJECT_VIEWS].flatMap((dir) =>
      readdirSync(dir)
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f) => join(dir, f))
    );
    const deciding = files.filter((f) => DECIDES.test(read(f)));
    expect(deciding.map((f) => basename(f)).sort()).toEqual(
      Object.keys(MAY_DECIDE).sort()
    );
  });
});
