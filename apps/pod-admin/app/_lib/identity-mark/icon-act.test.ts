/**
 * Which place an icon `act` changed, and only when the pod applied it: the
 * host refreshes what draws that place's mark from this alone.
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import { iconChangedBy } from "./icon-act";

const ID = "55555555-5555-4555-8555-555555555555";
const act = (action: string, op = "act") =>
  ({
    op,
    payload: {
      action,
      subjectId: ID,
      input: { icon: "🚀" },
      fingerprint: "icon",
    },
    viewContext: { typeKey: "cell:synap-renderers:icon-picker" },
    source: "user",
    lens: { workspaceId: null },
  }) as unknown as CellFrameWriteRequest;

describe("iconChangedBy", () => {
  it("an applied set-space-icon changed that space; set-project-icon that project", () => {
    expect(
      iconChangedBy(act("set-space-icon"), { status: "approved" })
    ).toEqual({ kind: "workspace", id: ID });
    expect(
      iconChangedBy(act("set-project-icon"), { status: "approved" })
    ).toEqual({ kind: "project", id: ID });
  });

  it("a proposal or a refusal changed nothing", () => {
    expect(
      iconChangedBy(act("set-space-icon"), { status: "proposed" })
    ).toBeNull();
    expect(
      iconChangedBy(act("set-project-icon"), { status: "denied", error: "No." })
    ).toBeNull();
  });

  it("another action, or another op, is not an icon change", () => {
    expect(iconChangedBy(act("answer-ask"), { status: "approved" })).toBeNull();
    expect(
      iconChangedBy(act("set-space-icon", "update_entity"), {
        status: "approved",
      })
    ).toBeNull();
  });
});
