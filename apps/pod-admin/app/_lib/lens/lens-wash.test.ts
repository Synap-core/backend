/**
 * The lens wash keeps the header's ink readable for ANY identity colour, alone
 * or beside any other, in both themes (design note 39964291 §2: at most 24 %
 * mix, OKLab blend, worst-case text contrast ≥ 4.5:1). The colours are READ
 * from `synap-tokens.css` (dark = `:root`, light = `.light`), never copied, so
 * a re-tuned slot is measured, not assumed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LENS_WASH_MIX, lensWash } from "./lens-wash";

const css = readFileSync(
  fileURLToPath(new URL("../../synap-tokens.css", import.meta.url)),
  "utf8"
);
const lightAt = css.indexOf("\n.light {");
const spatialDarkAt = css.indexOf("\n.synap-spatial--dark {");
if (lightAt < 0 || spatialDarkAt < lightAt)
  throw new Error("synap-tokens.css no longer has :root then .light blocks");
const BLOCK = {
  dark: css.slice(0, lightAt),
  light: css.slice(lightAt, spatialDarkAt),
} as const;
type Theme = keyof typeof BLOCK;

type Rgb = [number, number, number];

function token(theme: Theme, name: string): Rgb {
  const m = new RegExp(`--synap-${name}:\\s*#([0-9a-fA-F]{6})\\b`).exec(
    BLOCK[theme]
  );
  if (!m) throw new Error(`--synap-${name} is not a #rrggbb in ${theme}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const unlin = (v: number) =>
  255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function toOklab([r, g, b]: Rgb): Rgb {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function fromOklab([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(255, Math.max(0, unlin(v)));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
const lerpOklab = (a: Rgb, b: Rgb, t: number): Rgb =>
  fromOklab(toOklab(a).map((v, i) => v + (toOklab(b)[i] - v) * t) as Rgb);

const luminance = ([r, g, b]: Rgb) =>
  0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** `colour` at `mix` alpha over `ground`: CSS compositing, in sRGB. */
const over = (colour: Rgb, ground: Rgb, mix: number): Rgb =>
  colour.map((c, i) => c * mix + ground[i] * (1 - mix)) as Rgb;

const SLOTS = Array.from({ length: 12 }, (_, i) => i + 1);

/** The worst contrast of the bar's two inks over the wash, across the whole gradient. */
function worstContrast(theme: Theme, mix: number): number {
  const ground = token(theme, "background");
  const inks = [token(theme, "color"), token(theme, "color-secondary")];
  let worst = Infinity;
  for (const p of SLOTS) {
    const cp = token(theme, `identity-${p}`);
    for (const s of SLOTS) {
      const cs = token(theme, `identity-${s}`);
      // The two ends and the OKLab midpoints between them.
      for (const t of p === s ? [0] : [0, 0.25, 0.5, 0.75, 1]) {
        const washed = over(lerpOklab(cp, cs, t), ground, mix);
        for (const ink of inks) worst = Math.min(worst, contrast(ink, washed));
      }
    }
  }
  return worst;
}

describe("lensWash", () => {
  it("keeps the header's ink above AA over every slot beside every slot, light and dark", () => {
    for (const theme of ["dark", "light"] as const)
      expect(worstContrast(theme, LENS_WASH_MIX)).toBeGreaterThanOrEqual(4.5);
  });

  it("negative control: a 60 % mix would fail that floor", () => {
    const failing = (["dark", "light"] as const).filter(
      (theme) => worstContrast(theme, 0.6) < 4.5
    );
    expect(failing.length).toBeGreaterThan(0);
  });

  it("never mixes more than 24 %", () => {
    expect(LENS_WASH_MIX).toBeLessThanOrEqual(0.24);
    for (const [p, s] of [
      [1, 2],
      [7, 10],
      [3, null],
      [null, 12],
    ] as const) {
      const w = lensWash(p, s)!;
      const shares = [...w.background.matchAll(/\) (\d+)%, transparent\)/g)];
      expect(shares.length).toBeGreaterThan(0);
      for (const m of shares) expect(Number(m[1])).toBeLessThanOrEqual(24);
    }
  });

  it("is none for the pod, one colour for one place or one shared slot, a OKLab blend for two", () => {
    expect(lensWash(null, null)).toBeNull();
    expect(lensWash(4, null)!.slots).toEqual([4]);
    expect(lensWash(null, 9)!.slots).toEqual([9]);
    expect(lensWash(5, 5)!.slots).toEqual([5]);
    const pair = lensWash(1, 2)!;
    expect(pair.slots).toEqual([1, 2]);
    expect(pair.background).toContain("in oklab 90deg");
    expect(pair.background).toContain("--synap-identity-1)");
    expect(pair.background).toContain("--synap-identity-2)");
    // It fades out to the plain header, before Search.
    expect(pair.background).toMatch(/transparent 100%\)$/);
    // Colours are tokens, never a hand-picked value.
    expect(pair.background).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });
});
