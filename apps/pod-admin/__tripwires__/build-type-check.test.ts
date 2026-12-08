/**
 * Pod admin is type-checked once, by its `typecheck` script, never again
 * inside `next build` (decision 7cc27d66, founder, 7 Dec 2026).
 *
 * The `tsc` that `next build` runs measured 1.07 GB RSS on a pod host
 * (6 Dec 2026), repeating what CI's `pnpm typecheck` had already checked.
 * Skipping it is only safe while the script still checks what the build
 * checked: Next's generated route and page types (`next typegen`), then the
 * whole app (`tsc --noEmit`, whose tsconfig includes `.next/types`).
 *
 * Reads the config Next itself loads and the scripts turbo runs. It does not
 * prove CI runs `pnpm typecheck` (the Release gate's step does).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const pkg = JSON.parse(
  readFileSync(join(__dirname, "..", "package.json"), "utf8")
) as { scripts: Record<string, string> };
const tsconfig = readFileSync(join(__dirname, "..", "tsconfig.json"), "utf8");

describe("pod admin is type-checked once", () => {
  it("next build skips its own type check", () => {
    expect(nextConfig.typescript?.ignoreBuildErrors).toBe(true);
  });

  it("the typecheck script generates Next's types, then checks the app", () => {
    expect(pkg.scripts.typecheck).toBe("next typegen && tsc --noEmit");
  });

  it("the build is the plain next build (no second type check added)", () => {
    expect(pkg.scripts.build).toBe("next build --webpack");
  });

  it("tsc reads the generated route types", () => {
    expect(tsconfig).toContain('".next/types/**/*.ts"');
  });
});
