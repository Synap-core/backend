import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * TRIPWIRE: how a kind matters to a space (own, used, other) is decided by ONE
 * function, `kindRelevanceIn` (`@synap-core/types/profiles/space-relevance`),
 * over facts read in ONE place (`services/profiles/space-relevance.ts`). The
 * twin of `space-relevance-one-function` (automations). Before it, the space
 * brief had its own rule (homed, overlaid or holding records) and the list
 * doors another (homed).
 *
 * Four signatures of a second implementation, each an exact set of files:
 *   the rule is called    by the server half and the space brief;
 *   an overlay-ids read   "which kinds does this space add fields to";
 *   a playbook-output fold "which kinds do this space's playbooks make";
 *   a written verdict     `relevance: "own"` typed by hand.
 *
 * Cannot see: a rule built from other parts (a raw SQL overlay read, a bare
 * `profile.workspaceId === workspaceId`), or a second rule inside a listed
 * file. Comment lines are skipped.
 */

const PACKAGES = join(__dirname, "../../..");
const SCANNED = ["api/src", "database/src", "jobs/src"];
const THE_READ = "api/src/services/profiles/space-relevance.ts";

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

const codeOf = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line))
    .join("\n");

const callsTheRule = (code: string) => /\bkindRelevanceIn\s*\(/.test(code);
const readsOverlayIds = (code: string) =>
  /isNotNull\(\s*propertyDefs\.profileId\s*\)/.test(code) &&
  /eq\(\s*propertyDefs\.workspaceId\b/.test(code);
const foldsPlaybookOutputs = (code: string) =>
  /\bplaybookOutputKinds\s*\(/.test(code);
const writesAVerdict = (code: string) =>
  /\brelevance\s*[:=]\s*["'`](own|used|other)["'`]/.test(code);

describe("tripwire: a kind's relevance to a space has ONE rule and ONE read", () => {
  const files = SCANNED.flatMap((d) => walk(join(PACKAGES, d))).map((f) => ({
    file: relative(PACKAGES, f),
    code: codeOf(readFileSync(f, "utf8")),
  }));
  const where = (is: (code: string) => boolean) =>
    files
      .filter((f) => is(f.code))
      .map((f) => f.file)
      .sort();

  it("scans the source it claims to, and sees each signature (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.file === THE_READ)).toBe(true);
    expect(writesAVerdict(`return { ...p, relevance: "own" };`)).toBe(true);
    expect(writesAVerdict(codeOf(` * relevance: "own" in prose`))).toBe(false);
  });

  it("only the server half and the space brief apply the rule", () => {
    expect(where(callsTheRule)).toEqual([
      "api/src/services/discover/space-brief.ts",
      THE_READ,
    ]);
  });

  it("only the server half reads which kinds a space overlays", () => {
    expect(where(readsOverlayIds)).toEqual([THE_READ]);
  });

  it("no new fold of the kinds a space's playbooks make", () => {
    expect(where(foldsPlaybookOutputs)).toEqual([
      // Home's "made" lines and the health check on declared outputs: what
      // the space MAKES, not how a kind matters to it.
      "api/src/services/lifecycle/homes.ts",
      // Which processes make a kind, for the kind's own page: no space in it.
      "api/src/services/profiles/admin-kinds-overview.ts",
      THE_READ,
      "api/src/services/space-contract/space-health-sources.ts",
    ]);
  });

  it("no verdict is written by hand", () => {
    expect(where(writesAVerdict)).toEqual([]);
  });
});
