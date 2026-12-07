/**
 * The lint that warns on a token name no host declares, and the nearest real
 * one it suggests. That `FRAME_TOKEN_NAMES` equals the design-token layer is
 * pinned beside that layer, in pod admin (`app/synap-tokens.frame-names.test.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  FRAME_TOKEN_GUESSES,
  MAX_UNKNOWN_FRAME_TOKENS,
  isFrameTokenName,
  nearestFrameToken,
  unknownFrameTokens,
} from "./frame-token-names.js";

describe("unknownFrameTokens: a read of a name no host declares", () => {
  it("names each invented name once, with its first read, its count and the nearest real token", () => {
    const css =
      "body{color:var(--synap-text);background:var(--synap-bg)}\n.a{border-color:var(--synap-bg)}\n.b{font-family:var(--synap-font-sans, system-ui)}";
    const found = unknownFrameTokens(css);
    expect(found.map((t) => [t.name, t.count, t.nearest])).toEqual([
      ["--synap-bg", 2, "--synap-background"],
      ["--synap-font-sans", 1, "--synap-font-body"],
    ]);
    expect(css.slice(found[0]!.index).startsWith("--synap-bg)")).toBe(true);
  });

  it("the names the generated cells on the pod guessed (7 Dec 2026) each get a real token", () => {
    const guessed = [
      "--synap-bg",
      "--synap-fg",
      "--synap-accent-contrast",
      "--synap-font-sans",
      "--synap-surface-2",
      "--synap-card",
      "--synap-text-secondary",
      "--synap-primary-foreground",
    ];
    const found = unknownFrameTokens(
      guessed.map((n) => `a{color:var(${n})}`).join("\n")
    );
    expect(found.map((t) => t.name)).toEqual(guessed);
    for (const t of found) expect(isFrameTokenName(t.nearest)).toBe(true);
  });

  it("a declared name, alias or not, is never flagged", () => {
    expect(
      unknownFrameTokens(
        "a{color:var(--synap-color);background:var( --synap-background-surface );border:1px solid var(--synap-border)}"
      )
    ).toEqual([]);
  });

  it("a name the source declares itself is the author's own, not a guess", () => {
    expect(
      unknownFrameTokens(
        ':root{--synap-brand-ink:#123}\na{color:var(--synap-brand-ink)}\nconst s = { "--synap-chip": "red" }; b{color:var(--synap-chip)}'
      )
    ).toEqual([]);
  });

  it("only a var() read counts: a name in prose or setProperty is not a read", () => {
    expect(
      unknownFrameTokens(
        "// uses --synap-bg\nel.style.setProperty('--synap-bg', x)"
      )
    ).toEqual([]);
  });

  it(`reports at most ${MAX_UNKNOWN_FRAME_TOKENS} distinct names`, () => {
    const many = Array.from(
      { length: 50 },
      (_, i) => `a{color:var(--synap-made-up-${i})}`
    ).join("");
    expect(unknownFrameTokens(many)).toHaveLength(MAX_UNKNOWN_FRAME_TOKENS);
  });
});

describe("nearestFrameToken", () => {
  it("a known guess, then a shorter declared name, then the closest spelling", () => {
    expect(nearestFrameToken("--synap-fg")).toBe("--synap-color");
    expect(nearestFrameToken("--synap-primary-hover-2")).toBe(
      "--synap-primary-hover"
    );
    expect(nearestFrameToken("--synap-bakground")).toBe("--synap-background");
  });

  it("every guess points at a declared token, and no guess shadows a declared name", () => {
    const entries = Object.entries(FRAME_TOKEN_GUESSES);
    expect(entries.length).toBeGreaterThan(10);
    for (const [guess, meant] of entries) {
      expect(isFrameTokenName(`--synap-${meant}`), meant).toBe(true);
      expect(isFrameTokenName(`--synap-${guess}`), guess).toBe(false);
    }
  });

  it("every answer is a declared token", () => {
    for (const guess of [
      "--synap-bg",
      "--synap-card-foreground",
      "--synap-radius-lg",
      "--synap-zzz",
      "--synap-x-y-z",
    ]) {
      expect(isFrameTokenName(nearestFrameToken(guess))).toBe(true);
    }
  });
});
