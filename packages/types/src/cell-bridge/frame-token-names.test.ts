/**
 * The token names a frame receives, and the lint that warns on the others.
 *
 * The list is pinned to the design-token layer the hosts serve
 * (`apps/pod-admin/app/synap-tokens.css`, generated from
 * `@synap-core/design-tokens`), BOTH ways: a token added there and missing
 * here would be flagged as invented; one removed there and kept here would
 * pass a name no host declares. What it does NOT see: a host that declares
 * more than this file (a brand overlay's own names), and a token another host
 * (the desktop) declares under another file: the design-token layer is shared,
 * so the two match today.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FRAME_TOKEN_GUESSES,
  FRAME_TOKEN_NAMES,
  MAX_UNKNOWN_FRAME_TOKENS,
  isFrameTokenName,
  nearestFrameToken,
  unknownFrameTokens,
} from "./frame-token-names.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOKENS_CSS = resolve(
  HERE,
  "../../../../apps/pod-admin/app/synap-tokens.css"
);

/** Every `--synap-*` name the stylesheet declares (comments dropped). */
function declaredIn(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const names = new Set<string>();
  for (const m of text.matchAll(/(?<![\w-])(--synap-[a-z0-9-]+)\s*:/g)) {
    names.add(m[1]!);
  }
  return [...names].sort();
}

describe("FRAME_TOKEN_NAMES is the design-token layer's own list", () => {
  const declared = declaredIn(readFileSync(TOKENS_CSS, "utf8"));

  it("the stylesheet is read (non-vacuity: hundreds of names, the core ones among them)", () => {
    expect(declared.length).toBeGreaterThan(200);
    for (const core of [
      "--synap-background",
      "--synap-color",
      "--synap-muted",
      "--synap-border-color",
      "--synap-primary",
      "--synap-font-body",
    ]) {
      expect(declared).toContain(core);
    }
  });

  it("holds every name the stylesheet declares, and no other", () => {
    const listed = FRAME_TOKEN_NAMES.map((n) => `--synap-${n}`).sort();
    expect(listed.filter((n) => !declared.includes(n))).toEqual([]);
    expect(declared.filter((n) => !listed.includes(n))).toEqual([]);
  });
});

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
