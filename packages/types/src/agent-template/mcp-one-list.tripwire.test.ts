/**
 * ONE list of MCP entry shapes and config formats (finding 6051affe, plan
 * d8d386c6 item 4): `MCP_ENTRY_SHAPES` and `MCP_CONFIG_FORMATS`, with the
 * program-home variables (`AGENT_HOME_VARIABLES`) and the variable names a
 * `url-env-headers` entry carries (`MCP_ENV_VARIABLES`), are declared in this
 * leaf only. Before, the list lived three times (this leaf, the
 * catalog's `schema/agent.ts`, synap-cli's `template-mcp.ts`) with nothing
 * holding them together. A reader in this repo imports the leaf; it never
 * declares its own copy.
 *
 * The scan reads every source file of this repo (`packages/`, `apps/`,
 * `scripts/`; tests, `.d.ts`, `dist` and `node_modules` left out) and fails on
 *  - a declaration named after one of the four lists, or
 *  - an array literal made only of two or more words of one list (entry
 *    words, format words, home variables) where a list is declared: inside
 *    `z.enum(` or followed by `as const`. The words come from the lists
 *    themselves, so a new word joins the scan by existing; a plain array of
 *    common words (`["yaml", "json"]` in a file picker) is not a twin, or
 *  - a quoted `url-env-headers` variable name: they are unique strings, so
 *    any copy is a second source.
 * It checks itself on the leaf, which must match every detector.
 *
 * Cannot see: a twin built another way (a `Set`, object keys, a union of
 * single literals, one word per line of a `switch`, a plain array used as a
 * list), and the other repos: the catalog and synap-cli carry their own
 * one-list test.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AGENT_HOME_VARIABLES,
  MCP_CONFIG_FORMATS,
  MCP_ENTRY_SHAPES,
  MCP_ENV_VARIABLES,
} from "./index.js";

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
/**
 * An array literal of two or more of `words` and nothing else, where a list
 * is declared: the argument of `z.enum(`, or followed by `as const`.
 */
const listOf = (words: readonly string[]) => {
  const array = `\\[\\s*${quoted(words)}(?:\\s*,\\s*${quoted(words)})+\\s*,?\\s*\\]`;
  return new RegExp(`z\\.enum\\(\\s*${array}|${array}\\s*as\\s+const\\b`);
};
const ENV_NAMES = [
  MCP_ENV_VARIABLES.key,
  ...Object.values(MCP_ENV_VARIABLES.headers),
];
const DETECTORS: Array<[string, RegExp]> = [
  [
    "declares one of the lists",
    /\b(?:MCP_ENTRY_SHAPES|MCP_CONFIG_FORMATS|AGENT_HOME_VARIABLES|MCP_ENV_VARIABLES)\s*(?::[^=;]*)?=(?![=>])/,
  ],
  ["lists the entry words", listOf(MCP_ENTRY_SHAPES)],
  ["lists the config formats", listOf(MCP_CONFIG_FORMATS)],
  ["lists the home variables", listOf(AGENT_HOME_VARIABLES)],
  [
    "names a url-env-headers variable",
    new RegExp(`["'\`](?:${ENV_NAMES.join("|")})["'\`]`),
  ],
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
    ).toContain("declares one of the lists");
    expect(
      offences("const AGENT_HOME_VARIABLES: readonly string[] = [];")
    ).toEqual(["declares one of the lists"]);
    expect(
      offences('entry: z.enum(["url-headers", "url-env-headers"])')
    ).toEqual(["lists the entry words"]);
    expect(
      offences("const formats = ['yaml', 'json', 'toml'] as const;")
    ).toEqual(["lists the config formats"]);
    expect(
      offences('env: z.enum([\n  "CLAUDE_CONFIG_DIR",\n  "CODEX_HOME",\n])')
    ).toEqual(["lists the home variables"]);
    expect(offences('bearer_token_env_var: "SYNAP_MCP_KEY",')).toEqual([
      "names a url-env-headers variable",
    ]);
    expect(offences("env[`SYNAP_MCP_SESSION`] = id;")).toEqual([
      "names a url-env-headers variable",
    ]);
  });

  it("a plain array of common words, or a use of a list, is not a copy", () => {
    expect(offences("const accept = ['yaml', 'json', 'toml'];")).toEqual([]);
    expect(offences('pick(["json", "yaml"]);')).toEqual([]);
    expect(
      offences('if (MCP_ENTRY_SHAPES === x || ["json"].includes(f)) {}')
    ).toEqual([]);
    expect(offences("const SYNAP_MCP_KEYS = 1;")).toEqual([]);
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
