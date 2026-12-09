/**
 * A hidden sidebar group (decision 573c6a88: a space's chats, closable).
 * Rows rule out: a storage error that hides the group, a choice that does
 * not come back after a reload, and one group's choice hiding another.
 */
import { describe, expect, it } from "vitest";
import {
  hiddenGroupKey,
  readGroupHidden,
  writeGroupHidden,
  type GroupStorage,
} from "./hidden-groups";

function memory(): GroupStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe("a hidden sidebar group", () => {
  it("is shown until the person hides it, and stays hidden for them", () => {
    const s = memory();
    expect(readGroupHidden(s, "chats")).toBe(false);
    expect(writeGroupHidden(s, "chats", true)).toBe(true);
    expect(readGroupHidden(s, "chats")).toBe(true);
    expect(writeGroupHidden(s, "chats", false)).toBe(true);
    expect(readGroupHidden(s, "chats")).toBe(false);
  });

  it("hides only its own group", () => {
    const s = memory();
    writeGroupHidden(s, "chats", true);
    expect(readGroupHidden(s, "goals")).toBe(false);
    expect(hiddenGroupKey("chats")).not.toBe(hiddenGroupKey("goals"));
  });

  it("shows the group when the storage cannot be read", () => {
    const broken: GroupStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readGroupHidden(broken, "chats")).toBe(false);
    expect(writeGroupHidden(broken, "chats", true)).toBe(false);
    expect(readGroupHidden(null, "chats")).toBe(false);
  });
});
