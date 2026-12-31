/**
 * The console's compiled theme read back as a frame's theme layer
 * (`lib/theme-frame.ts`): driven from the real compile of the Menteo theme
 * as pods stored it (`compileTheme`, the stylesheet the layout injects), so the reader
 * and the compiler cannot drift apart on the selectors.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FRAME_TOKEN_NAMES } from "@synap-core/types/cell-bridge";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkThemeText } from "./theme-source";
import {
  THEME_STYLE_ID,
  personThemeFrameCss,
  themeFrameDeclarations,
} from "./theme-frame";

function compiledMenteo(): string {
  const menteo = readFileSync(
    join(process.cwd(), "lib/__fixtures__/menteo-v2.theme.css"),
    "utf8"
  );
  const result = checkThemeText(menteo);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.css;
}

describe("themeFrameDeclarations: the theme file's own --synap-* values, by mode", () => {
  it("reads every block the compiler writes, and nothing it derives", () => {
    const decls = themeFrameDeclarations(compiledMenteo());
    // Menteo's light block, as written in lib/__fixtures__/menteo-v2.theme.css.
    expect(decls.light["--synap-background"]).toBe("#f3f0e9");
    expect(decls.light["--synap-primary"]).toBe("#1d1c19");
    for (const block of [decls.vars, decls.light, decls.dark]) {
      for (const name of Object.keys(block)) {
        expect(name.startsWith("--synap-")).toBe(true);
      }
    }
    // The console's derived palette and look tokens stay in the console.
    const all = JSON.stringify(decls);
    expect(all).not.toContain("--heroui-");
    expect(all).not.toContain("--pa-");
  });

  it("a stylesheet that is not a compiled theme yields nothing", () => {
    expect(
      themeFrameDeclarations(".x { --synap-primary: #000; } :root { }")
    ).toEqual({ vars: {}, light: {}, dark: {} });
  });
});

describe("personThemeFrameCss: the layer a frame built now wears", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the layout's stylesheet and keeps only names a frame receives", () => {
    const compiled = compiledMenteo();
    vi.stubGlobal("document", {
      getElementById: (id: string) =>
        id === THEME_STYLE_ID ? { textContent: compiled } : null,
    });
    const css = personThemeFrameCss();
    expect(css).toContain('[data-theme="light"]{');
    expect(css).toContain("--synap-background:#f3f0e9");
    const frameNames = new Set(FRAME_TOKEN_NAMES.map((n) => `--synap-${n}`));
    for (const m of css.matchAll(/(--[a-z0-9-]+):/g)) {
      expect(frameNames.has(m[1]!)).toBe(true);
    }
    // A page frame (no mode marker) also gets the mode's values on its root.
    expect(personThemeFrameCss("light").split("\n")[0]).toContain(
      "--synap-background:#f3f0e9"
    );
  });

  it("the console's own look, or a server render: no layer", () => {
    vi.stubGlobal("document", { getElementById: () => null });
    expect(personThemeFrameCss()).toBe("");
    vi.unstubAllGlobals();
    expect(personThemeFrameCss()).toBe("");
  });
});
