/**
 * A vault import proposes the projects its folders become as `create_project`
 * with `resilient: true` (decision 99b638b1): they apply one by one, so the
 * batch is not a plan. The review graph must still draw each of them, or the
 * refusal guard throws for the whole proposal. Finding 69037f6d: on the
 * founder's vault (239 files, 12 proposed projects) every review read failed
 * with "12 operation(s) the review pipeline cannot render — create_project".
 *
 * Pinned: the projects render without `isPlan` (the reviewer keeps unticking
 * one project on its own), and a real plan batch still draws each project
 * once, as a plan.
 */

import { describe, expect, it } from "vitest";
import type { CompositeProposalData } from "@synap-core/types/proposals";
import { buildProposalGraph } from "./display.js";

const SPACE = "cfd57989-df2c-4515-a341-d58dc745f586";

/** The shape a vault import files (S3, proposal de0ca41c, trimmed). */
function vaultImport(): CompositeProposalData {
  return {
    operations: [
      {
        op: "create_entity",
        ref: "c0_src0",
        profileSlug: "note",
        title: "Smart contract dev",
        content: "The folder note.",
        properties: {
          sourcePath:
            "5. Projects/1 - Ideas/Small projects/Smart contract dev/Smart contract dev.md",
        },
      },
      {
        op: "create_entity",
        ref: "c0_src1",
        profileSlug: "note",
        title: "Escrow",
        content: "A chapter of it.",
        projectRef: "vproject0",
      },
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "c0_src0",
        targetRef: "c0_src1",
      },
      {
        op: "create_view",
        ref: "vview0",
        name: "Smart contract dev",
        viewType: "list",
        stableKey: "import-view:project:smart contract dev",
        projectRef: "vproject0",
        workspaceId: SPACE,
        scopeProfileSlugs: ["note"],
      },
      {
        op: "create_project",
        ref: "vproject0",
        name: "Smart contract dev",
        resilient: true,
        subjectRef: "c0_src0",
      },
      {
        op: "create_project",
        ref: "vproject1",
        name: "TrailMate",
        resilient: true,
      },
    ],
  } as CompositeProposalData;
}

describe("buildProposalGraph — an import's resilient projects", () => {
  it("draws every proposed project instead of refusing the proposal", () => {
    const graph = buildProposalGraph(vaultImport());
    expect(graph.projects).toEqual([
      { ref: "vproject0", name: "Smart contract dev", subjectRef: "c0_src0" },
      { ref: "vproject1", name: "TrailMate" },
    ]);
  });

  it("says which project approval reuses", () => {
    const data = vaultImport();
    const op = data.operations.at(-1)!;
    Object.assign(op, { existingProjectId: SPACE });
    expect(buildProposalGraph(data).projects?.at(-1)).toEqual({
      ref: "vproject1",
      name: "TrailMate",
      existingProjectId: SPACE,
    });
  });

  it("is not a plan: no isPlan, no plan step count, no plan lists", () => {
    const graph = buildProposalGraph(vaultImport());
    expect(graph.isPlan).toBeUndefined();
    expect(graph.planStepCount).toBeUndefined();
    expect(graph.sessions).toBeUndefined();
    expect(graph.documents).toBeUndefined();
    expect(graph.links).toBeUndefined();
  });

  it("a plan batch still draws each project once, as a plan", () => {
    const data = vaultImport();
    data.operations.push({
      op: "create_session",
      ref: "s0",
      goal: "Ship the escrow",
      projectRef: "vproject0",
    } as CompositeProposalData["operations"][number]);
    const graph = buildProposalGraph(data);
    expect(graph.isPlan).toBe(true);
    expect(graph.projects?.map((p) => p.ref)).toEqual([
      "vproject0",
      "vproject1",
    ]);
  });
});
