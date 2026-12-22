import { describe, expect, it } from "vitest";
import { effectiveRenderersInput } from "../object/content/use-object-renderer";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { HOME_OWNER_KINDS } from "@synap-core/types/renderer-resolution";
import { homeSubject, kindHomeWrite } from "./model";

const SCOPE = { id: "finding", name: "Finding", workspaceId: "ws-1" };
const VIEW = "55555555-5555-4555-8555-555555555555";

describe("a kind's Home: what the Home picker writes (concept d5b0277c §7)", () => {
  it("a kind has a Home, like a space and a project", () => {
    expect(HOME_OWNER_KINDS).toContain("profile");
  });

  it("a chosen view is the kind's Home binding, for everyone by default", () => {
    expect(kindHomeWrite(SCOPE, { kind: "view", viewId: VIEW }, "pod")).toEqual(
      {
        kind: { slug: "finding", name: "Finding", workspaceId: "ws-1" },
        part: "home",
        cellKey: null,
        viewId: VIEW,
        scope: "pod",
        spaceId: "ws-1",
      }
    );
  });

  it("a chosen cell is written as a cell, and 'Just me' narrows the audience", () => {
    const w = kindHomeWrite(
      SCOPE,
      { kind: "cell", cellKey: "generated:finding-board" },
      "user"
    );
    expect(w?.cellKey).toBe("generated:finding-board");
    expect(w?.viewId).toBeNull();
    expect(w?.scope).toBe("user");
  });

  it("a document is no Home for a kind: nothing is written", () => {
    expect(
      kindHomeWrite(SCOPE, { kind: "document", documentId: "d" }, "pod")
    ).toBeNull();
  });

  it("the Home is read from the SAME store it is written to (entity-profile, by slug)", () => {
    const subject: RendererSubject = homeSubject("profile", "finding");
    expect(
      effectiveRenderersInput(subject, { workspaceId: "ws-1" })
    ).toMatchObject({
      profileSlug: "finding",
      contentKind: "entity-profile",
    });
  });
});
