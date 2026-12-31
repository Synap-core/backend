import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import {
  compileTheme,
  hslTriplet,
  parseThemeFile,
  declaredSynapTokens,
} from "../lib/theme-file";
import { themeFrameDeclarations } from "../lib/theme-frame";
import { receiverCardClass } from "../app/_lib/receiver-shell";
import { heroUIColors, readTokens } from "../lib/ochre-theme";

/**
 * The pod-admin theme file: ONE css file re-skins the console. Guards:
 *   1. a file can only carry tokens (nothing that fetches, injects or restyles a selector);
 *   2. the compiled palette is the SAME derivation the build uses (tailwind.config.ts);
 *   3. an unreadable palette is refused, never applied;
 *   4. the shipped Menteo theme compiles and is complete.
 */
const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const mirror = readFileSync(join(ROOT, "app/synap-tokens.css"), "utf8");
const known = declaredSynapTokens(mirror);
const parse = (css: string) => parseThemeFile(css, known).errors;

describe("a theme file holds tokens only", () => {
  it.each([
    [
      "an at-rule",
      "@import url(https://x.test/a.css); :root { --pa-ease: ease; }",
    ],
    ["a url()", ":root { --synap-primary: url(https://x.test/a.png); }"],
    ["a selector", "body { --pa-ease: ease; }"],
    ["a plain property", ":root { color: red; }"],
    ["an unknown synap token", ":root { --synap-nope: #fff000; }"],
    ["an unknown look token", ":root { --pa-nope: 1px; }"],
    ["a block break-out", ":root { --pa-ease: ease; } } a { x: y"],
    ["a script scheme", ":root { --pa-ease: javascript:alert(1); }"],
    ["a foreign var()", ":root { --pa-ease: var(--evil); }"],
    ["unbalanced quotes", ':root { --pa-font-sans: "Nunito, sans-serif; }'],
    [
      "a radius that is not a length",
      ":root { --pa-radius-small: calc(1px); }",
    ],
    ["a font with a function", ":root { --pa-font-sans: system-ui, url(x); }"],
    [
      "a long font list that ends badly",
      `:root { --pa-font-sans: a${" , a".repeat(90)}#; }`,
    ],
    ["an empty font family", ":root { --pa-font-sans: system-ui,, serif; }"],
    ["a font in one mode only", ".dark { --pa-font-sans: system-ui; }"],
  ])("refuses %s", (_label, css) => {
    expect(parse(css).length).toBeGreaterThan(0);
  });

  it("collapses a value wrapped over several lines", () => {
    const { file } = parseThemeFile(
      ":root { --pa-font-sans:\n    system-ui,\n    sans-serif; }",
      known
    );
    expect(file.root["--pa-font-sans"]).toBe("system-ui, sans-serif");
  });

  it("refuses a file over 32 KiB", () => {
    expect(
      parse(`:root { --pa-ease: ease; }\n${" ".repeat(33 * 1024)}`).length
    ).toBeGreaterThan(0);
  });

  it("accepts the three blocks, in any selector spelling", () => {
    expect(
      parse(
        ':root{--pa-ease:ease}\nhtml.light{--synap-color:#111111}\n[data-theme="dark"]{--synap-color:#eeeeee}'
      )
    ).toEqual([]);
  });
});

