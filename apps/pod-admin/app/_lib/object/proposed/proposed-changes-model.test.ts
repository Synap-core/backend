import { describe, expect, it } from "vitest";
import {
  changeInViewOf,
  changedParts,
  decidesOnObject,
  oldestFirst,
  overlapping,
  pendingChangesInput,
  shownChange,
  type PendingChange,
} from "./proposed-changes-model";

const at = (h: number) => new Date(Date.UTC(2026, 11, 3, h)).toISOString();
const change = (id: string, hour: number, payload: unknown): PendingChange => ({
  id,
  createdAt: at(hour),
  request: { data: payload },
});

describe("the changes waiting on an object", () => {
  it("reads what the history line reads: pending, by target, ten at a time", () => {
    expect(pendingChangesInput("t1")).toEqual({
      targetId: "t1",
      status: "pending",
      limit: 10,
    });
  });

  it("are drawn oldest first (the list answers newest first)", () => {
    const items = [change("c", 9, {}), change("a", 7, {}), change("b", 8, {})];
    expect(oldestFirst(items).map((c) => c.id)).toEqual(["a", "b", "c"]);
    // The list itself is not reordered in place.
    expect(items.map((c) => c.id)).toEqual(["c", "a", "b"]);
  });

  it("shows the picked one while it waits, else the oldest", () => {
    const items = oldestFirst([change("b", 8, {}), change("a", 7, {})]);
    expect(shownChange(items, null)?.id).toBe("a");
    expect(shownChange(items, "b")?.id).toBe("b");
    // Decided elsewhere: the picked one left the list.
    expect(shownChange(items, "gone")?.id).toBe("a");
    expect(shownChange([], null)).toBeNull();
  });
});

describe("an overlap: two changes that touch the same part", () => {
  it("an entity: the same field overlaps, another field does not", () => {
    const owner1 = change("o1", 7, { properties: { owner: "Ada" } });
    const owner2 = change("o2", 8, { properties: { owner: "Grace" } });
    const due = change("d", 9, { properties: { due: "2026-12-24" } });
    expect([...overlapping([owner1, owner2, due])].sort()).toEqual([
      "o1",
      "o2",
    ]);
    expect(overlapping([owner1, due]).size).toBe(0);
  });

  it("an entity's own name, whatever else travels with it", () => {
    const a = change("a", 7, { title: "New name", workspaceId: "w1" });
    const b = change("b", 8, { title: "Other name", workspaceId: "w1" });
    const c = change("c", 9, { entityId: "x", workspaceId: "w1" });
    expect([...overlapping([a, b, c])].sort()).toEqual(["a", "b"]);
    // How a request travels (its space, its ids) is no part of the object.
    expect(changedParts(c).size).toBe(0);
  });

  it("a document: the same section overlaps, another section does not", () => {
    const region = (sectionId: string | null, before: string) => ({
      preview: [{ sectionId, title: null, before, after: `${before} (new)` }],
    });
    const s1 = change("s1", 7, region("intro", "Hello."));
    const s1b = change("s1b", 8, region("intro", "Hello."));
    const s2 = change("s2", 9, region("billing", "Pay monthly."));
    expect([...overlapping([s1, s1b, s2])].sort()).toEqual(["s1", "s1b"]);
    // No section id: the text it replaces names the part.
    const t1 = change("t1", 7, region(null, "Invite your team."));
    const t2 = change("t2", 8, region(null, "Invite your team."));
    const t3 = change("t3", 9, region(null, "Something else."));
    expect([...overlapping([t1, t2, t3])].sort()).toEqual(["t1", "t2"]);
  });

  it("a session: the same step or outputs overlap", () => {
    const a = change("a", 7, { id: "s", currentStage: "review" });
    const b = change("b", 8, { id: "s", currentStage: "ship" });
    const c = change("c", 9, { id: "s", completeOutput: "pr" });
    expect([...overlapping([a, b, c])].sort()).toEqual(["a", "b"]);
  });

  it("an unreadable payload claims no overlap", () => {
    expect(changedParts({ id: "x" }).size).toBe(0);
    expect(changedParts({ id: "x", data: "text" }).size).toBe(0);
    expect(overlapping([{ id: "x" }, { id: "y", data: [1, 2] }]).size).toBe(0);
  });

  it("a board: two requests on the same shape overlap, on others they do not", () => {
    const VIEW = "11111111-1111-4111-8111-111111111111";
    const board = (id: string, changeType: string, data: object) => ({
      id,
      proposalType: changeType,
      targetType: "whiteboard",
      data: { changeType, data: { viewId: VIEW, ...data } },
    });
    const move = board("m", "update_shapes", {
      update: [{ shapeId: "shape:a", x: 1 }],
    });
    const removeA = board("r", "delete_shapes", { shapeIds: ["shape:a"] });
    const removeB = board("s", "delete_shapes", { shapeIds: ["shape:b"] });
    expect([...changedParts(move)]).toEqual(["board:shape:a"]);
    expect(overlapping([move, removeA, removeB])).toEqual(new Set(["m", "r"]));
  });
});

describe("whether the object page decides it (F5)", () => {
  it("a plain request is decided there", () => {
    expect(
      decidesOnObject({ mode: "plain", toolRun: false, stoppedOnTwins: false })
    ).toBe(true);
  });

  it("a twin, a tool run or a run stopped on existing records goes to its page", () => {
    for (const mode of ["twin-verbs", "graph-choices"] as const)
      expect(
        decidesOnObject({ mode, toolRun: false, stoppedOnTwins: false })
      ).toBe(false);
    expect(
      decidesOnObject({ mode: "plain", toolRun: true, stoppedOnTwins: false })
    ).toBe(false);
    expect(
      decidesOnObject({ mode: "plain", toolRun: false, stoppedOnTwins: true })
    ).toBe(false);
  });
});

describe("which object view draws a waiting change inside it", () => {
  const ask = (over: Partial<Parameters<typeof changeInViewOf>[0]> = {}) =>
    changeInViewOf({
      place: "object",
      status: "pending",
      documentEdit: false,
      htmlPage: false,
      entityChange: false,
      ...over,
    });

  it("a text document's edit: the document's view; an entity's change: its view", () => {
    expect(ask({ documentEdit: true })).toBe("document");
    expect(ask({ entityChange: true })).toBe("entity");
  });

  it("a stored HTML page's rewrite keeps its own frame, never the text view", () => {
    expect(ask({ documentEdit: true, htmlPage: true })).toBeNull();
  });

  it("only waiting, only on the object's own page", () => {
    for (const status of ["approved", "rejected", "approval_failed"])
      expect(ask({ documentEdit: true, status })).toBeNull();
    expect(ask({ entityChange: true, place: "request" })).toBeNull();
  });

  it("a board's shapes changed or removed: the board's view, waiting, on the board only", () => {
    expect(ask({ boardChange: true })).toBe("whiteboard");
    expect(ask({ boardChange: true, status: "approved" })).toBeNull();
    expect(ask({ boardChange: true, place: "request" })).toBeNull();
  });

  it("anything else stays the request's own body", () => {
    expect(ask()).toBeNull();
    expect(ask({ boardChange: false })).toBeNull();
  });
});
