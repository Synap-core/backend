import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The one scope of the "single path" guards: non-test source under
 * `packages/<pkg>/src` and `apps/<app>` (walked, so a new package, app or file
 * joins by existing). Migrations (`.sql`), root `scripts/` and the `scripts` folder of each package
 * (`packages/<pkg>/scripts`) are outside it.
 */
export const REPO = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "coverage",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "__mocks__",
  "tests",
  "test-e2e",
]);

/** A repo-relative path these guards read. */
export function isSourcePath(path: string): boolean {
  const parts = path.split("/");
  const file = parts.pop()!;
  const inRoot =
    (parts[0] === "packages" && parts[2] === "src") ||
    (parts[0] === "apps" && parts.length >= 2);
  return (
    inRoot &&
    parts.every((d) => !d.startsWith(".") && !SKIP_DIRS.has(d)) &&
    !file.startsWith(".") &&
    /\.(ts|tsx|mts)$/.test(file) &&
    !/\.(test|spec)\.(ts|tsx|mts)$/.test(file) &&
    !file.endsWith(".d.ts")
  );
}

/** Every file of the scope on disk, repo-relative. */
export function listSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        const rel = relative(REPO, full).split("\\").join("/");
        if (isSourcePath(rel)) out.push(rel);
      }
    }
  };
  for (const top of ["apps", "packages"]) {
    if (existsSync(join(REPO, top))) walk(join(REPO, top));
  }
  return out;
}
