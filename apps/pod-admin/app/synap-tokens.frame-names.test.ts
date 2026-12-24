/**
 * The token names a frame receives (`FRAME_TOKEN_NAMES`,
 * `@synap-core/types/cell-bridge`) are this stylesheet's, BOTH ways: a token
 * added here and missing there would be warned about as invented on every
 * cell; one removed here and kept there would pass a name no host declares.
 *
 * It lives beside the stylesheet so the CI graph ties it to this file only
 * (a types test reading a pod admin file was selected by every pod admin
 * change). What it does NOT see: a name a brand overlay or another host
 * declares beyond this file (the design-token layer is shared, so the desktop
 * declares the same names today).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FRAME_TOKEN_NAMES } from "@synap-core/types/cell-bridge";

const TOKENS_CSS = fileURLToPath(
  new URL("./synap-tokens.css", import.meta.url)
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

describe("FRAME_TOKEN_NAMES is this stylesheet's own list", () => {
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
