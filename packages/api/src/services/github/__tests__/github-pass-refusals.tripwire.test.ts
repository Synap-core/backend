import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CANNOT_RUN_REASONS,
  isCannotRunCode,
} from "@synap-core/types/vocabulary";
import { describe, expect, it } from "vitest";

// Rules out: a new refusal added to github-pass.ts with no entry in the ONE
// cannot-run vocabulary (a second list, the drift this replaced). The scanned
// set is DERIVED from the source: every code given to `new GithubPassError(`.
const SOURCE = readFileSync(join(__dirname, "..", "github-pass.ts"), "utf8");

function thrownCodes(source: string): string[] {
  const codes = new Set<string>();
  for (const m of source.matchAll(
    /new GithubPassError\(\s*[0-9]+\s*,\s*"([A-Z][A-Z0-9_]+)"/g
  )) {
    codes.add(m[1]!);
  }
  return [...codes];
}

describe("github-pass refusals are in the cannot-run vocabulary", () => {
  const thrown = thrownCodes(SOURCE);

  it("the scan finds the throws (reachability, not shape)", () => {
    expect(thrown.length).toBeGreaterThanOrEqual(10);
  });

  it("every code github-pass.ts can throw has a vocabulary entry owned by the pod", () => {
    for (const code of thrown) {
      expect(isCannotRunCode(code), `${code} missing from the vocabulary`).toBe(
        true
      );
      if (isCannotRunCode(code)) {
        expect(CANNOT_RUN_REASONS[code].source, code).toBe("pod");
      }
    }
  });

  it("every pod-owned vocabulary code is thrown by github-pass.ts (no dead entry)", () => {
    const owned = Object.entries(CANNOT_RUN_REASONS)
      .filter(([, e]) => e.source === "pod")
      .map(([code]) => code);
    expect(owned.sort()).toEqual([...thrown].sort());
  });
});
