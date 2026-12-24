/**
 * A surface proposal names its object once.
 *
 * The surface doors (`services/surfaces/create.ts`, `attach.ts`) write their
 * own sentence in `data.title` ("Create Document "X"", "Attach View "Y"") and
 * the object's name in `data.name`. Before 29 Nov 2026 the name resolver read
 * `title` first, so the summary wrapped the sentence a second time: the
 * founder's review page read `Create Surface "Create Document "Content Studio
 * audit + shared read layer plan""` (proposal 4e6de473, finding aea337e8).
 *
 * The payloads below are the doors' real shapes (create: proposal 4e6de473's
 * stored `data`), passed through the same two calls the filing makes
 * (`resolveProposalTargetName`, then `buildProposalSummary` with the name).
 */

import { describe, expect, it } from "vitest";
import {
  buildProposalSummary,
  resolveProposalTargetName,
} from "./permission-check.js";

async function file(data: Record<string, unknown>, action: string) {
  const targetName = await resolveProposalTargetName(
    "surface",
    "55614a4a-f7bf-4593-b65e-3cafafb2b009",
    data
  );
  return {
    targetName,
    summary: buildProposalSummary("surface", action, {
      ...data,
      ...(targetName ? { targetName } : {}),
    }),
  };
}

describe("a surface proposal names its object once", () => {
  it("a create is named by the body's title, and says what it makes", async () => {
    const out = await file(
      {
        title:
          'Create Document "Content Studio audit + shared read layer plan"',
        name: "Content Studio audit + shared read layer plan",
        body: "document",
        anchor: { kind: "session", id: "b77cc32d-6924-4e0e-b7ab-2a63f3688ffc" },
        spec: { content: "# Content Studio audit" },
      },
      "create"
    );
    expect(out.targetName).toBe(
      "Content Studio audit + shared read layer plan"
    );
    expect(out.summary).toBe(
      'Create Document "Content Studio audit + shared read layer plan"'
    );
  });

  it("an attach is named by the surface's own name", async () => {
    const out = await file(
      {
        title: 'Attach View "Investor radar"',
        name: "Investor radar",
        anchor: { kind: "entity", id: "e1" },
        surface: { type: "view", id: "v1" },
      },
      "attach"
    );
    expect(out.targetName).toBe("Investor radar");
    expect(out.summary).toBe('Attach View "Investor radar"');
  });

  it("an attach whose surface has no name is never named by the sentence", async () => {
    const out = await file(
      {
        title: "Attach View",
        anchor: { kind: "entity", id: "e1" },
        surface: { type: "view", id: "v1" },
      },
      "attach"
    );
    expect(out.targetName).toBeUndefined();
    expect(out.summary).toBe("Attach View");
  });
});
