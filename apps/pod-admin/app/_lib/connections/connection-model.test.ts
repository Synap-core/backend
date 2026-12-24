import { describe, expect, it } from "vitest";
import {
  controlsOf,
  menuItemsOf,
  usedByView,
  type ConnectionAction,
} from "./connection-model";

/** The moves the server grants, per kind and state (`actionsOf`). */
const GRANTED: Record<string, ConnectionAction[]> = {
  "account healthy": ["refresh", "disconnect"],
  "account broken": ["reconnect", "disconnect"],
  key: ["remove"],
  "hook healthy": ["rotate", "pause", "remove"],
  "hook plain": ["adopt", "rotate", "pause", "remove"],
  "hook paused": ["rotate", "resume", "remove"],
  feed: ["remove"],
  "not the owner": [],
};

describe("controlsOf", () => {
  it("a healthy account has NO filled button; Disconnect is behind the ⋯, last", () => {
    const c = controlsOf(GRANTED["account healthy"]!);
    expect(c.filled).toBeNull();
    expect(c.menu.map((m) => m.action)).toEqual(["refresh", "disconnect"]);
    expect(c.menu.at(-1)!.destructive).toBe(true);
  });

  it("a broken account's ONE filled button is Reconnect, and it is not in the ⋯", () => {
    const c = controlsOf(GRANTED["account broken"]!);
    expect(c.filled).toBe("reconnect");
    expect(c.menu.map((m) => m.action)).toEqual(["disconnect"]);
  });

  it("a key, a hook and a feed have no filled button; remove is destructive", () => {
    for (const k of ["key", "hook healthy", "hook paused", "feed"]) {
      const c = controlsOf(GRANTED[k]!);
      expect(c.filled).toBeNull();
      expect(c.menu.find((m) => m.action === "remove")?.destructive).toBe(true);
    }
  });

  it("a hook orders rotate, pause or resume, then remove", () => {
    expect(
      controlsOf(GRANTED["hook healthy"]!).menu.map((m) => m.action)
    ).toEqual(["rotate", "pause", "remove"]);
    expect(
      controlsOf(GRANTED["hook paused"]!).menu.map((m) => m.action)
    ).toEqual(["rotate", "resume", "remove"]);
  });

  it("no move granted draws nothing", () => {
    const c = controlsOf(GRANTED["not the owner"]!);
    expect(c).toEqual({ filled: null, menu: [] });
  });
});

describe("adopt", () => {
  it("is the first move in the ⋯ of a plain hook, and not destructive", () => {
    const c = controlsOf(GRANTED["hook plain"]!);
    expect(c.filled).toBeNull();
    expect(c.menu.map((m) => m.action)).toEqual([
      "adopt",
      "rotate",
      "pause",
      "remove",
    ]);
    expect(c.menu[0]!.destructive).toBe(false);
  });
});

describe("usedByView", () => {
  it("tells a failed read from an empty one", () => {
    expect(usedByView({ status: "unavailable" })).toBe("unavailable");
    expect(usedByView({ status: "ok", items: [] })).toBe("empty");
    expect(
      usedByView({
        status: "ok",
        items: [{ id: "1", name: "a", kind: "tool" }],
      })
    ).toBe("items");
  });
});

describe("menuItemsOf", () => {
  const noop = () => {};
  it("draws only the moves the server offered AND the page can do", () => {
    const c = controlsOf(GRANTED["hook healthy"]!);
    expect(
      menuItemsOf(c, { rotate: noop, remove: noop }).map((m) => m.action)
    ).toEqual(["rotate", "remove"]);
  });
  it("a move the server did not offer is never drawn, whatever the page can do", () => {
    const c = controlsOf(GRANTED["not the owner"]!);
    expect(menuItemsOf(c, { disconnect: noop, remove: noop })).toEqual([]);
  });
});
