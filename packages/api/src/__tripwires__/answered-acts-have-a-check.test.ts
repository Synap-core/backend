import { describe, it, expect } from "vitest";
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import {
  ACT_OF_PERMISSION,
  ANSWERED_ROLE_ACTS,
} from "@synap-core/types/grants";

/**
 * TRIPWIRE — the acts a team role may answer for (`ANSWERED_ROLE_ACTS`, the
 * only acts `GrantRoleRepository` stores on a role) are exactly the acts a
 * check reads. Brought over from the role settings of PR #2968.
 *
 * An act listed with no check would be a setting that changes nothing while
 * the page says it does. An act a check reads but the list does not name would
 * be an answer nobody can see or change.
 *
 * A check is a call `roleAnswerOf(<db>, "<act>", …)` or `teamRoleAllows({ …,
 * act: "<act>" })` in a non-test file of packages/api/src, packages/jobs/src
 * or packages/database/src; and the acts of `ACT_OF_PERMISSION`, which the
 * gate asks for every write's level (`ACT_OF_PERMISSION[`, held below to be
 * in the gate's source). What it does NOT see: an act passed as a variable
 * (write the literal at the call), and a call that is never reached (the
 * gate's own test, `record-delete-answer.real-gate.pglite.test.ts`, proves
 * the deletion, change and manage ones are).
 */
const READ = /roleAnswerOf\(\s*[^,()]+,\s*"([a-z_]+\.[a-z_]+)"/g;
const ALLOWS = /teamRoleAllows\(\{[^}]*?\bact:\s*"([a-z_]+\.[a-z_]+)"/g;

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
  ...tsFiles(join(process.cwd(), "..", "database", "src")),
];
const read = new Map<string, string[]>();
const note = (act: string, file: string) =>
  read.set(act, [...(read.get(act) ?? []), file]);
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [, act] of text.matchAll(READ)) note(act!, file);
  for (const [, act] of text.matchAll(ALLOWS)) note(act!, file);
}
const GATE = join(process.cwd(), "src", "utils", "permission-check.ts");
if (readFileSync(GATE, "utf8").includes("ACT_OF_PERMISSION["))
  for (const act of Object.values(ACT_OF_PERMISSION)) if (act) note(act, GATE);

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
    expect(
      [
        ...`await teamRoleAllows({
          db,
          userId,
          workspaceId: input.workspaceId,
          act: "space.manage",
        })`.matchAll(ALLOWS),
      ].map((m) => m[1])
    ).toEqual(["space.manage"]);
    expect(readFileSync(GATE, "utf8")).toContain("ACT_OF_PERMISSION[");
    expect(read.size).toBeGreaterThan(0);
  });

  it("every act the page lists has a check that reads it", () => {
    expectNoneFound(
      ANSWERED_ROLE_ACTS.filter((act) => !read.has(act)),
      "act(s) the page lists that no check reads"
    );
  });

  it("every act a check reads is listed on the page", () => {
    expectNoneFound(
      [...read.keys()].filter(
        (act) => !(ANSWERED_ROLE_ACTS as readonly string[]).includes(act)
      ),
      "act(s) a check reads that the page does not list"
    );
  });
});
