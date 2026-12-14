/**
 * The selection door beside a map (decision 573c6a88). Rows rule out: a
 * message from another window selecting (any page could drive the panel),
 * a context-update that names no selection swallowed (the link door would
 * never see the frame's other messages), an entity's open taken as a
 * selection (a thing of the data map must still open its page), and a
 * playbook's open from the engine map opening its page instead of selecting.
 */
import { describe, expect, it } from "vitest";
import type { MapSelection } from "@synap-core/types/cell-bridge";
import { handleFrameSelection } from "./frame-selection";

const FRAME = { id: "the-map" };
const OTHER = { id: "another-window" };
const UUID = "0b8f7a54-5a43-4f43-9d0f-3a1f0c9e2d11";

function door() {
  const calls: Array<MapSelection | null> = [];
  return { door: { select: (s: MapSelection | null) => calls.push(s) }, calls };
}

describe("handleFrameSelection", () => {
  it("selects the node a map names in its context-update", () => {
    const { door: d, calls } = door();
    const done = handleFrameSelection(
      {
        source: FRAME,
        data: {
          type: "synap:context-update",
          meta: { mapSelection: { type: "kind", id: "note" } },
        },
      },
      FRAME,
      d
    );
    expect(done).toBe(true);
    expect(calls).toEqual([{ type: "kind", id: "note" }]);
  });

  it("clears on a null selection", () => {
    const { door: d, calls } = door();
    expect(
      handleFrameSelection(
        {
          source: FRAME,
          data: { type: "synap:context-update", meta: { mapSelection: null } },
        },
        FRAME,
        d
      )
    ).toBe(true);
    expect(calls).toEqual([null]);
  });

  it("selects a process the engine map asks to open", () => {
    const { door: d, calls } = door();
    const done = handleFrameSelection(
      {
        source: FRAME,
        data: {
          type: "synap:surface:open",
          surface: { kind: "object", objectKind: "playbook", objectId: UUID },
        },
      },
      FRAME,
      d
    );
    expect(done).toBe(true);
    expect(calls).toEqual([{ type: "playbook", id: UUID }]);
  });

  it("leaves an entity's open to the link door", () => {
    const { door: d, calls } = door();
    const done = handleFrameSelection(
      {
        source: FRAME,
        data: {
          type: "synap:surface:open",
          surface: { kind: "object", objectKind: "entity", objectId: UUID },
        },
      },
      FRAME,
      d
    );
    expect(done).toBe(false);
    expect(calls).toEqual([]);
  });

  it("leaves a context-update that names no selection, and a link", () => {
    const { door: d, calls } = door();
    expect(
      handleFrameSelection(
        {
          source: FRAME,
          data: { type: "synap:context-update", meta: { title: "Data" } },
        },
        FRAME,
        d
      )
    ).toBe(false);
    expect(
      handleFrameSelection(
        {
          source: FRAME,
          data: {
            type: "synap:navigate",
            href: "https://x.example",
            newTab: false,
          },
        },
        FRAME,
        d
      )
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("never selects on another window's word", () => {
    const { door: d, calls } = door();
    const data = {
      type: "synap:context-update",
      meta: { mapSelection: { type: "kind", id: "note" } },
    };
    expect(handleFrameSelection({ source: OTHER, data }, FRAME, d)).toBe(false);
    expect(handleFrameSelection({ source: FRAME, data }, null, d)).toBe(false);
    expect(calls).toEqual([]);
  });

  // An object page with a step panel (a process, an automation): the rows
  // rule out a step's open swallowed as a selection (a step that runs
  // another process must still open it), and the panel staying open beside
  // the object that open shows.
  it("an object page's door takes a step, and leaves every open to the link door", () => {
    const calls: Array<MapSelection | null> = [];
    const d = {
      select: (s: MapSelection | null) => calls.push(s),
      opens: "pass" as const,
    };
    expect(
      handleFrameSelection(
        {
          source: FRAME,
          data: {
            type: "synap:context-update",
            meta: { mapSelection: { type: "step", id: "file-pack" } },
          },
        },
        FRAME,
        d
      )
    ).toBe(true);
    expect(
      handleFrameSelection(
        {
          source: FRAME,
          data: {
            type: "synap:surface:open",
            surface: { kind: "object", objectKind: "playbook", objectId: UUID },
          },
        },
        FRAME,
        d
      )
    ).toBe(false);
    // The step, then cleared by the open: never a `playbook` selection.
    expect(calls).toEqual([{ type: "step", id: "file-pack" }, null]);
  });
});
