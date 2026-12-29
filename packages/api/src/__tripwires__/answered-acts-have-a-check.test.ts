import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import { ANSWERED_ROLE_ACTS } from "@synap-core/types/grants";

/**
 * TRIPWIRE — the acts a team role may answer for (`ANSWERED_ROLE_ACTS`, the
 * only acts `GrantRoleRepository` stores on a role) are exactly the acts a
 * check reads. Brought over from the role settings of PR #2968.
 *
 * An act listed with no check would be a setting that changes nothing while
 * the page says it does. An act a check reads but the list does not name would
 * be an answer nobody can see or change.
 *
 * A check is a call `roleAnswerOf(<db>, "<act>", …)` in a non-test file of
 * packages/api/src or packages/jobs/src. What it does NOT see: an act passed as
 * a variable (write the literal at the call), and a call that is never reached
 * (the gate's own test, `record-delete-answer.real-gate.pglite.test.ts`, proves
 * the deletion one is).
 */
const READ = /roleAnswerOf\(\s*[^,()]+,\s*"([a-z_]+\.[a-z_]+)"/g;

function tsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "dist")
        tsFiles(path, acc);
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !/\.test\.ts$/.test(entry.name)
    )
      acc.push(path);
  }
  return acc;
}

// Run from packages/api, as every tripwire here.
const files = [
  ...tsFiles(join(process.cwd(), "src")),
  ...tsFiles(join(process.cwd(), "..", "jobs", "src")),
];
const read = new Map<string, string[]>();
for (const file of files)
  for (const [, act] of readFileSync(file, "utf8").matchAll(READ))
    read.set(act!, [...(read.get(act!) ?? []), file]);

describe("the acts a person may change are the acts a check reads", () => {
  it("the scan sees the code and can still see a check", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(
      [
        ...'await roleAnswerOf(db, "record.delete", personId, place)'.matchAll(
          READ
        ),
      ].length
    ).toBe(1);
    expect(read.size).toBeGreaterThan(0);
  });

  it("every act the page lists has a check that reads it", () => {
    expect(ANSWERED_ROLE_ACTS.filter((act) => !read.has(act))).toEqual([]);
  });

  it("every act a check reads is listed on the page", () => {
    expect(
      [...read.keys()].filter(
        (act) => !(ANSWERED_ROLE_ACTS as readonly string[]).includes(act)
      )
    ).toEqual([]);
  });
});