describe("the compiled stylesheet", () => {
  // Menteo as pods stored it (it was a shipped example until it became the default look).
  const menteo = readFileSync(
    join(ROOT, "lib/__fixtures__/menteo-v2.theme.css"),
    "utf8"
  );
  const result = compileTheme(menteo, mirror);

  it("the Menteo theme compiles", () => {
    expect(result.ok, JSON.stringify(!result.ok && result.errors)).toBe(true);
  });

  it("derives HeroUI from the merged tokens with the build's own function", () => {
    if (!result.ok) throw new Error("menteo failed");
    const light = heroUIColors({
      ...readTokens(mirror, "light"),
      background: "#f3f0e9",
    });
    expect(result.css).toContain(
      `--heroui-background: ${hslTriplet(light.background)};`
    );
    expect(result.css).toContain(":root.light {");
    expect(result.css).toContain(":root.dark {");
  });

  it("maps radii and fonts onto what the components read", () => {
    if (!result.ok) throw new Error("menteo failed");
    expect(result.css).toContain("--heroui-radius-large: 24px;");
    expect(result.css).toContain("--font-sans: -apple-system");
    expect(result.css).toContain("--font-heading: ui-rounded");
  });

  it("emits nothing that is not a custom property declaration", () => {
    if (!result.ok) throw new Error("menteo failed");
    for (const line of result.css.split("\n")) {
      expect(line).toMatch(
        /^(\/\*.*\*\/|:root(:root|\.light|\.dark) \{|\}| {2}--[a-z0-9-]+: [^;{}<>]+;|)$/
      );
    }
  });

  it("the glass hook is on a real surface and sets only a backdrop", () => {
    expect(receiverCardClass(false)).toContain("pa-glass");
    const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");
    const rule = /\n\.pa-glass \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("backdrop-filter");
    expect(rule).not.toMatch(/background|box-shadow/);
  });

  it("refuses a palette whose text is unreadable", () => {
    const bad = compileTheme(".dark { --synap-color: #2a2824; }", mirror);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join()).toMatch(/ink on/);
  });

  it("refuses a colour it cannot derive from", () => {
    const bad = compileTheme(
      ":root { --synap-background: color-mix(in srgb, red 50%, blue); }",
      mirror
    );
    expect(bad.ok).toBe(false);
  });

  it("hslTriplet is what @heroui/theme writes for the same colour", () => {
    // The plugin converts with the `color` package, rounded to 2 decimals (plugin.js: `.hsl().round(2).array()`).
    const heroRequire = createRequire(
      require.resolve("@heroui/theme/package.json")
    );
    const Color = heroRequire("color");
    for (const hex of [
      "#ffffff",
      "#000000",
      "#c28a4a",
      "#1d1c19",
      "#a6c6e0",
      "#9a5530",
      "#f3f0e9",
      "#35617f",
    ]) {
      const [h, s, l] = Color(hex).hsl().round(2).array();
      // The library leaves float noise (206.89999999999998): equal as CSS numbers, not as strings.
      const got = hslTriplet(hex).split(/[ %]+/).filter(Boolean).map(Number);
      [h, s, l].forEach((want, i) =>
        expect(got[i], `${hex}[${i}]`).toBeCloseTo(want, 5)
      );
    }
  });
});

describe("a theme's look reaches the frame tokens", () => {
  const compiled = (css: string) => {
    const result = compileTheme(css, mirror);
    if (!result.ok) throw new Error(result.errors.join("; "));
    return themeFrameDeclarations(result.css);
  };

  it("radius, font, motion and accent travel as --synap-*", () => {
    const { vars, light } = compiled(
      ":root { --pa-radius-medium: 18px; --pa-radius-large: 24px; --pa-font-sans: Nunito, sans-serif; --pa-dur-fast: 90ms; }\n.light { --synap-primary: #1d1c19; }"
    );
    expect(vars).toMatchObject({
      "--synap-radius-container": "18px",
      "--synap-radius-floating": "24px",
      "--synap-font-body": "Nunito, sans-serif",
      "--synap-duration-fast": "90ms",
    });
    expect(light["--synap-primary"]).toBe("#1d1c19");
  });

  it("the corner scale multiplies the token radii; a named radius wins", () => {
    const { vars } = compiled(
      ":root { --pa-radius-scale: 1.5; --synap-radius-floating: 10px; }"
    );
    // The container radius as the mirror writes it, times the scale.
    const container = Number(
      /--synap-radius-container:\s*(\d+(?:\.\d+)?)px/.exec(mirror)?.[1]
    );
    expect(container).toBeGreaterThan(0);
    expect(vars["--synap-radius-container"]).toBe(`${container * 1.5}px`);
    expect(vars["--synap-radius-floating"]).toBe("10px");
    expect(vars["--synap-radius-pill"]).toBeUndefined();
  });

  it("a material follows the colour a theme sets, unless the theme names it", () => {
    const { light, dark, vars } = compiled(
      ":root { --synap-spatial-modal-surface: #ffffff; }\n.light { --synap-paper: #fbfaf6; }"
    );
    expect(light["--synap-spatial-surface-strong"]).toBe("var(--synap-paper)");
    expect(light["--synap-spatial-modal-surface"]).toBeUndefined();
    expect(vars["--synap-spatial-modal-surface"]).toBe("#ffffff");
    expect(dark["--synap-spatial-surface-strong"]).toBeUndefined();
  });

  it("a font set by its token dresses the console too", () => {
    const result = compileTheme(
      ":root { --synap-font-body: Nunito, sans-serif; }",
      mirror
    );
    expect(result.ok && result.css).toContain(
      "--font-sans: Nunito, sans-serif;"
    );
  });
});
