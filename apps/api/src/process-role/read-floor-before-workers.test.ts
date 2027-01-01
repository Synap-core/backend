/**
 * The process that runs the automation jobs reads records through the entity
 * read floor the API registers (`registerObjectRoomFloor`, in
 * `utils/object-room-floors.ts`, which `access/index.ts` imports). The jobs ask
 * it (`readableObjectIds`, `everybodyReadsWhere`) and fail closed, or throw,
 * without it, so it must be there before the first job runs.
 *
 *   - in every role that runs the workers, the starter that loads `@synap/api`
 *     (`jobs-ioc-slots`) comes before the one that starts them
 *     (`pg-boss-workers`), in the same phase, and starters run in table order;
 *   - that starter loads the `@synap/api` barrel itself;
 *   - the barrel's own import graph reaches the module that registers the
 *     floors, through `access/index.ts`;
 *   - loading that module registers every floor they ask (read through
 *     `@synap/api/document-access`, a small entry that imports it, so the
 *     test does not load the whole API).
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

import { startersFor } from "./background-starters.js";
import type { ProcessRole } from "@synap/jobs";

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = resolve(here, "../../../../packages/api/src");

/** The relative modules a source file imports or re-exports statically. */
function staticImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = [
    ...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?from\s+"(\.[^"]+)"/g),
    ...text.matchAll(/(?:^|\n)\s*import\s+"(\.[^"]+)"/g),
  ].map((m) => m[1]!);
  return specs.flatMap((spec) => {
    const base = resolve(dirname(file), spec).replace(/\.js$/, "");
    return [`${base}.ts`, `${base}/index.ts`].filter((p) => existsSync(p));
  });
}

/** Every module the barrel reaches by static imports, from `src/index.ts`. */
function barrelGraph(): Set<string> {
  const seen = new Set<string>();
  const todo = [resolve(apiSrc, "index.ts")];
  while (todo.length > 0) {
    const file = todo.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    todo.push(...staticImports(file));
  }
  return seen;
}

describe("the entity read floor is there before the first job runs", () => {
  it.each(["all", "worker"] as ProcessRole[])(
    "%s: the API is loaded before the workers start",
    (role) => {
      const keys = startersFor(role, "listening").map((s) => s.key);
      const workers = keys.indexOf("pg-boss-workers");
      expect(workers).toBeGreaterThan(-1);
      const slots = keys.indexOf("jobs-ioc-slots");
      expect(slots).toBeGreaterThan(-1);
      expect(slots).toBeLessThan(workers);
    }
  );

  it("the starter before the workers loads the @synap/api barrel", () => {
    const text = readFileSync(resolve(here, "background-starters.ts"), "utf8");
    const start = text.indexOf('key: "jobs-ioc-slots"');
    const end = text.indexOf('key: "pg-boss-workers"', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(text.slice(start, end)).toContain('await import("@synap/api")');
  });

  it("the barrel reaches the module that registers the floors, through access/index", () => {
    const graph = barrelGraph();
    // Non-vacuity: the walk reads the barrel's graph, not one file.
    expect(graph.size).toBeGreaterThan(200);
    expect(graph).toContain(resolve(apiSrc, "access/index.ts"));
    expect(graph).toContain(resolve(apiSrc, "utils/object-room-floors.ts"));
    expect(staticImports(resolve(apiSrc, "access/index.ts"))).toContain(
      resolve(apiSrc, "utils/object-room-floors.ts")
    );
  });

  it("loading that module registers every floor the jobs ask", async () => {
    await import("@synap/api/document-access");
    const { hasObjectRoomFloor } =
      await import("@synap/database/channel-visibility");
    for (const type of ["entity", "focus_session", "track"] as const)
      expect(hasObjectRoomFloor(type), type).toBe(true);
  });
});
