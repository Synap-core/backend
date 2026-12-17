import { describe, expect, it } from "vitest";
import { checkThemeText, bundledThemes } from "./theme-source";
import { parseThemeFile, declaredSynapTokens } from "./theme-file";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const known = declaredSynapTokens(
  readFileSync(join(process.cwd(), "app/synap-tokens.css"), "utf8")
);
const errors = (css: string) => parseThemeFile(css, known).errors;

describe("the corner dial, the field and the chrome", () => {
  it("accept a scale from 0.5 to 3, in :root only", () => {
    expect(errors(":root { --pa-radius-scale: 1.75; }")).toEqual([]);
    expect(errors(":root { --pa-radius-scale: 0.4; }")).not.toEqual([]);
    expect(errors(":root { --pa-radius-scale: 4; }")).not.toEqual([]);
    expect(errors(":root { --pa-radius-scale: 2px; }")).not.toEqual([]);
    expect(errors(".dark { --pa-radius-scale: 2; }")).not.toEqual([]);
  });

  it("a field and a chrome fill may differ per mode, and stay token-only", () => {
    expect(
      errors(
        ".light { --pa-bloom: radial-gradient(60% 50% at 12% 0%, rgba(1, 2, 3, 0.5) 0%, transparent 70%); --pa-chrome-fill: rgba(1, 2, 3, 0.5); }"
      )
    ).toEqual([]);
    expect(
      errors(".light { --pa-bloom: url(https://x.test/a.png); }")
    ).not.toEqual([]);
  });

  it("Menteo sets all of them and still compiles", () => {
    const menteo = bundledThemes().find((t) => t.id === "menteo");
    expect(menteo?.css).toContain("--pa-radius-scale");
    expect(menteo?.css).toContain("--pa-bloom");
    expect(menteo?.css).toContain("--pa-chrome-fill");
    const result = checkThemeText(menteo!.css);
    expect(result.ok, !result.ok ? result.errors.join("; ") : "").toBe(true);
    if (result.ok) expect(result.css).toContain("--pa-radius-scale: 1.75;");
  });

  it("tailwind's fixed corners follow the dial", () => {
    const config = readFileSync(
      join(process.cwd(), "tailwind.config.ts"),
      "utf8"
    );
    expect(config).toContain("var(--pa-radius-scale, 1)");
    expect(config).toMatch(/borderRadius:/);
  });

  it("the shell's chrome carries the class that blurs and fills it", () => {
    for (const file of [
      "app/(admin)/components/top-nav.tsx",
      "app/(admin)/components/side-nav.tsx",
    ])
      expect(readFileSync(join(process.cwd(), file), "utf8")).toContain(
        "pa-chrome"
      );
    expect(
      readFileSync(join(process.cwd(), "app/globals.css"), "utf8")
    ).toMatch(/\.pa-chrome \{[^}]*--pa-chrome-fill/);
  });
});
