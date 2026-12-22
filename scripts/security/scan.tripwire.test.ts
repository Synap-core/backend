/**
 * scan.mjs: a scanner that did not run, or whose report changed shape, must
 * never read as "nothing found", a pinned binary must be the pinned bytes, and
 * `--base` must drop only what was there before. NOT COVERED: the scanners
 * themselves (no network in this test); before each scan, scan.mjs runs our
 * rules on their fixture (rules/synap.tsx).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RULES,
  TOOLS,
  added,
  fingerprint,
  readBetterleaks,
  readOpengrep,
  readZizmor,
  scan,
  tool,
  verifyPinned,
  // @ts-expect-error — plain ESM script, no declarations
} from "./scan.mjs";

const result = (over = {}) => ({
  scanner: "code",
  rule: "r",
  severity: "high",
  file: "a.ts",
  line: 1,
  match: "sql.raw(x)",
  message: "m",
  ...over,
});

describe("pinned tools", () => {
  it("every tool has a sha256 for the Mac, the devbox and CI", () => {
    for (const [name, t] of Object.entries(TOOLS) as [
      string,
      { assets: Record<string, string[]> },
    ][])
      for (const p of ["linux-x64", "linux-arm64", "darwin-arm64"])
        expect(t.assets[p]?.[1], `${name} ${p}`).toMatch(/^[0-9a-f]{64}$/);
  });
  it("other bytes are refused", () => {
    expect(() => verifyPinned("t", Buffer.from("x"), "0".repeat(64))).toThrow(
      "not the pinned"
    );
  });
  it("a platform with no pin is refused, not guessed", async () => {
    await expect(tool("zizmor", "win32-x64")).rejects.toThrow(
      "no pinned build"
    );
  });
});

describe("added: only what the ref adds", () => {
  it("a moved line is the same result", () => {
    expect(added([result({ line: 90 })], [result()])).toEqual([]);
  });
  it("a second copy of a known result is new", () => {
    expect(added([result(), result({ line: 5 })], [result()])).toHaveLength(1);
  });
  it("the same code in another file is new", () => {
    expect(fingerprint(result({ file: "b.ts" }))).not.toBe(
      fingerprint(result())
    );
  });
});

describe("a report we cannot read is an error, never an empty one", () => {
  it.each([
    ["zizmor", readZizmor],
    ["opengrep", readOpengrep],
    ["betterleaks", readBetterleaks],
  ])("%s", (_name, read) => {
    expect(() => read("")).toThrow();
    expect(() => read("{}")).toThrow();
  });
  it("a rule that does not parse fails the scan", () => {
    expect(() =>
      readOpengrep(
        JSON.stringify({
          results: [],
          errors: [{ level: "error", message: "bad rule" }],
        })
      )
    ).toThrow("bad rule");
  });
  it("an unknown scanner name is refused", async () => {
    await expect(scan({ dir: ".", only: ["nope"] })).rejects.toThrow(
      "no such scanner"
    );
  });
});

it("every rule has a line it must find and one it must leave", () => {
  const ids = [
    ...readFileSync(RULES, "utf8").matchAll(/^ {2}- id: (\S+)/gm),
  ].map((m) => m[1]);
  const fixture = readFileSync(RULES.replace(/\.yml$/, ".tsx"), "utf8");
  expect(ids.length).toBeGreaterThan(0);
  for (const id of ids) {
    expect(fixture, id).toContain(`// ruleid: ${id}\n`);
    expect(fixture, id).toContain(`// ok: ${id}\n`);
  }
});
