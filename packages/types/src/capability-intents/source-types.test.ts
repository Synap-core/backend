import { describe, expect, it } from "vitest";
import { VIEW_BY_KEY } from "../renderables/views.js";
import {
  SOURCE_TYPES,
  SOURCE_TYPE_ALIASES,
  resolveSourceType,
  sourceTypeKeys,
} from "./source-types.js";

describe("SOURCE_TYPES", () => {
  it("covers every intake key the catalog uses today", () => {
    for (const key of [
      "event",
      "contact",
      "mail",
      "message",
      "booking",
      "transcript",
      "email.thread",
    ])
      expect(resolveSourceType(key), key).toBeDefined();
  });

  it("has unique keys, a real view type as look, and at least one arrival", () => {
    const keys = SOURCE_TYPES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of SOURCE_TYPES) {
      expect(VIEW_BY_KEY[t.look], `${t.key} look ${t.look}`).toBeDefined();
      expect(t.arrival.length).toBeGreaterThan(0);
      expect(t.landsAs.length).toBeGreaterThan(0);
    }
  });

  it("aliases point at members and are not members themselves", () => {
    for (const [alias, target] of Object.entries(SOURCE_TYPE_ALIASES)) {
      expect(SOURCE_TYPES.some((t) => t.key === target)).toBe(true);
      expect(SOURCE_TYPES.some((t) => t.key === alias)).toBe(false);
    }
  });
});

describe("resolveSourceType", () => {
  it("resolves a member to itself and an alias to its type", () => {
    expect(resolveSourceType("mail")).toBe("mail");
    expect(resolveSourceType("email.thread")).toBe("mail");
  });

  it("returns undefined for an unknown key, including Object.prototype names", () => {
    expect(resolveSourceType("nope")).toBeUndefined();
    expect(resolveSourceType("constructor")).toBeUndefined();
    expect(resolveSourceType("toString")).toBeUndefined();
  });

  it("lists every key naming one type, the asked key first", () => {
    expect(sourceTypeKeys("email.thread")).toEqual(["email.thread", "mail"]);
    expect(sourceTypeKeys("mail")).toEqual(["mail", "email.thread"]);
    expect(sourceTypeKeys("event")).toEqual(["event"]);
    expect(sourceTypeKeys("unknown")).toEqual(["unknown"]);
  });
});
