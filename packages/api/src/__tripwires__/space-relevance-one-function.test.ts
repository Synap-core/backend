import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * TRIPWIRE — which automations a SPACE shows is decided by ONE function,
 * `reactionUsedIn` (`@synap-core/types/automations`), read on the server
 * through `services/automations/space-relevance.ts`. A read that adds the
 * pod-level automations to a space by `isNull(automations.workspaceId)` is
 * how a space's map filled with unrelated pod-level rules (decision abed5847:
 * "used" = the kinds the space declares, not the kinds usable there).
 *
 * The filters that remain are the POD VIEW and the machinery that must see
 * every rule (the trigger matcher, routing, the owner floor, the insert door,
 * the catalog, the diagnosis) — and reads not yet moved onto the rule (the
 * `automations.*` procedures the pod admin page and the Hub doors share).
 * `engine.map` (`services/surfaces/frame-maps.ts`) is on the rule: its
 * ceiling is 0, so it is not listed. They are a ratchet
 * per file: a new filter, or one more in a listed file, fails here. A space
 * view goes through `filterUsedInSpace` / `listAutomationsUsedInSpace`.
 *
 * Granularity is the file (a filter moved inside a listed file under its
 * count is not seen), and the regex sees only the drizzle builder spelling
 * `isNull(automations.workspaceId)` in code (comment lines are skipped): a
 * raw SQL `automations.workspace_id IS NULL` is not scanned.
 */

const PACKAGES = join(__dirname, "../../..");
const SCANNED = ["api/src", "database/src", "jobs/src"];

/** The rule's own server half: where a space's candidates are read. */
const THE_RULE = "api/src/services/automations/space-relevance.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      walk(p, out);
      continue;
    }
    if (!p.endsWith(".ts") || p.endsWith(".test.ts") || p.endsWith(".d.ts"))
      continue;
    out.push(p);
  }
  return out;
}

const POD_LEVEL_FILTER = /isNull\(\s*automations\.workspaceId\s*\)/g;

/** Code occurrences in a file's text (comment lines skipped). */
function countFilters(text: string): number {
  let n = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("*") || t.startsWith("/*") || t.startsWith("//")) continue;
    n += line.match(POD_LEVEL_FILTER)?.length ?? 0;
  }
  return n;
}

/** Pod-level filters left outside the rule, per file. Ceilings only fall. */
const BASELINE: Record<string, number> = {
  "api/src/routers/automations.ts": 5,
  "api/src/routers/capabilities.ts": 1,
  "api/src/services/capabilities/automation-catalog.ts": 2,
  "api/src/services/diagnose/schema-hygiene.ts": 1,
  "api/src/services/playbooks/process-read.ts": 1,
  "api/src/services/routing/match-rules-for-entity.ts": 1,
  "database/src/utils/automation-owner-access.ts": 1,
  "database/src/utils/insert-automation.ts": 1,
};

describe("tripwire: a space's automations are chosen by ONE function", () => {
  const files = SCANNED.flatMap((d) => walk(join(PACKAGES, d)));
  const counts = new Map(
    files.map((f) => [
      relative(PACKAGES, f),
      countFilters(readFileSync(f, "utf8")),
    ])
  );

  it("scans the source it claims to (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(500);
    // The rule's own file holds the one candidate filter: the scan sees it.
    expect(counts.get(THE_RULE)).toBe(1);
    expect(countFilters("  or(isNull(automations.workspaceId), x)")).toBe(1);
    expect(countFilters(" * `isNull(automations.workspaceId)` prose")).toBe(0);
  });

  it("no new pod-level automation filter outside the rule (ratchet per file)", () => {
    const over: string[] = [];
    for (const [file, n] of counts) {
      if (file === THE_RULE || n === 0) continue;
      const ceiling = BASELINE[file] ?? 0;
      if (n > ceiling)
        over.push(
          `${file}: ${n} > ${ceiling} — a space view reads its automations through filterUsedInSpace (reactionUsedIn), not isNull(automations.workspaceId)`
        );
    }
    expect(over).toEqual([]);
  });

  it("the baseline holds no stale entry (lower it when a filter goes)", () => {
    const stale = Object.entries(BASELINE).filter(
      ([file, ceiling]) => (counts.get(file) ?? 0) < ceiling
    );
    expect(stale).toEqual([]);
  });
});
