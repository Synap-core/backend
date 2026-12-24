import { describe, expect, it } from "vitest";
import { VIEW_BY_KEY } from "../renderables/views.js";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "../vocabulary/index.js";
import {
  INTAKE_TYPES,
  INTAKE_TYPE_ALIASES,
  resolveIntakeType,
  intakeTypeKeys,
  declaredRecordKinds,
  recordIntakeKey,
  recordKindOfIntakeKey,
} from "./intake-types.js";

describe("INTAKE_TYPES", () => {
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
      expect(resolveIntakeType(key), key).toBeDefined();
  });

  it("has unique keys, a real view type as look, and at least one arrival", () => {
    const keys = INTAKE_TYPES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of INTAKE_TYPES) {
      expect(VIEW_BY_KEY[t.look], `${t.key} look ${t.look}`).toBeDefined();
      expect(t.arrival.length).toBeGreaterThan(0);
      // An observation is a fact on the event log: no record of a profile.
      // A declared record's kind is data on the declaration, not on the list.
      if (t.shape === "observation/fact" || t.shape === "record/declared")
        expect(t.landsAs).toEqual([]);
      else expect(t.landsAs.length).toBeGreaterThan(0);
    }
  });

  it("aliases point at members and are not members themselves", () => {
    for (const [alias, target] of Object.entries(INTAKE_TYPE_ALIASES)) {
      expect(INTAKE_TYPES.some((t) => t.key === target)).toBe(true);
      expect(INTAKE_TYPES.some((t) => t.key === alias)).toBe(false);
    }
  });
});

describe("resolveIntakeType", () => {
  it("resolves a member to itself and an alias to its type", () => {
    expect(resolveIntakeType("mail")).toBe("mail");
    expect(resolveIntakeType("email.thread")).toBe("mail");
  });

  it("names code-activity, with its words in en and fr", () => {
    expect(resolveIntakeType("code-activity")).toBe("code-activity");
    expect(INTAKE_TYPES.find((t) => t.key === "code-activity")).toMatchObject({
      shape: "observation/fact",
      arrival: ["pull", "push"],
    });
    for (const noun of [resolveObjectNoun, resolveObjectNounPlural]) {
      expect(noun("code-activity", "en")).toBe("Code activity");
      expect(noun("code-activity", "fr")).toBe("Activité du code");
    }
  });

  it("returns undefined for an unknown key, including Object.prototype names", () => {
    expect(resolveIntakeType("nope")).toBeUndefined();
    expect(resolveIntakeType("constructor")).toBeUndefined();
    expect(resolveIntakeType("toString")).toBeUndefined();
  });

  it("lists every key naming one type, the asked key first", () => {
    expect(intakeTypeKeys("email.thread")).toEqual(["email.thread", "mail"]);
    expect(intakeTypeKeys("mail")).toEqual(["mail", "email.thread"]);
    expect(intakeTypeKeys("event")).toEqual(["event"]);
    expect(intakeTypeKeys("unknown")).toEqual(["unknown"]);
  });
});

describe("declared records (`record.<kind slug>`)", () => {
  it("one list member, however many kinds a tool brings", () => {
    expect(
      INTAKE_TYPES.filter((t) => t.shape === "record/declared")
    ).toHaveLength(1);
    expect(resolveIntakeType("record.playlist")).toBe("record");
    expect(resolveIntakeType("record.track")).toBe("record");
    expect(resolveIntakeType("record")).toBe("record");
  });

  it("names the kind from the key alone", () => {
    expect(recordIntakeKey("playlist")).toBe("record.playlist");
    expect(recordKindOfIntakeKey("record.playlist")).toBe("playlist");
    expect(recordKindOfIntakeKey("record.my-kind_2")).toBe("my-kind_2");
    expect(
      declaredRecordKinds([
        "event",
        "record.playlist",
        "record.track",
        "record.playlist",
      ])
    ).toEqual(["playlist", "track"]);
  });

  it("refuses a key that names no safe kind slug", () => {
    for (const bad of [
      "record.",
      "record.Playlist",
      "record.a.b",
      "record.__proto__",
      "record.constructor.x",
      "record. x",
      "records.playlist",
    ]) {
      expect(recordKindOfIntakeKey(bad), bad).toBeUndefined();
      expect(resolveIntakeType(bad), bad).toBeUndefined();
    }
  });

  it("a record key shares no row with another key of the type", () => {
    expect(intakeTypeKeys("record.playlist")).toEqual(["record.playlist"]);
  });
});
