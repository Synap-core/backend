/**
 * The drawer door of "open beside" (`frame-open-beside.ts`): which kinds open
 * beside a frame, and what closing the drawer does. Rows, each ruling out a
 * wrong outcome:
 *  - every kind that opens beside is one a frame may open, with a console
 *    page to lead to (rules out a drawer for a kind no frame can ask for, or
 *    a "full page" link that goes nowhere);
 *  - an open shows the object; closing hides it and gives the focus back to
 *    the frame that asked (rules out "the reader lands on the page's top
 *    after closing");
 *  - a second open (a door inside the drawer) swaps the object and still
 *    returns to the FIRST frame (rules out focus sent to a frame that was
 *    inside the closed drawer);
 *  - a close with nothing shown does nothing.
 *
 * NOT covered: the HeroUI drawer itself (Esc and the backdrop call its
 * `onClose`, which is `close`); pod admin's tests run without a DOM.
 */
import { describe, expect, it } from "vitest";
import { FRAME_OPEN_KINDS } from "@synap-core/types/cell-bridge";
import {
  BESIDE_KINDS,
  createBesideDoor,
  opensBeside,
  type BesideTarget,
} from "./frame-open-beside";
import { objectPage } from "./markdown-model";

const ID = "66666666-6666-4666-8666-666666666666";

function frame(name: string, log: string[]) {
  return { focus: () => log.push(`focus ${name}`) };
}

describe("which objects open beside a frame", () => {
  it("each is a kind a frame may open, with a console page", () => {
    for (const kind of BESIDE_KINDS) {
      expect((FRAME_OPEN_KINDS as readonly string[]).includes(kind), kind).toBe(
        true
      );
      expect(objectPage(kind, ID), kind).toBe(`/open/${kind}/${ID}`);
      expect(opensBeside(kind), kind).toBe(true);
    }
    for (const kind of ["document", "view", "proposal", "workspace", ""]) {
      expect(opensBeside(kind), kind).toBe(false);
    }
  });
});

describe("the drawer door", () => {
  it("opens the object, and closing gives the focus back to the frame that asked", () => {
    const log: string[] = [];
    const shown: Array<BesideTarget | null> = [];
    const door = createBesideDoor((t) => shown.push(t));
    door.open({ kind: "entity", id: ID }, frame("map", log));
    expect(shown).toEqual([{ kind: "entity", id: ID }]);
    expect(log).toEqual([]);
    door.close();
    expect(shown).toEqual([{ kind: "entity", id: ID }, null]);
    expect(log).toEqual(["focus map"]);
  });

  it("a second open swaps the object and still returns to the first frame", () => {
    const log: string[] = [];
    const shown: Array<BesideTarget | null> = [];
    const door = createBesideDoor((t) => shown.push(t));
    door.open({ kind: "entity", id: ID }, frame("map", log));
    door.open({ kind: "session", id: ID }, frame("inside-drawer", log));
    door.close();
    expect(shown).toEqual([
      { kind: "entity", id: ID },
      { kind: "session", id: ID },
      null,
    ]);
    expect(log).toEqual(["focus map"]);
    // The next open starts afresh: it returns to ITS frame.
    door.open({ kind: "track", id: ID }, frame("board", log));
    door.close();
    expect(log).toEqual(["focus map", "focus board"]);
  });

  it("a close with nothing shown does nothing", () => {
    const log: string[] = [];
    const shown: Array<BesideTarget | null> = [];
    const door = createBesideDoor((t) => shown.push(t));
    door.close();
    expect(shown).toEqual([]);
    expect(log).toEqual([]);
  });
});
