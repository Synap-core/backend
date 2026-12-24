/**
 * The steps of a vault import's review and the tick state of its rows
 * (`vault-steps-model.ts`), from the stored proposal data.
 */
import { describe, expect, it } from "vitest";
import { readVaultStructure } from "@synap-core/types/imports";
import {
  currentVaultStep,
  nextVaultStep,
  tickDoor,
  vaultProjectRows,
  vaultRefs,
  vaultReviewOf,
  vaultViewRows,
  withTicks,
} from "./vault-steps-model";
import { vaultStructure } from "./vault-steps-fixture";

const structure = (over: Record<string, unknown> = {}) =>
  readVaultStructure({ vaultStructure: vaultStructure(over) })!;

describe("vaultReviewOf: the steps drawn", () => {
  it("projects, views, then records", () => {
    expect(vaultReviewOf({ vaultStructure: vaultStructure() })?.steps).toEqual([
      "projects",
      "views",
      "records",
    ]);
  });

  it("omits a step with nothing to tick and nothing held back", () => {
    expect(
      vaultReviewOf({
        vaultStructure: vaultStructure({ projects: [] }),
      })?.steps
    ).toEqual(["views", "records"]);
    expect(
      vaultReviewOf({
        vaultStructure: vaultStructure({ views: [], withheld: undefined }),
      })?.steps
    ).toEqual(["projects", "records"]);
  });

  it("keeps a step whose only content is why nothing was proposed", () => {
    expect(
      vaultReviewOf({
        vaultStructure: {
          projects: [],
          views: [],
          withheld: { projects: "No space for them." },
        },
      })?.steps
    ).toEqual(["projects", "records"]);
  });

  it("is null when there is no structure, or nothing in it", () => {
    expect(vaultReviewOf({ operations: [] })).toBeNull();
    expect(vaultReviewOf(null)).toBeNull();
    expect(
      vaultReviewOf({ vaultStructure: { projects: [], views: [] } })
    ).toBeNull();
  });
});

describe("moving between steps", () => {
  const steps = ["projects", "views", "records"] as const;
  it("stands on the chosen step if drawn, else the first", () => {
    expect(currentVaultStep(steps, null)).toBe("projects");
    expect(currentVaultStep(steps, "views")).toBe("views");
    expect(currentVaultStep(["views", "records"], "projects")).toBe("views");
  });
  it("the next step, none after Records", () => {
    expect(nextVaultStep(steps, "projects")).toBe("views");
    expect(nextVaultStep(steps, "views")).toBe("records");
    expect(nextVaultStep(steps, "records")).toBeNull();
  });
});

describe("tick state", () => {
  it("a project filed off (not_confirmed) is unticked; ticking it restores", () => {
    const rows = vaultProjectRows(structure(), {
      "p-beta": { status: "reject", reasonCode: "not_confirmed" },
    });
    expect(rows.map((r) => [r.ref, r.ticked])).toEqual([
      ["p-alpha", true],
      ["p-beta", false],
    ]);
    expect(rows[0]!.existingProjectId).not.toBeNull();
    expect(tickDoor(true)).toBe("restoreItem");
    expect(tickDoor(false)).toBe("rejectItem");
  });

  it("a view follows its project: unticked and held while the project is off", () => {
    const off = vaultViewRows(structure(), { "p-alpha": { status: "reject" } });
    const alpha = off.find((v) => v.ref === "v-alpha")!;
    expect(alpha.ticked).toBe(false);
    expect(alpha.projectLeftOut).toBe(true);
    expect(alpha.lists).toEqual({ by: "project", project: "Alpha" });
    const on = vaultViewRows(structure(), {});
    expect(on.find((v) => v.ref === "v-alpha")!.ticked).toBe(true);
    expect(on.find((v) => v.ref === "v-notes")!.lists).toEqual({
      by: "kind",
      kind: "note",
    });
    expect(on.find((v) => v.ref === "v-journal")!.lists).toEqual({
      by: "folder",
      folder: "Journal",
    });
  });

  it("the person's presses read over the pod's dispositions", () => {
    const pod = {
      "p-beta": { status: "reject", reasonCode: "not_confirmed" },
      e0: { status: "reject" },
    };
    const now = withTicks(pod, { "p-alpha": false, "p-beta": true });
    expect(now).toEqual({
      "p-alpha": { status: "reject" },
      e0: { status: "reject" },
    });
    // The pod's own object is never written to.
    expect(pod["p-beta"]).toBeDefined();
    // Ticking the project back brings its view with it.
    const rows = vaultViewRows(
      structure(),
      withTicks(now, { "p-alpha": true })
    );
    expect(rows.find((v) => v.ref === "v-alpha")!.ticked).toBe(true);
  });

  it("ticked first, then unticked, then the views whose project is left out (S3 run 6121331d)", () => {
    const opened = {
      "p-alpha": { status: "reject", reasonCode: "not_confirmed" },
    };
    expect(vaultProjectRows(structure(), opened).map((r) => r.ref)).toEqual([
      "p-beta",
      "p-alpha",
    ]);
    const views = vaultViewRows(structure(), {
      ...opened,
      "v-notes": { status: "reject" },
    });
    expect(views.map((r) => r.ref)).toEqual([
      "v-journal",
      "v-notes",
      "v-alpha",
    ]);
    expect(views.at(-1)!.projectLeftOut).toBe(true);
  });

  it("a press never moves a row: the order is the one the page opened with", () => {
    const opened = {
      "p-alpha": { status: "reject", reasonCode: "not_confirmed" },
    };
    // The person ticks Alpha back: it stays where it was, now ticked.
    const rows = vaultProjectRows(
      structure(),
      withTicks(opened, { "p-alpha": true }),
      opened
    );
    expect(rows.map((r) => [r.ref, r.ticked])).toEqual([
      ["p-beta", true],
      ["p-alpha", true],
    ]);
  });

  it("the Projects and Views steps' refs are not records again", () => {
    expect([...vaultRefs(structure())].sort()).toEqual([
      "p-alpha",
      "p-beta",
      "v-alpha",
      "v-journal",
      "v-notes",
    ]);
  });
});
