import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * TRIPWIRE: no sub-router of the hub router reaches the hub router through
 * imports that run at start-up.
 *
 * `routers/hub-protocol/skills.ts` reached `routers/hub-protocol/index.ts`
 * through a service that borrowed a helper from `rest/_shared.ts`. Whichever
 * the bundle evaluated first won: from 26 Dec 2026 the hub router was built
 * before `skills` existed, so `GET /agent-skills/executable` answered 404 and
 * every AI turn ran without the person's rules.
 *
 * If this fails: load the hub router with `await import()` where it is used
 * (type-only import at the top), as `rest/_shared.ts` does.
 */
const SRC = resolve(__dirname, "..");
const HUB = join(SRC, "routers/hub-protocol/index.ts");

/** The relative modules a file loads at start-up (`import type` is erased). */
function startupImports(file: string, source: string): string[] {
  const found: string[] = [];
  const re =
    /^(?:import|export)\s+(?!type\b)(?:([^;"']*?)\s+from\s+)?["'](\.[^"']+)["']/gm;
  for (const [, clause, path] of source.matchAll(re)) {
    const named = /^\{([\s\S]*)\}$/.exec((clause ?? "").trim());
    const names = named?.[1]
      .replace(/\/\/.*$/gm, "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    if (names?.length && names.every((n) => n.startsWith("type "))) continue;
    found.push(resolve(dirname(file), path!.replace(/\.js$/, ".ts")));
  }
  return found;
}

function pathToHub(start: string): string[] | null {
  const from = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (!existsSync(file)) continue;
    for (const next of startupImports(file, readFileSync(file, "utf8"))) {
      if (from.has(next)) continue;
      from.set(next, file);
      if (next === HUB) {
        const path: string[] = [];
        for (let at: string | null = next; at; at = from.get(at) ?? null)
          path.unshift(relative(SRC, at));
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}

describe("tripwire: the hub router has no import circle", () => {
  const subRouters = startupImports(HUB, readFileSync(HUB, "utf8")).filter(
    (f) => dirname(f) === dirname(HUB)
  );

  it("sees the sub-routers (guards against a broken reader)", () => {
    expect(subRouters.length).toBeGreaterThan(15);
    expect(subRouters.map((f) => relative(SRC, f))).toContain(
      "routers/hub-protocol/skills.ts"
    );
  });

  it("no sub-router reaches the hub router at start-up", () => {
    expect(subRouters.map(pathToHub).filter(Boolean)).toEqual([]);
  });
});
