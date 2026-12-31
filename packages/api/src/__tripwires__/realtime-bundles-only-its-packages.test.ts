import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import { builtinModules } from "module";
import { dirname, join, normalize } from "path";

/**
 * TRIPWIRE — what realtime bundles from the api imports only packages
 * realtime ships.
 *
 * `@synap/realtime` bundles two api entries into its own build
 * (`packages/realtime/scripts/bundle-document-access.mjs`): every bare import
 * stays external and must be one of realtime's dependencies, or the deployed
 * server crashes on its first room join. That script runs only in the image
 * build; this reads the same import chain in the suite. A file reached from
 * either entry that imports a package realtime does not ship (the core
 * package's logger, for one) fails here.
 *
 * The entries are read from the bundle script and their sources from the
 * api's tsup config, never listed here. The chain follows every relative
 * import that is not type-only, dynamic ones included, as esbuild does.
 *
 * It reads imports as text: an import written another way (a computed
 * `import()`, `require`) is not seen.
 *
 * If this fails: move what needs the package out of the chain (its own
 * module beside the rule), or pass it in; do not add the package to
 * realtime's dependencies unless realtime itself uses it.
 */

const API = join(__dirname, "..", "..");
const REALTIME = join(API, "..", "realtime");

/** The api entries realtime bundles, from its bundle script. */
function bundledEntries(): string[] {
  const script = readFileSync(
    join(REALTIME, "scripts", "bundle-document-access.mjs"),
    "utf8"
  );
  const list = script.match(/for \(const name of \[([^\]]+)\]\)/);
  if (!list) return [];
  return [...list[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

/** An entry's source file, from the api's tsup config. */
function sourceOf(entry: string): string | undefined {
  const tsup = readFileSync(join(API, "tsup.config.ts"), "utf8");
  const m = tsup.match(new RegExp(`"${entry}":\\s*"([^"]+)"`));
  return m ? join(API, m[1]!) : undefined;
}

const VALUE_IMPORT =
  /^(?!\s*(?:import|export)\s+type\b)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

/** Every bare package a source text imports as a value. */
function valueImports(text: string): string[] {
  return [...text.matchAll(VALUE_IMPORT)].map((m) => (m[1] ?? m[2])!);
}

const packageOf = (spec: string) =>
  spec.startsWith("@")
    ? spec.split("/").slice(0, 2).join("/")
    : spec.split("/")[0]!;

/** The files an entry reaches, and the bare packages each imports. */
function chain(start: string): { files: number; bare: Map<string, string> } {
  const seen = new Set<string>();
  const bare = new Map<string, string>();
  const stack = [start];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of valueImports(readFileSync(file, "utf8"))) {
      if (spec.startsWith(".")) {
        const base = normalize(join(dirname(file), spec)).replace(/\.js$/, "");
        const next = [`${base}.ts`, join(base, "index.ts")].find(existsSync);
        if (next) stack.push(next);
      } else if (!bare.has(packageOf(spec))) {
        bare.set(packageOf(spec), file.slice(API.length + 1));
      }
    }
  }
  return { files: seen.size, bare };
}

const NODE = new Set(builtinModules);
const shipped = new Set(
  Object.keys(
    (
      JSON.parse(readFileSync(join(REALTIME, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      }
    ).dependencies ?? {}
  )
);

describe("TRIPWIRE: realtime bundles only packages it ships", () => {
  const entries = bundledEntries();

  it("finds both entries and their sources (non-vacuity)", () => {
    expect(entries).toEqual(
      expect.arrayContaining(["document-access", "access-door"])
    );
    for (const entry of entries) expect(sourceOf(entry), entry).toBeDefined();
  });

  it("sees a value import and skips a type-only one", () => {
    expect(
      valueImports(
        'import { a } from "@x/core";\nimport type { T } from "@y/types";\nconst m = await import("./m.js");'
      )
    ).toEqual(["@x/core", "./m.js"]);
  });

  it.each(entries)("%s: every package it reaches is realtime's", (entry) => {
    const { files, bare } = chain(sourceOf(entry)!);
    // The chain is walked, not stopped at its first file.
    expect(files).toBeGreaterThan(5);
    const foreign = [...bare]
      .filter(
        ([name]) =>
          !name.startsWith("node:") && !NODE.has(name) && !shipped.has(name)
      )
      .map(([name, file]) => `${name} (first from ${file})`);
    expect(foreign).toEqual([]);
  });
});
