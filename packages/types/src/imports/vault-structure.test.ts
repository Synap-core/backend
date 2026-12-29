import { describe, it, expect } from "vitest";
import {
  readVaultStructure,
  vaultItemTicked,
  vaultViewKey,
  type VaultStructure,
} from "./vault-structure.js";
import {
  countRejectedDispositions,
  isPlanOperation,
} from "../proposals/index.js";

const structure: VaultStructure = {
  projects: [
    {
      ref: "vproject0",
      name: "TrailMate",
      folder: "5. Projects/TrailMate",
      notes: 4,
      signal: "folder",
      tickedByDefault: false,
      existingProjectId: null,
      viewRef: "vview0",
    },
  ],
  views: [
    {
      ref: "vview0",
      name: "TrailMate",
      viewType: "list",
      basis: "project",
      projectRef: "vproject0",
      records: 6,
      tickedByDefault: false,
    },
    {
      ref: "vview1",
      name: "Notes",
      viewType: "list",
      basis: "kind",
      kind: "note",
      records: 12,
      tickedByDefault: true,
    },
  ],
};

describe("vault structure (decision 99b638b1)", () => {
  it("reads what a proposal carries, and nothing from any other proposal", () => {
    expect(readVaultStructure({ vaultStructure: structure })).toEqual(
      structure
    );
    expect(readVaultStructure({ operations: [] })).toBeNull();
    expect(readVaultStructure(null)).toBeNull();
    // A malformed row is dropped, never thrown.
    expect(
      readVaultStructure({
        vaultStructure: { projects: [{ ref: 1 }], views: structure.views },
      })?.projects
    ).toEqual([]);
  });

  it("ticked = no reject on the item; a project's view follows its project", () => {
    const filed = {
      vproject0: { status: "reject", reasonCode: "not_confirmed" },
      vview0: { status: "reject", reasonCode: "not_confirmed" },
    };
    expect(vaultItemTicked(structure, "vproject0", filed)).toBe(false);
    expect(vaultItemTicked(structure, "vview1", filed)).toBe(true);
    // Ticked back (restoreItem removed both): ticked.
    expect(vaultItemTicked(structure, "vview0", {})).toBe(true);
    // Its own disposition gone but the project unticked: unticked.
    expect(
      vaultItemTicked(structure, "vview0", {
        vproject0: { status: "reject" },
      })
    ).toBe(false);
  });

  it("a filed-unticked item is not a reviewer's denial", () => {
    expect(
      countRejectedDispositions({
        dispositions: {
          vproject0: { status: "reject", reasonCode: "not_confirmed" },
          src3: { status: "reject" },
        },
      })
    ).toBe(1);
  });

  it("an import's project is not a plan op; a plan's project is", () => {
    expect(
      isPlanOperation({
        op: "create_project",
        ref: "p",
        name: "P",
        resilient: true,
      })
    ).toBe(false);
    expect(isPlanOperation({ op: "create_project", ref: "p", name: "P" })).toBe(
      true
    );
  });

  it("a stable view key is its basis and value, case and accent form folded", () => {
    expect(vaultViewKey("folder", "Économie")).toBe(
      vaultViewKey("folder", "Économie".normalize("NFD"))
    );
    expect(vaultViewKey("kind", "Note")).toBe("import-view:kind:note");
  });
});
