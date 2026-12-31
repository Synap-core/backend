import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newerExample, themeMarkerOf } from "./theme-marker";
import { bundledThemes } from "./theme-source";

describe("themeMarkerOf", () => {
  it("reads a marked theme", () => {
    expect(themeMarkerOf("/* @theme menteo @version 2 */\n:root{}")).toEqual({
      id: "menteo",
      version: 2,
    });
    expect(themeMarkerOf("\n  /*@theme my-co @version 10*/ x")).toEqual({
      id: "my-co",
      version: 10,
    });
  });
  it("is null for unmarked, empty and malformed text", () => {
    expect(themeMarkerOf(":root { --pa-bloom: none; }")).toBeNull();
    expect(themeMarkerOf("/* my own look */ :root{}")).toBeNull();
    expect(themeMarkerOf(null)).toBeNull();
    expect(themeMarkerOf("/* @theme menteo @version two */")).toBeNull();
    expect(themeMarkerOf("/* @theme menteo @version 0 */")).toBeNull();
    expect(themeMarkerOf("/* @theme Menteo @version 1 */")).toBeNull();
    // Only the FIRST comment counts.
    expect(themeMarkerOf("/* hi */ /* @theme menteo @version 2 */")).toBeNull();
  });
  it("reads a Menteo stored before markers as version 1", () => {
    expect(
      themeMarkerOf("/* Menteo, as a pod-admin theme file. ONE stylesheet */")
    ).toEqual({ id: "menteo", version: 1 });
  });
});

describe("newerExample", () => {
  const examples = [
    { id: "menteo", name: "Menteo", version: 2 },
    { id: "starter", name: "Starter", version: 1 },
  ];
  it("offers the newer example for an older stored theme", () => {
    expect(newerExample("/* @theme menteo @version 1 */", examples)?.id).toBe(
      "menteo"
    );
    expect(
      newerExample("/* Menteo, as a pod-admin theme file. */", examples)?.id
    ).toBe("menteo");
  });
  it("says nothing when up to date, newer, unmarked or of an unknown id", () => {
    expect(newerExample("/* @theme menteo @version 2 */", examples)).toBeNull();
    expect(newerExample("/* @theme menteo @version 3 */", examples)).toBeNull();
    expect(newerExample(":root{}", examples)).toBeNull();
    expect(newerExample("/* @theme other @version 1 */", examples)).toBeNull();
    expect(newerExample(null, examples)).toBeNull();
  });
});

/**
 * Tripwire: an example's text and its version move together. Change an example in a way an
 * admin should pick up, bump its `@version` in the file, then update BOTH numbers here (the
 * hash is of the text without its marker line). A hash change with the same version fails.
 */
const SHIPPED: Record<string, { version: number; hash: string }> = {
  classic: { version: 1, hash: "7632343da7665068" },
  menteo: { version: 2, hash: "09d2187bc7e3260c" },
  starter: { version: 1, hash: "137fda33580a8ed3" },
};
const hashOf = (css: string) =>
  createHash("sha256")
    .update(
      css
        .replace(/^\s*\/\*\s*@theme[^*]*\*\/\s*/, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .digest("hex")
    .slice(0, 16);

describe("bundled examples", () => {
  it("each carries a marker matching its file name", () => {
    for (const t of bundledThemes())
      expect(themeMarkerOf(t.css), t.id).toMatchObject({
        id: t.id,
        version: t.version,
      });
  });
  it("changed text comes with a bumped version", () => {
    for (const t of bundledThemes())
      expect(
        { version: t.version, hash: hashOf(t.css) },
        `${t.id}: bump @version in themes/${t.id}.theme.css, then update SHIPPED`
      ).toEqual(SHIPPED[t.id]);
  });
});
