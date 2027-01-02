import { describe, expect, it } from "vitest";
import { checkThemeText } from "./theme-source";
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

  it("Menteo, as pods stored it, sets all of them and still compiles", () => {
    const menteo = readFileSync(
      join(process.cwd(), "lib/__fixtures__/menteo-v2.theme.css"),
      "utf8"
    );
    expect(menteo).toContain("--pa-radius-scale");
    expect(menteo).toContain("--pa-bloom");
    expect(menteo).toContain("--pa-chrome-fill");
    const result = checkThemeText(menteo);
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

describe("themes saved before a token was removed keep working", () => {
  const legacy = `.light { --synap-color: #1d1c19; --pa-glass-fill: rgba(255, 255, 255, 0.55); --pa-glass-edge: rgba(255, 255, 255, 0.8); }
.dark { --pa-glass-fill: rgba(42, 40, 36, 0.55); --pa-glass-edge: rgba(255, 255, 255, 0.08); }`;

  it("accepts a removed token, and ignores it", () => {
    const { file, errors } = parseThemeFile(legacy, known);
    expect(errors).toEqual([]);
    expect(file.light["--pa-glass-fill"]).toBeUndefined();
    expect(file.dark["--pa-glass-edge"]).toBeUndefined();
    expect(file.light["--synap-color"]).toBe("#1d1c19");
  });

  it("the first Menteo (PR #2042) still compiles, and emits nothing for them", () => {
    const first = readFileSync(
      join(process.cwd(), "lib/__fixtures__/menteo-v1.theme.css"),
      "utf8"
    );
    const result = checkThemeText(first);
    expect(result.ok, !result.ok ? result.errors.join("; ") : "").toBe(true);
    if (result.ok) expect(result.css).not.toContain("glass-fill");
  });

  it("a truly unknown token is still refused, once, without the whole list", () => {
    const { errors } = parseThemeFile(
      ".light { --pa-nope: 1; }\n.dark { --pa-nope: 1; }",
      known
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^--pa-nope is not a console look token \(see .+ for the list\)$/
    );
  });
});
