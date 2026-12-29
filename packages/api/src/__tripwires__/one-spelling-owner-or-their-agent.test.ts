/**
 * TRIPWIRE: ONE SPELLING OF "THE OWNER, OR AN AGENT WORKING FOR THEM".
 *
 * One week (late December 2026) spelled it three times: `ownedBySql` and
 * `isAutomationOwner` (`services/automations/owner-rule.ts`) and `byOwner`
 * (`automation-playbook-pin.ts`), the SQL text character for character. They
 * now ask `ownedByPerson` / `ownedByPersonSql` in
 * `packages/database/src/utils/owner-person.ts`, the file that turns a row's
 * owner into the person it stands for. This test keeps a fourth out:
 *
 *  (1) the SQL reading ("a `users` row of type agent whose creator is the
 *      person") is written only in `owner-person.ts`;
 *  (2) the retired helpers do not come back under their old names.
 *
 * The scanned set is derived: every non-test `.ts` file under
 * `packages/api/src`, `packages/jobs/src` and `packages/database/src`,
 * comments stripped.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = resolve(HERE, "../../..");
const HOME = "database/src/utils/owner-person.ts";

function tsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "__tests__" ||
      entry.name === "__tripwires__"
    ) {
      continue;
    }
    const p = join(dir, entry.name);
    if (entry.isDirectory()) tsFiles(p, acc);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

const SOURCES = ["api/src", "jobs/src", "database/src"]
  .flatMap((dir) => tsFiles(join(PACKAGES, dir)))
  .map((file) => ({
    rel: relative(PACKAGES, file),
    src: stripComments(readFileSync(file, "utf8"), "ts"),
  }));

/** The agents a person created, read in SQL (drizzle columns or raw names). */
const AGENTS_OF_PERSON_SQL =
  /(userType\}|user_type)\s*=\s*'agent'\s+and\s+\$\{users\.createdByUserId\}|user_type\s*=\s*'agent'\s+and\s+(\w+\.)?created_by_user_id\s*=\s*\$\{/i;

describe("one spelling of the owner, or an agent working for them", () => {
  it("scans a real tree (non-vacuity)", () => {
    expect(SOURCES.length).toBeGreaterThan(800);
    const home = SOURCES.find((f) => f.rel === HOME);
    expect(home, `${HOME} vanished`).toBeDefined();
    expect(home!.src).toMatch(AGENTS_OF_PERSON_SQL);
    expect(home!.src).toMatch(/export async function ownedByPerson\(/);
    expect(home!.src).toMatch(/export function ownedByPersonSql\(/);
  });

  it("(1) only owner-person.ts reads a person's agents in SQL", () => {
    expect(
      SOURCES.filter(
        (f) => f.rel !== HOME && AGENTS_OF_PERSON_SQL.test(f.src)
      ).map((f) => f.rel),
      "Use `ownedByPersonSql` (or `ownedByPerson`) from @synap/database."
    ).toEqual([]);
  });

  it("(2) the retired helpers stay retired", () => {
    expect(
      SOURCES.filter((f) =>
        /\b(isAutomationOwner|ownedBySql)\b|const byOwner\s*=/.test(f.src)
      ).map((f) => f.rel)
    ).toEqual([]);
  });
});
