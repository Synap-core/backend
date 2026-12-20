/**
 * TRIPWIRE: the palette's Enter rule has ONE home, `palette/enter.ts`
 * (founder decision proposal 3f134399: "the routes/Enter rule moves to
 * @synap-core/types under a tripwire").
 *
 * WHY. Two palettes that each decide where Enter rests drift: one opens a
 * record on "acme", the other asks; one writes on Enter, the other never
 * does. The rule's functions are defined once, here, and every host imports
 * them (`@synap-core/types/palette`).
 *
 * WHAT IT SCANS. Every TypeScript source file of this repository's apps and
 * packages (DERIVED by walking `apps/` and `packages/`, never listed; build
 * output, dependencies and tests skipped), for a declaration of one of the
 * rule's functions (`function <name>` or `const <name> =`). It asserts each
 * name is declared exactly once, in `packages/types/src/palette/enter.ts`:
 * a twin anywhere fails, and so does the home losing it.
 *
 * WHAT IT DOES NOT SEE. Other repositories (app-bases carries its own
 * tripwire, `command-palette/__tripwires__/one-enter-rule.tripwire.test.ts`,
 * until its palette brain imports this module), and a rule re-implemented
 * under another name.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOME = ["packages", "types", "src", "palette", "enter.ts"].join("/");
const RULE_FUNCTIONS = [
  "isStrongMatch",
  "paletteEnterIndex",
  "paletteRouteOf",
] as const;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
]);

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      yield* sourceFiles(path);
    } else if (
      /\.(ts|tsx|mts)$/.test(name) &&
      !/\.d\.ts$/.test(name) &&
      !/\.test\.tsx?$/.test(name)
    ) {
      yield path;
    }
  }
}

/** Where each rule function is declared, as repo-relative paths. */
function declarationSites(): Record<string, string[]> {
  const sites: Record<string, string[]> = Object.fromEntries(
    RULE_FUNCTIONS.map((name) => [name, [] as string[]])
  );
  const declares = new RegExp(
    `\\b(?:function\\s+(${RULE_FUNCTIONS.join("|")})\\b|const\\s+(${RULE_FUNCTIONS.join("|")})\\s*[:=])`,
    "g"
  );
  for (const top of ["apps", "packages"]) {
    for (const file of sourceFiles(join(ROOT, top))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(declares)) {
        sites[m[1] ?? m[2]!]!.push(relative(ROOT, file).split(sep).join("/"));
      }
    }
  }
  return sites;
}

describe("the palette's Enter rule has one home", () => {
  it("each rule function is declared exactly once, in palette/enter.ts", () => {
    const sites = declarationSites();
    for (const name of RULE_FUNCTIONS) {
      expect(sites[name], name).toEqual([HOME]);
    }
  });
});
