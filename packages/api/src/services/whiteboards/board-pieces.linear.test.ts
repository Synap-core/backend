/**
 * The SVG checks stay linear at the size cap, with the verdict unchanged.
 */
import { describe, expect, it } from "vitest";
import { checkBoardSvg } from "./board-pieces.js";

const SIZE = 100_000;
/** Far above a linear pass, far below a quadratic one, on a loaded machine. */
const BUDGET_MS = 250;

const SPACES = " ".repeat(SIZE);
const DEFAULT = { ok: true, w: 400, h: 300 };

describe("checkBoardSvg: linear time on long runs", () => {
  it.each([
    [
      "attributeName= then spaces",
      `<svg>attributeName=${SPACES}</svg>`,
      DEFAULT,
    ],
    [
      "url( then spaces then #",
      `<svg><rect style="fill:url(${SPACES}#g)"/></svg>`,
      DEFAULT,
    ],
    [
      "a width of a number, spaces, a letter",
      `<svg width="1${SPACES}x" height="10"></svg>`,
      DEFAULT,
    ],
    [
      "many unclosed <svg",
      "<svg".repeat(SIZE / 4),
      { ok: false, error: "it holds no <svg> element" },
    ],
  ])("%s", (_what, svg, verdict) => {
    const started = performance.now();
    const result = checkBoardSvg(svg);
    const elapsed = performance.now() - started;
    expect(result).toEqual(verdict);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });
});

describe("checkBoardSvg: verdicts at the edges of those patterns", () => {
  it.each(["url(#g)", "url( \n#g)", "url('#g')", 'url(" #g")'])(
    "takes %j",
    (value) => {
      expect(
        checkBoardSvg(`<svg><style>.a{fill:${value}}</style></svg>`)
      ).toEqual(DEFAULT);
    }
  );

  it.each(["url( '#g')", "url(x)", "url( x)", "url('x')", "url()"])(
    "refuses %j",
    (value) => {
      expect(
        checkBoardSvg(`<svg><style>.a{fill:${value}}</style></svg>`).ok
      ).toBe(false);
    }
  );

  it.each([
    "attributeName=href",
    "attributeName = ' xlink:href'",
    'attributeName= " href"',
  ])("refuses an animation written %j", (attribute) => {
    expect(checkBoardSvg(`<svg><set ${attribute}/></svg>`).ok).toBe(false);
  });

  it.each(["10", " 10 ", "10px", "10 px "])("reads the width %j", (width) => {
    expect(checkBoardSvg(`<svg width="${width}" height="5"></svg>`)).toEqual({
      ok: true,
      w: 10,
      h: 5,
    });
  });
});
