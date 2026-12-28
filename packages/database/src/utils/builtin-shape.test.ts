/**
 * GUARD: a built-in field newer than v1.2.13 carries `since`.
 *
 * `builtin-fields-v1.2.13.json` lists every `kind.field` link the seed declared
 * at that release (read from the tag, frozen). A declared link that is not on
 * it is NEW and must say which shape shipped it (`since`), so a start can tell
 * it from one a person took off. The scanned set is the seed's own exported
 * list, not a hand copy.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SYSTEM_PROFILE_PROPERTY_LINKS } from "./ensure-system-profiles.js";
import {
  BUILTIN_SHAPE,
  BUILTIN_SHAPE_SETTINGS_KEY,
  SHAPE_PROOF_MIGRATIONS,
} from "./builtin-shape.js";

const here = dirname(fileURLToPath(import.meta.url));
const baseline = new Set<string>(
  JSON.parse(readFileSync(join(here, "builtin-fields-v1.2.13.json"), "utf8"))
);
const declared = SYSTEM_PROFILE_PROPERTY_LINKS.flatMap((l) =>
  l.propertySlugs.map((p) => ({ key: `${l.profileSlug}.${p.slug}`, ...p }))
);

describe("built-in fields newer than v1.2.13 say when they shipped", () => {
  it("reads real declarations (non-vacuity)", () => {
    expect(declared.length).toBeGreaterThan(200);
    expect(baseline.size).toBeGreaterThan(200);
    // Every baseline field is still declared, so the file cannot rot unseen.
    const keys = new Set(declared.map((d) => d.key));
    expect([...baseline].filter((k) => !keys.has(k))).toEqual([]);
  });

  it("a field not in the v1.2.13 baseline has a `since`", () => {
    const missing = declared
      .filter((d) => !baseline.has(d.key) && d.since === undefined)
      .map((d) => d.key);
    // The guard cannot tell that a release has shipped since the last `since`.
    // If one has, raise BUILTIN_SHAPE (builtin-shape.ts) first and give these
    // the new number; otherwise give them the current one.
    expect(
      missing,
      `add \`since\` (now ${BUILTIN_SHAPE}; raise BUILTIN_SHAPE first if a release shipped since the last one) to: ${missing}`
    ).toEqual([]);
  });

  it("a `since` is only on a new field, and never above the shape", () => {
    const wrong = declared
      .filter(
        (d) =>
          d.since !== undefined &&
          (baseline.has(d.key) || d.since < 1 || d.since > BUILTIN_SHAPE)
      )
      .map((d) => d.key);
    expect(wrong).toEqual([]);
    expect(Math.max(...declared.map((d) => d.since ?? 0))).toBe(BUILTIN_SHAPE);
  });

  it("a `provedBy` names a migration the runner records, and that file exists", () => {
    const named = declared.filter((d) => d.provedBy !== undefined);
    expect(named.length).toBeGreaterThan(0);
    for (const d of named) {
      expect(SHAPE_PROOF_MIGRATIONS, d.key).toContain(d.provedBy);
      expect(
        existsSync(join(here, "../../migrations", d.provedBy!)),
        d.provedBy
      ).toBe(true);
    }
  });

  it("the migration runner ships alone: its built file imports nothing local, and holds the same constants", () => {
    // `migrate.js` is packaged as ONE file (the desktop app), so a sibling
    // import stops every desktop pod from starting. Read the file as it is
    // built, not a list of names.
    const source = readFileSync(join(here, "../scripts/migrate.ts"), "utf8");
    const built = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        // Keep an import that nothing uses: a plain transpile drops it, and
        // the guard would not see a local import added ahead of its use.
        verbatimModuleSyntax: true,
      },
    }).outputText;
    const specifiers = [
      ...built.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
    ].map((m) => m[1]!);
    expect(specifiers.length).toBeGreaterThan(2);
    expect(specifiers.filter((x) => x.startsWith("."))).toEqual([]);

    expect(built).toContain(
      `const BUILTIN_SHAPE_SETTINGS_KEY = "${BUILTIN_SHAPE_SETTINGS_KEY}"`
    );
    const listed = [
      ...(
        /const SHAPE_PROOF_MIGRATIONS[^=]*=\s*\[([^\]]*)\]/.exec(built)?.[1] ??
        ""
      ).matchAll(/"([^"]+)"/g),
    ].map((m) => m[1]);
    expect(listed).toEqual([...SHAPE_PROOF_MIGRATIONS]);
  });
});
