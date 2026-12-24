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
import { describe, expect, it } from "vitest";
import { SYSTEM_PROFILE_PROPERTY_LINKS } from "./ensure-system-profiles.js";
import { BUILTIN_SHAPE, SHAPE_PROOF_MIGRATIONS } from "./builtin-shape.js";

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
    expect(missing, `add \`since: ${BUILTIN_SHAPE}\` to: ${missing}`).toEqual(
      []
    );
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
});
