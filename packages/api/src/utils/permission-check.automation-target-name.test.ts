/**
 * An automation proposal names its automation.
 *
 * `automations.archive` / `activate` / `update` file `{ automationId }` (an
 * update's patch sits in `update`), so the payload carries no name and the
 * founder's review page read "Archive Automation" over an "Untitled" card
 * (29 Nov 2026, automation "Generate report"). `resolveProposalTargetName`
 * reads the automation's own row by id, the seam the playbook and skill
 * branches use.
 *
 * `@synap/database` is partially stubbed: only `db.select(...)` answers, with
 * the automation row keyed by the table it was asked about.
 */
import { describe, expect, it, vi } from "vitest";
import {
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";

const AUTOMATION_ID = "7c1e9f3a-2b4d-4e6f-8a1c-3d5e7f9a1b2c";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  return {
    ...actual,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () =>
              table === schema.automations ? [{ name: "Generate report" }] : [],
          }),
        }),
      }),
    },
  };
});

import {
  buildProposalSummary,
  resolveProposalTargetName,
} from "./permission-check.js";

describe("automation proposals name the automation", () => {
  it("an archive keyed by targetId reads the automation's name", async () => {
    const targetName = await resolveProposalTargetName(
      "automation",
      AUTOMATION_ID,
      { automationId: AUTOMATION_ID }
    );
    expect(targetName).toBe("Generate report");
    expect(
      buildProposalSummary("automation", "archive", {
        automationId: AUTOMATION_ID,
        targetName,
      })
    ).toBe(
      `${resolveActionLabel("archive", "imperative")} ${resolveObjectNoun("automation")} "Generate report"`
    );
  });

  it("a payload naming only automationId is read the same way", async () => {
    await expect(
      resolveProposalTargetName("automation", "not-a-uuid", {
        automationId: AUTOMATION_ID,
        update: { status: "paused" },
      })
    ).resolves.toBe("Generate report");
  });
});
