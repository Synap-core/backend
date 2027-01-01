/**
 * TRIPWIRE `space-owner-one-rule`: "is this person the space's owner" is asked
 * in ONE place, `packages/database/src/utils/space-owner.ts`.
 *
 * WHY: who owns a space is its name (`workspaces.owner_id`) and its seats
 * together. One rule reads both, so every door answers the same.
 *
 * HOW: every non-test source file, comments stripped, is scanned for a
 * condition on the column (`eq(workspaces.ownerId, …)`, `inArray(…)`, either
 * side). Each file that has one is listed with its count and WHY.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { REPO, listSourceFiles } from "./source-scope.js";

const COLUMN = String.raw`(?:schema\.)?workspaces\.ownerId\b`;
const ASKS = new RegExp(
  String.raw`\b(?:eq|inArray)\(\s*(?:${COLUMN}|[^(),]+,\s*${COLUMN})`,
  "g"
);

const ALLOWED: Record<string, { count: number; why: string }> = {
  "packages/database/src/utils/space-owner.ts": {
    count: 3,
    why: "THE rule, for a person and for who acts for them, and its writer that finds the spaces named after a person",
  },
  "packages/database/src/services/pod-ownership-handover.ts": {
    count: 1,
    why: "moves the name to the next owner: about the column, not a person's access",
  },
  "packages/api/src/services/event-sync/declared-record-kinds.ts": {
    count: 1,
    why: "an agent's persons as the owner, with the rule's `namedOwnerStandsWhere`",
  },
  "packages/api/src/services/morning-brief/morning-brief.ts": {
    count: 1,
    why: "which people get a brief; what it says is read as each of them",
  },
};

describe("a space's owner is asked in one place", () => {
  it("no other file compares the column", () => {
    const found: Record<string, number> = {};
    for (const file of listSourceFiles()) {
      const text = readFileSync(join(REPO, file), "utf8");
      if (!text.includes("workspaces.ownerId")) continue;
      const count = stripComments(text, "ts").match(ASKS)?.length ?? 0;
      if (count > 0) found[file] = count;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.count]))
    );
  });

  it("one function is called isNamedOwner: the rule's", () => {
    // A second `isNamedOwner` with another meaning (the raw column) reads as
    // the rule and is not: it carries its own name (`isNamedOwnerRaw`).
    const declares = /\b(?:function|const|let)\s+isNamedOwner\b/;
    const found = listSourceFiles().filter((file) => {
      const text = readFileSync(join(REPO, file), "utf8");
      return (
        text.includes("isNamedOwner") &&
        declares.test(stripComments(text, "ts"))
      );
    });
    expect(found).toEqual(["packages/database/src/utils/space-owner.ts"]);
  });

  it("CONTROL: the pattern sees each way to write it", () => {
    for (const line of [
      "eq(workspaces.ownerId, userId)",
      "eq(\n  schema.workspaces.ownerId,\n  userId)",
      "eq(users.id, workspaces.ownerId)",
      "inArray(workspaces.ownerId, ids)",
    ])
      expect(line.match(ASKS), line).toHaveLength(1);
    expect("select({ ownerId: workspaces.ownerId })".match(ASKS)).toBeNull();
  });
});
