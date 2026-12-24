/**
 * The server render keeps `useEffect` calls as written.
 *
 * With Next's `optimizeServerReact` on (its default), the SSR layer rewrites
 * `useEffect(fn)` into `process.env.__NEXT_PRIVATE_MINIMIZE_MACRO_FALSE &&
 * useEffect(fn)` and binds `process` to a module-level import. A minified
 * build can name a function's own `const` the same as that import and declare
 * it after the first effect, and the render throws
 * `Cannot access '<x>' before initialization` on every signed-in page (the
 * production incident of 10 Dec 2026: HTTP 500, empty shell, a client render
 * whose inline runtime script never ran, so every tRPC call went to the
 * console's own origin and sign-out only reloaded).
 *
 * Whether the names collide depends on the build, so no source-level check can
 * see it: the switch is the only thing to pin. Reads the config Next itself
 * loads, so dropping or renaming the key fails.
 */
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("server render effects", () => {
  it("does not rewrite useEffect on the server", () => {
    expect(nextConfig.experimental?.optimizeServerReact).toBe(false);
  });
});
