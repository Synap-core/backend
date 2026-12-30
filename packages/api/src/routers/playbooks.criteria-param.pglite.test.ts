/**
 * A check's `{ param }` (`windowDays: { param }`, a filter's value) belongs
 * to a GOAL TEMPLATE: only a goal's start fills it. Saved in any other
 * playbook, nothing would ever fill it and the check could never be counted.
 * The one write check every door runs before the gate
 * (`assertPlaybookDefinitionWritable`: `create`, `update`, a revision) refuses
 * it by name, as a package's schema does (`criteriaParamProblems`).
 *
 * Real: the write check, its merge of an update over the stored row. Nothing
 * here reads the database; PGlite stands in for it so the router loads.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const db = drizzle(new PGlite(), { schema });
  return { ...actual, db, getDb: async () => db };
});

import { db } from "@synap/database";
import { assertPlaybookDefinitionWritable } from "./playbooks.js";

/** A counted check whose window names the param `days`. */
const windowed = [
  {
    key: "runs",
    statement: "Ran in the last {days} days",
    check: {
      kind: "capability",
      capability: "measure.check",
      params: {
        op: "lifecycle.board",
        params: {
          profileSlug: "practice-log",
          column: "done",
          windowDays: { param: "days" },
        },
        threshold: 3,
      },
    },
  },
];
const goal = { goal: { workKind: "project" } };
const stored = (over: Record<string, unknown> = {}) => ({
  goalTemplate: "Run.",
  params: [],
  criteria: [],
  metadata: {},
  ...over,
});
const save = (
  write: Record<string, unknown>,
  previous?: ReturnType<typeof stored>
) => assertPlaybookDefinitionWritable(db as never, write, previous);

describe("a param in a check: a goal template's only, at every save", () => {
  it("is refused, by name, in a playbook that is no goal template", async () => {
    await expect(save({ criteria: windowed })).rejects.toThrow(
      /no goal template.*criteria\.0\.check\.params\.params\.windowDays names a param/
    );
  });

  it("is accepted in a goal template, and a literal window anywhere", async () => {
    await expect(
      save({ criteria: windowed, metadata: goal })
    ).resolves.toBeUndefined();
    const literal = structuredClone(windowed);
    literal[0]!.check.params.params.windowDays = 7 as never;
    await expect(save({ criteria: literal })).resolves.toBeUndefined();
  });

  it("an update reads the stored row: checks written into a goal template pass, into another playbook are refused", async () => {
    await expect(
      save({ criteria: windowed }, stored({ metadata: goal }))
    ).resolves.toBeUndefined();
    await expect(save({ criteria: windowed }, stored())).rejects.toThrow(
      /no goal template/
    );
  });

  it("an update never refuses what it did not write: a stored param check stays editable", async () => {
    const broken = stored({ criteria: windowed });
    await expect(
      save({ goalTemplate: "Run more." }, broken)
    ).resolves.toBeUndefined();
    await expect(
      save({ metadata: { note: "x" } }, broken)
    ).resolves.toBeUndefined();
    // A second param check it adds is its own.
    const more = [
      ...windowed,
      { ...structuredClone(windowed[0]!), key: "more" },
    ];
    await expect(save({ criteria: more }, broken)).rejects.toThrow(
      /criteria\.1\.check\.params\.params\.windowDays/
    );
  });
});
