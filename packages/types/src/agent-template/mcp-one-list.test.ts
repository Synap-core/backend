/**
 * ONE list of MCP entry shapes and config formats (finding 6051affe, plan
 * d8d386c6 item 4): `MCP_ENTRY_SHAPES` and `MCP_CONFIG_FORMATS` are declared
 * in this leaf only. Before, the list lived three times (this leaf, the
 * catalog's `schema/agent.ts`, synap-cli's `template-mcp.ts`) with nothing
 * holding them together. A reader in this repo imports the leaf; it never
 * declares its own copy.
 *
 * The scan reads every source file of this repo (`packages/`, `apps/`,
 * `scripts/`; tests, `.d.ts`, `dist` and `node_modules` left out) and fails on
 *  - a declaration named `MCP_ENTRY_SHAPES` or `MCP_CONFIG_FORMATS`, or
 *  - an array literal made only of two or more entry words, or of two or
 *    more format words (the words come from the lists themselves, so a new
 *    word joins the scan by existing).
 * It checks itself on the leaf, which must match both.
 *
 * Cannot see: a twin built another way (a `Set`, object keys, a union of
 * single literals, one word per line of a `switch`), and the other repos:
 * the catalog and synap-cli carry their own one-list test.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MCP_CONFIG_FORMATS, MCP_ENTRY_SHAPES } from "./index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const LEAF = relative(REPO, join(HERE, "index.ts")).split(sep).join("/");
const ROOTS = ["packages", "apps", "scripts"];
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "coverage",
]);
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const NOT_SOURCE = /(\.test\.|\.spec\.|\.d\.ts$|\.generated\.)/;

function sourceFiles(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith("."))
        sourceFiles(join(dir, e.name), acc);
    } else if (SOURCE.test(e.name) && !NOT_SOURCE.test(e.name)) {
      acc.push(join(dir, e.name));
    }
  }
  return acc;
}

const quoted = (words: readonly string[]) => `["'](?:${words.join("|")})["']`;
/** An array literal of two or more of `words` and nothing else. */
const listOf = (words: readonly string[]) =>
  new RegExp(
    `\\[\\s*${quoted(words)}(?:\\s*,\\s*${quoted(words)})+\\s*,?\\s*\\]`
  );
const DETECTORS: Array<[string, RegExp]> = [
  [
    "declares MCP_ENTRY_SHAPES or MCP_CONFIG_FORMATS",
    /\b(?:MCP_ENTRY_SHAPES|MCP_CONFIG_FORMATS)\s*(?::[^=;]*)?=(?![=>])/,
  ],
  ["lists the entry words", listOf(MCP_ENTRY_SHAPES)],
  ["lists the config formats", listOf(MCP_CONFIG_FORMATS)],
];

function offences(src: string): string[] {
  return DETECTORS.filter(([, re]) => re.test(src)).map(([what]) => what);
}

describe("MCP entry shapes and config formats: one list, in the leaf", () => {
  const files = ROOTS.flatMap((r) => sourceFiles(join(REPO, r)));

  it("the scan reads the repo (non-vacuous) and sees the leaf's own lists", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files.map((f) => relative(REPO, f).split(sep).join("/"))).toContain(
      LEAF
    );
    expect(offences(readFileSync(join(HERE, "index.ts"), "utf8"))).toEqual(
      DETECTORS.map(([what]) => what)
    );
  });

  it("the detectors catch a copy written the usual ways", () => {
    expect(
      offences('export const MCP_ENTRY_SHAPES = ["url-headers"] as const;')
    ).toContain("declares MCP_ENTRY_SHAPES or MCP_CONFIG_FORMATS");
    expect(
      offences('entry: z.enum(["url-headers", "url-env-headers"])')
    ).toEqual(["lists the entry words"]);
    expect(offences("const formats = ['yaml', 'json', 'toml'];")).toEqual([
      "lists the config formats",
    ]);
    expect(
      offences('if (MCP_ENTRY_SHAPES === x || ["json"].includes(f)) {}')
    ).toEqual([]);
  });

  it("no other source file redeclares them", () => {
    const found = files
      .map((f) => ({
        file: relative(REPO, f).split(sep).join("/"),
        what: offences(readFileSync(f, "utf8")),
      }))
      .filter((o) => o.file !== LEAF && o.what.length > 0);
    expect(found).toEqual([]);
  });
});
