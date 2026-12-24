import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "fs";
import { join, relative } from "path";

/**
 * TRIPWIRE: what a playbook needs is derived in ONE place (plan D "approval
 * rights", PR1; pod document 7684aee5 section D).
 *
 * `needsOf` / `diffNeeds` (`services/playbooks/needs-manifest.ts`) are the
 * only derivation of a playbook's needs. Approval (PR2) and the checks (PR3)
 * read them; a second derivation would let an approval grant one set while
 * the run is offered another. Three facts hold that:
 *  1. no source file but the home DEFINES `needsOf` or `diffNeeds`;
 *  2. the home classifies and resolves the declared list only through the
 *     run's own resolver (`splitDeclaredTools`, `resolveDeclaredVerbs` of
 *     `run-tool-profile.ts`), never with its own classifier;
 *  3. the classifier and verb resolver have exactly two callers: the run's
 *     offer (`resolveRunToolProfile`) and the home. A third caller is a
 *     second derivation: call `needsOf` instead.
 * The behavioural half (the manifest equals the union of every stage's offer)
 * is `needs-manifest.test.ts`.
 *
 * WHAT IT DOES NOT SEE: a second derivation written from scratch under
 * another name that uses neither the classifier nor the resolver (e.g. a
 * hand loop over `tools` with `isKnownIntent`). Several older read-only
 * displays classify entries that way (`process-read.ts`,
 * `run-tools-missing.ts`); they say what a run is MISSING, never what it may
 * do. Granularity is the file, not the call site.
 */

const REPO_ROOT = join(process.cwd(), "..", "..");
const HOME = "packages/api/src/services/playbooks/needs-manifest.ts";
const RESOLVER = "packages/api/src/services/playbooks/run-tool-profile.ts";

function tsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".next"
    )
      continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) tsFiles(p, acc);
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    )
      acc.push(p);
  }
  return acc;
}

/** Every non-test source file of every package and app, by existing. */
function sourceFiles(): Map<string, string> {
  const out = new Map<string, string>();
  for (const group of ["packages", "apps"]) {
    const root = join(REPO_ROOT, group);
    if (!existsSync(root)) continue;
    for (const pkg of readdirSync(root, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      for (const f of tsFiles(join(root, pkg.name, "src"))) {
        out.set(relative(REPO_ROOT, f), readFileSync(f, "utf8"));
      }
    }
  }
  return out;
}

const DEFINES = /\b(?:function|const|let|var)\s+(?:needsOf|diffNeeds)\b/;
const CALLS_RESOLVER = /\b(?:splitDeclaredTools|resolveDeclaredVerbs)\s*\(/;
/** A classifier or resolver of its own inside the home. */
const OWN_CLASSIFIER =
  /\b(?:isKnownIntent|isNeedToolEntry|isRunToolName|resolveNeedRefVerbs|foldNeedVerbs|foldRunVerbs)\s*\(/;

describe("tripwire: a playbook's needs have one home (needsOf, diffNeeds)", () => {
  const files = sourceFiles();

  it("scans the whole repo, and can still see what it hunts", () => {
    expect(files.size).toBeGreaterThan(1000);
    expect(files.has(HOME)).toBe(true);
    expect(files.has(RESOLVER)).toBe(true);
    expect(DEFINES.test("export function needsOf(")).toBe(true);
    expect(DEFINES.test("const diffNeeds = (")).toBe(true);
    expect(CALLS_RESOLVER.test("resolveDeclaredVerbs(split, r, b)")).toBe(true);
    expect(OWN_CLASSIFIER.test("rest.filter((t) => isKnownIntent(t))")).toBe(
      true
    );
  });

  it("only the home defines needsOf or diffNeeds", () => {
    const definers = [...files]
      .filter(([, src]) => DEFINES.test(src))
      .map(([f]) => f);
    expect(definers).toEqual([HOME]);
  });

  it("the home resolves through the run's own classifier and resolver, never its own", () => {
    const src = files.get(HOME)!;
    expect(src).toMatch(
      /import\s*\{[^}]*\bsplitDeclaredTools\b[^}]*\}\s*from\s*"\.\/run-tool-profile\.js"/
    );
    expect(src).toMatch(
      /import\s*\{[^}]*\bresolveDeclaredVerbs\b[^}]*\}\s*from\s*"\.\/run-tool-profile\.js"/
    );
    expect(src).toMatch(/\bsplitDeclaredTools\s*\(/);
    expect(src).toMatch(/\bresolveDeclaredVerbs\s*\(/);
    expect(src.match(OWN_CLASSIFIER)?.[0] ?? null).toBeNull();
  });

  it("the classifier and resolver have two callers: the run's offer and the home", () => {
    const callers = [...files]
      .filter(([, src]) => CALLS_RESOLVER.test(src))
      .map(([f]) => f)
      .sort();
    expect(callers).toEqual([HOME, RESOLVER].sort());
    // The run's offer itself goes through them (not only defines them).
    const resolver = files.get(RESOLVER)!;
    const start = resolver.indexOf(
      "export async function resolveRunToolProfile("
    );
    expect(start).toBeGreaterThan(-1);
    const body = resolver.slice(start);
    expect(body).toMatch(/\bsplitDeclaredTools\s*\(/);
    expect(body).toMatch(/\bresolveDeclaredVerbs\s*\(/);
  });
});
