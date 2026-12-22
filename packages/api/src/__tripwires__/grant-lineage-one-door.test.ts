/**
 * Tripwire — a grant row rewritten with its lineage keeps ALL of it
 * (`grantLineage`, `@synap/database`).
 *
 * A grant has two lineage columns: `role_id` (a stored role) and, since 0560,
 * `preset_id` (a built-in role, founder decision D1 of 22 Dec 2026). Five
 * places copy a live grant row into a new one (the hosted-agent clip, an
 * approved access ask, a narrowed connect, the AI preset upgrade, a key
 * rotation). Each spelled `roleId: row.roleId,`, so a sixth column would have
 * been dropped at each of them: an agent given "Normal" and then clipped
 * under its computer would read as hand-made. They now spread
 * `...grantLineage(row)`; this refuses the old spelling coming back.
 *
 * Scanned set: DERIVED, every non-test source under api/src, database/src and
 * jobs/src. Refused: a property `roleId: <x>.roleId,` where `<x>` is not the
 * `grants` table (`roleId: grants.roleId,` is a SELECT column, not a copy).
 *
 * DOES NOT SEE (stated, not measured beyond the samples below): a copy
 * spelled another way (`roleId: r.roleId ?? null`, a destructured
 * `{ roleId }`), or a copy that drops both columns. The behavioural half is
 * `routers/access.pglite.test.ts` ("lineage survives…"), which drives the
 * clip and an area change through the real writers.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "../../..");
const ROOTS = ["api/src", "database/src", "jobs/src"].map((r) =>
  join(PACKAGES, r)
);

/** `roleId: row.roleId,` (a row copy), never `roleId: grants.roleId,`. */
const BARE_ROLE_COPY = /\broleId:\s*(?!grants\.)\w+\.roleId\s*,/g;
const HELPER = /\.\.\.grantLineage\(/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      p.endsWith(".ts") &&
      !p.endsWith(".test.ts") &&
      !p.includes("__tests__") &&
      !p.includes("__tripwires__")
    )
      out.push(p);
  }
  return out;
}

const files = ROOTS.flatMap((r) => walk(r));

describe("grant lineage: one door for a row copy", () => {
  it("the pattern sees a bare copy and ignores a select column", () => {
    expect("        roleId: row.roleId,\n".match(BARE_ROLE_COPY)).toHaveLength(
      1
    );
    expect("            roleId: r.roleId,".match(BARE_ROLE_COPY)).toHaveLength(
      1
    );
    expect("        roleId: grants.roleId,".match(BARE_ROLE_COPY)).toBeNull();
    expect("      ...grantLineage(row),".match(HELPER)).toHaveLength(1);
  });

  it("scans a plausible tree and finds every known copy through the helper", () => {
    expect(files.length).toBeGreaterThan(500);
    const helperSites = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(HELPER)].map(() =>
        relative(PACKAGES, f)
      )
    );
    // clip, approved ask, narrowed connect, preset upgrade, rotation.
    expect(helperSites.length).toBeGreaterThanOrEqual(5);
    // A new copy through the helper joins freely; these must not leave it.
    expect([...new Set(helperSites)]).toEqual(
      expect.arrayContaining([
        "api/src/services/key-grant.ts",
        "api/src/services/agent-access-ask.ts",
        "api/src/services/agent-connect.ts",
        "api/src/services/ai-preset-upgrade.ts",
        "database/src/repositories/grant-repository.ts",
      ])
    );
  });

  it("no grant row is copied with its stored-role lineage alone", () => {
    const offenders = files.flatMap((f) => {
      const src = readFileSync(f, "utf8");
      return [...src.matchAll(BARE_ROLE_COPY)].map(
        (m) =>
          `${relative(PACKAGES, f)}:${src.slice(0, m.index).split("\n").length}: ${m[0]}`
      );
    });
    expect(
      offenders,
      "Copy a grant row's lineage with `...grantLineage(row)` (@synap/database): it carries role_id AND preset_id."
    ).toEqual([]);
  });
});
