import { describe, expect, it } from "vitest";
import {
  BESIDE_KINDS,
  besideKey,
  besideMenu,
  besideObject,
  besideParamValue,
  besideTarget,
  isRoomKind,
  opensBeside,
  parseBesideParam,
  readBesideOn,
  ROOM_KINDS,
  roomOfPath,
  withBeside,
  writeBesideOn,
  type BesideStorage,
} from "./beside-model";

const ID = "44444444-4444-4444-8444-444444444444";
const ID2 = "55555555-5555-4555-8555-555555555555";

describe("which objects open beside", () => {
  it("an entity, a session, a goal, a process, a room, a document, a view and a document's time open beside", () => {
    expect([...BESIDE_KINDS]).toEqual([
      "entity",
      "session",
      "track",
      "playbook",
      "channel",
      "document",
      "view",
      "time",
    ]);
    for (const kind of BESIDE_KINDS) {
      expect(besideTarget(kind, ID), kind).toEqual({ kind, id: ID });
    }
  });

  it("a document's time is about that document, and only a uuid names it", () => {
    expect(besideTarget("time", ID)).toEqual({ kind: "time", id: ID });
    expect(besideTarget("TIME", ID)).toEqual({ kind: "time", id: ID });
    expect(besideTarget("time", "not-a-uuid")).toBeNull();
    expect(besideTarget("time", "../x")).toBeNull();
    expect(besideObject({ kind: "time", id: ID })).toEqual({
      kind: "document",
      id: ID,
    });
    expect(besideObject({ kind: "session", id: ID })).toEqual({
      kind: "session",
      id: ID,
    });
    const value = besideParamValue({ kind: "time", id: ID });
    expect(parseBesideParam(value)).toEqual({ kind: "time", id: ID });
  });

  it("a proposal, a space and a run open as a page", () => {
    for (const kind of ["proposal", "workspace", "run"]) {
      expect(besideTarget(kind, ID), kind).toBeNull();
    }
  });

  it("an id the console would not open is refused, never fetched", () => {
    expect(besideTarget("session", "../x")).toBeNull();
    expect(besideTarget("session", "not-a-uuid")).toBeNull();
    expect(besideTarget("nonsense", ID)).toBeNull();
  });
});

describe("?beside= in the address", () => {
  it("round trips", () => {
    const href = withBeside("/sessions", { kind: "session", id: ID });
    expect(href).toBe(`/sessions?beside=session%3A${ID}`);
    const value = new URL(href, "http://x").searchParams.get("beside");
    expect(parseBesideParam(value)).toEqual({ kind: "session", id: ID });
  });

  it("a malformed or unknown value is nothing beside", () => {
    for (const bad of [
      null,
      "",
      "session",
      `:${ID}`,
      `proposal:${ID}`,
      "session:x",
    ]) {
      expect(parseBesideParam(bad), String(bad)).toBeNull();
    }
  });

  it("a second open REPLACES the first: one slot, never a stack", () => {
    const first = withBeside("/home?tab=a#top", { kind: "session", id: ID });
    const second = withBeside(first, { kind: "entity", id: ID2 });
    const params = new URL(second, "http://x").searchParams;
    expect(params.getAll("beside")).toEqual([`entity:${ID2}`]);
    // The page's own parameters and fragment stay as they were.
    expect(params.get("tab")).toBe("a");
    expect(second.endsWith("#top")).toBe(true);
  });

  it("a room round trips: a session's room reads beside its session", () => {
    const href = withBeside(`/open/session/${ID}`, {
      kind: "channel",
      id: ID2,
    });
    const value = new URL(href, "http://x").searchParams.get("beside");
    expect(parseBesideParam(value)).toEqual({ kind: "channel", id: ID2 });
  });

  it("closing removes only the panel's parameter", () => {
    const open = withBeside("/home?tab=a", { kind: "track", id: ID });
    expect(withBeside(open, null)).toBe("/home?tab=a");
    // The panel's own tab goes with its object; the page's stays.
    expect(withBeside(`${open}&besideTab=progress`, null)).toBe("/home?tab=a");
  });

  it("an absolute address stays absolute", () => {
    expect(
      withBeside("https://pod-admin.example/open/session/x", {
        kind: "entity",
        id: ID,
      })
    ).toBe(`https://pod-admin.example/open/session/x?beside=entity%3A${ID}`);
  });
});

