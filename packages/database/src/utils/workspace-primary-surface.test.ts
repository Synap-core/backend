import { describe, expect, it } from "vitest";
import { resolveWorkspacePrimarySurface } from "./workspace-primary-surface.js";

const dashboard = {
  kind: "app" as const,
  appId: "dashboard",
  rendererType: "native" as const,
};

describe("resolveWorkspacePrimarySurface", () => {
  const candidates = [
    { id: "view-pipeline", name: "Pipeline", slug: "pipeline" },
    { id: "view-accounts", name: "Accounts", slug: "accounts" },
  ];

  it("resolves an authored view name or slug to a persisted viewId", () => {
    expect(
      resolveWorkspacePrimarySurface(
        { kind: "view", viewName: "Pipeline" },
        candidates
      )
    ).toEqual({ kind: "view", viewId: "view-pipeline" });
    expect(
      resolveWorkspacePrimarySurface(
        { kind: "view", viewSlug: "accounts", title: "Customers" },
        candidates
      )
    ).toEqual({
      kind: "view",
      viewId: "view-accounts",
      title: "Customers",
    });
  });

  it("leaves persisted and non-view descriptors unchanged", () => {
    expect(
      resolveWorkspacePrimarySurface(
        { kind: "view", viewId: "view-existing" },
        candidates
      )
    ).toEqual({ kind: "view", viewId: "view-existing" });
    expect(resolveWorkspacePrimarySurface(dashboard, candidates)).toBe(
      dashboard
    );
  });

  it("fails when an authored view cannot be resolved", () => {
    expect(() =>
      resolveWorkspacePrimarySurface(
        { kind: "view", viewName: "Missing" },
        candidates
      )
    ).toThrow(/did not match/);
  });

  it("fails rather than choosing an ambiguous view", () => {
    expect(() =>
      resolveWorkspacePrimarySurface({ kind: "view", viewName: "Pipeline" }, [
        ...candidates,
        { id: "view-pipeline-2", name: "Pipeline", slug: "pipeline-2" },
      ])
    ).toThrow(/ambiguous/);
  });

  // Founder, 29 Dec 2026: a template's Home may be a page it ships.
  describe("a document Home names the page the template ships", () => {
    const pages = { "money-home": "doc-money" };

    it("resolves its documentSlug to the space's document id", () => {
      expect(
        resolveWorkspacePrimarySurface(
          { kind: "document", documentSlug: "money-home", title: "Money" },
          candidates,
          pages
        )
      ).toEqual({ kind: "document", documentId: "doc-money", title: "Money" });
    });

    it("a page the space does not have opens its fallback view", () => {
      expect(
        resolveWorkspacePrimarySurface(
          {
            kind: "document",
            documentSlug: "money-home",
            fallback: { kind: "view", viewSlug: "accounts" },
          },
          candidates,
          {}
        )
      ).toEqual({ kind: "view", viewId: "view-accounts" });
    });

    it("with no fallback, a page the space does not have fails (never a Home on nothing)", () => {
      expect(() =>
        resolveWorkspacePrimarySurface(
          { kind: "document", documentSlug: "money-home" },
          candidates,
          { "other-page": "doc-other" }
        )
      ).toThrow('documentSlug "money-home" did not match a document');
    });
  });
});
