/**
 * TRIPWIRE — no production code sets `allowDestructiveAutoApprove`.
 *
 * Rung 2.5 proposes every destructive action unless a caller passes
 * `allowDestructiveAutoApprove: true`. Two facts rest on nobody doing so:
 * the removal of the old rung 6 (agent-owned mode + destructive, unreachable
 * below 2.5) and `destructiveAlwaysPropose: true` in the effective view
 * (`getEffectiveGovernance`). A caller that sets the flag reopens both: make
 * that a decision (a first-class "Crazy" mode), not a quiet line.
 *
 * DERIVED: every non-test source file under `packages/<pkg>/src` and
 * `apps/<app>` (comments stripped). Each mention of the flag must be one of:
 * the engine's declaration (`allowDestructiveAutoApprove?: boolean`), a member
 * read (`.allowDestructiveAutoApprove`), or an explicit `: undefined` (the
 * anonymous path's exhaustive input).
 *
 * WHAT IT CANNOT SEE: a key built at runtime (`["allow" + …]`) or a value that
 * reaches the engine through an untyped payload. A bracket read
 * (`input["allowDestructiveAutoApprove"]`) is reported as a violation, a
 * false positive on purpose.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../scripts/strip-comments.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const TOKEN = "allowDestructiveAutoApprove";
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
]);
const SOURCE = /\.(ts|tsx|mts|mjs|js)$/;
const TEST = /\.(test|spec)\.[a-z]+$|\.d\.ts$/;

function walk(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, acc);
    else if (SOURCE.test(entry.name) && !TEST.test(entry.name)) acc.push(p);
  }
  return acc;
}

function sourceFiles(): string[] {
  const roots: string[] = [];
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    roots.push(join(ROOT, "packages", pkg, "src"));
  }
  for (const app of readdirSync(join(ROOT, "apps"))) {
    roots.push(join(ROOT, "apps", app));
  }
  return roots.flatMap((r) => walk(r));
}

/** Is this mention of the flag a read, the declaration or an explicit undefined? */
function allowedMention(text: string, at: number): boolean {
  const after = text.slice(at + TOKEN.length, at + TOKEN.length + 40);
  return (
    text[at - 1] === "." ||
    /^\s*\?\s*:\s*boolean\b/.test(after) ||
    /^\s*:\s*undefined\b/.test(after)
  );
}

function mentions(): Array<{ file: string; line: string; allowed: boolean }> {
  const out: Array<{ file: string; line: string; allowed: boolean }> = [];
  for (const file of sourceFiles()) {
    const raw = readFileSync(file, "utf8");
    if (!raw.includes(TOKEN)) continue;
    const text = stripComments(raw, "ts") as string;
    for (
      let at = text.indexOf(TOKEN);
      at !== -1;
      at = text.indexOf(TOKEN, at + 1)
    ) {
      const lineStart = text.lastIndexOf("\n", at) + 1;
      const lineEnd = text.indexOf("\n", at);
      out.push({
        file: relative(ROOT, file),
        line: text
          .slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
          .trim(),
        allowed: allowedMention(text, at),
      });
    }
  }
  return out;
}

describe("tripwire: no production code sets allowDestructiveAutoApprove", () => {
  it("self-check: the classifier tells a setter from a read", () => {
    const sample = (s: string) => allowedMention(s, s.indexOf(TOKEN));
    expect(sample("{ allowDestructiveAutoApprove: true }")).toBe(false);
    expect(sample("{ allowDestructiveAutoApprove }")).toBe(false);
    expect(sample('{ "allowDestructiveAutoApprove": true }')).toBe(false);
    expect(sample("input.allowDestructiveAutoApprove !== true")).toBe(true);
    expect(sample("allowDestructiveAutoApprove?: boolean;")).toBe(true);
    expect(sample("allowDestructiveAutoApprove: undefined,")).toBe(true);
  });

  it("non-vacuity: the scan sees the engine and the anonymous path", () => {
    const found = mentions();
    const files = new Set(found.map((m) => m.file));
    expect(sourceFiles().length).toBeGreaterThan(500);
    expect(files).toContain("packages/governance-policy/src/index.ts");
    expect(files).toContain("packages/api/src/utils/permission-check.ts");
  });

  it("every mention is a read, the declaration or an explicit undefined", () => {
    const setters = mentions()
      .filter((m) => !m.allowed)
      .map((m) => `${m.file}: ${m.line}`);
    expect(setters).toEqual([]);
  });
});