describe("the off switch", () => {
  function memory(): BesideStorage & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
  }
  const throwing: BesideStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };

  it("is on until the person turns it off, per person", () => {
    const store = memory();
    expect(readBesideOn(store, "a@x")).toBe(true);
    expect(writeBesideOn(store, "a@x", false)).toBe(true);
    expect(readBesideOn(store, "a@x")).toBe(false);
    expect(readBesideOn(store, "b@x")).toBe(true);
    expect(store.data.get(besideKey("a@x"))).toBe("0");
    writeBesideOn(store, "a@x", true);
    expect(readBesideOn(store, "a@x")).toBe(true);
  });

  it("storage that is absent or throws reads as on, and says it did not remember", () => {
    expect(readBesideOn(null, "a@x")).toBe(true);
    expect(readBesideOn(throwing, "a@x")).toBe(true);
    expect(writeBesideOn(throwing, "a@x", false)).toBe(false);
  });

  it("an open goes beside only when on, wide and of a listed kind", () => {
    const target = besideTarget("session", ID);
    expect(opensBeside(target, true, true)).toBe(true);
    expect(opensBeside(target, false, true)).toBe(false);
    expect(opensBeside(target, true, false)).toBe(false);
    expect(opensBeside(besideTarget("proposal", ID), true, true)).toBe(false);
  });

  it("a document or a view goes beside only when asked, and never against the switch or the window", () => {
    for (const kind of ["document", "view"]) {
      const target = besideTarget(kind, ID);
      expect(opensBeside(target, true, true), kind).toBe(false);
      expect(opensBeside(target, true, true, true), kind).toBe(true);
      expect(opensBeside(target, false, true, true), kind).toBe(false);
      expect(opensBeside(target, true, false, true), kind).toBe(false);
    }
  });
});

describe("the More menu offers the switch only where it can be undone", () => {
  it("on, where the switch comes back (the console): Copy link and Always open in this tab", () => {
    expect(besideMenu(true, true)).toEqual(["copy-link", "switch-off"]);
  });

  it("on, for a reader with no way back on (an /open guest): no off switch", () => {
    expect(besideMenu(true, false)).toEqual(["copy-link"]);
  });

  it("off (a ?beside= link shows the panel): turning it back on is always offered", () => {
    expect(besideMenu(false, false)).toEqual(["copy-link", "switch-on"]);
    expect(besideMenu(false, true)).toEqual(["copy-link", "switch-on"]);
  });
});

describe("a room's page is read from its address", () => {
  it("rooms are conversations, and each opens beside", () => {
    expect(ROOM_KINDS).toEqual(["channel"]);
    for (const kind of ROOM_KINDS) expect(BESIDE_KINDS).toContain(kind);
    expect(isRoomKind("channel")).toBe(true);
    expect(isRoomKind(" Channel ")).toBe(true);
    expect(isRoomKind("session")).toBe(false);
    expect(isRoomKind("entity")).toBe(false);
  });

  it("a room's page, as a path or an address, with or without a query", () => {
    const room = { kind: "channel", id: ID };
    expect(roomOfPath(`/open/channel/${ID}`)).toEqual(room);
    expect(roomOfPath(`/open/channel/${ID}/`)).toEqual(room);
    expect(roomOfPath(`/open/channel/${ID}?surface=${ID2}`)).toEqual(room);
    expect(roomOfPath(`https://pod.example/open/channel/${ID}#m`)).toEqual(
      room
    );
  });

  it("no room: another kind, a malformed id, another route", () => {
    expect(roomOfPath(`/open/entity/${ID}`)).toBeNull();
    expect(roomOfPath(`/open/session/${ID}`)).toBeNull();
    expect(roomOfPath("/open/channel/not-a-uuid")).toBeNull();
    expect(roomOfPath(`/open/channel/${ID}/more`)).toBeNull();
    expect(roomOfPath(`/workspaces/${ID}`)).toBeNull();
    expect(roomOfPath("/open/channel/%E0%A4%A")).toBeNull();
    expect(roomOfPath("")).toBeNull();
  });
});
