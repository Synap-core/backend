/**
 * The image piece's pure checks: which SVG a board takes, and its size.
 *
 * Cannot see: a browser drawing the asset (NEEDS-DOGFOOD on a pod).
 */
import { describe, expect, it } from "vitest";
import { checkBoardSvg, svgDataUrl } from "./board-pieces.js";

const SAFE = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 32 20">
  <defs><linearGradient id="g"><stop offset="0" stop-color="#fc0"/></linearGradient></defs>
  <style>.a { fill: url(#g); }</style>
  <rect class="a" width="32" height="20"/><use href="#g"/><use xlink:href="#g"/>
</svg>`;

describe("checkBoardSvg: a board takes an SVG with nothing active or outside in it", () => {
  it("takes a plain SVG, sized by width/height, else viewBox, else 400x300", () => {
    expect(checkBoardSvg(SAFE)).toEqual({ ok: true, w: 320, h: 200 });
    expect(checkBoardSvg('<svg viewBox="0 0 90 60"><rect/></svg>')).toEqual({
      ok: true,
      w: 90,
      h: 60,
    });
    expect(checkBoardSvg("<svg><rect/></svg>")).toEqual({
      ok: true,
      w: 400,
      h: 300,
    });
  });

  it.each([
    ["a script", "<svg><script>alert(1)</script></svg>"],
    ["an event handler", '<svg onload="alert(1)"><rect/></svg>'],
    ["an event handler after a quote", '<svg><rect x="1"onclick="x()"/></svg>'],
    [
      "a javascript: link",
      '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
    ],
    [
      "an outside href",
      '<svg><image href="https://evil.example/x.png"/></svg>',
    ],
    [
      "an outside xlink:href",
      '<svg><use xlink:href="https://evil.example/s.svg#a"/></svg>',
    ],
    [
      "a data: href",
      '<svg><image href="data:image/svg+xml;base64,AAAA"/></svg>',
    ],
    [
      "an outside url()",
      '<svg><rect style="fill:url(https://evil.example/f)"/></svg>',
    ],
    [
      "a CSS import",
      "<svg><style>@import 'https://evil.example/a.css';</style></svg>",
    ],
    ["a foreignObject", "<svg><foreignObject><div/></foreignObject></svg>"],
    ["an entity declaration", '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>'],
    [
      "an animated href",
      '<svg><a><set attributeName="href" to="#x"/></a></svg>',
    ],
    ["no svg element", "<div>not a picture</div>"],
  ])("refuses %s", (_what, svg) => {
    const r = checkBoardSvg(svg);
    expect(r.ok).toBe(false);
  });

  it("an SVG is carried as a base64 data: URL of the same bytes", () => {
    const url = svgDataUrl(SAFE);
    expect(url.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(
      Buffer.from(
        url.slice("data:image/svg+xml;base64,".length),
        "base64"
      ).toString("utf-8")
    ).toBe(SAFE);
  });
});
