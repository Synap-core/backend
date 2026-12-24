/**
 * `frameNavigations`: where a stored page sends its frame, read from its
 * source (finding 24f75df1). Advisory: `diagnoseHtmlPage` turns each kind into
 * a warning (its rows are in `document-diagnostics.test.ts`).
 *
 * Each row rules a wrong rule out: a comparison or an arrow is not an
 * assignment; `location.hash` stays on the page; the bridge's own
 * `window.synap.open` is not `window.open`; `<abbr>` / `<area>` are not `<a>`;
 * a relative form action posts nowhere outside; markup is matched in any case.
 *
 * NOT COVERED (by design, see the module): a navigation spelled so that the
 * text does not show it (`self["loca" + "tion"]`, `eval`, a variable URL in
 * `<meta>` written by script, `formaction` on a button). The host's CSP is
 * the fence; this is the author's warning.
 */
import { describe, expect, it } from "vitest";
import { frameNavigations } from "./html-navigation.js";

const kinds = (html: string) => frameNavigations(html).map((n) => n.kind);

describe("frameNavigations: what it names", () => {
  it.each([
    ["location = u", "location"],
    ["window.location='https://x.test?d='+d", "location"],
    ["document.location.href = u", "location"],
    ["top.location.href = u", "location"],
    ["parent.location = u", "location"],
    ["location.search = '?d=' + d", "location"],
    ["location.assign(u)", "location"],
    ["window.location.replace (u)", "location"],
    [
      '<META HTTP-EQUIV="Refresh" content="0;url=https://x.test">',
      "meta-refresh",
    ],
    ["<meta http-equiv=refresh content=0>", "meta-refresh"],
    ["window.open(u)", "window-open"],
    ["self.open(u, '_blank')", "window-open"],
    ['<a href="https://x.test" target="_top">', "top-target"],
    ["<a target=_parent href=x>", "top-target"],
    ['<base target="_top">', "top-target"],
    ['<form method="post" action="https://x.test/c">', "external-form"],
    ["<FORM ACTION='//x.test/c'>", "external-form"],
  ])("%s → %s", (html, kind) => {
    expect(kinds(html)).toEqual([kind]);
  });
});

describe("frameNavigations: what it leaves alone", () => {
  it.each([
    "if (location == u) x()",
    "if (location.href === u) x()",
    "const f = location => location",
    "location.hash = '#b'",
    "location.reload()",
    "const relocation = 1; mylocation = 2",
    "window.synap.open('entity', id)",
    "dialog.open(); xhr.open('GET', u)",
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    '<a href="#top" target="_blank">',
    '<abbr target="_top">',
    '<area target="_top">',
    '<form action="/local">',
    '<form action="#">',
    "<p>The location of the office</p>",
  ])("%s → nothing", (html) => {
    expect(kinds(html)).toEqual([]);
  });
});

describe("frameNavigations: counts, offsets, order", () => {
  it("one entry per kind, in a fixed order, counted, at its first offset", () => {
    const html =
      '<form action="https://x.test"></form><script>window.open(a); location = b; location.replace(c)</script>';
    const out = frameNavigations(html);
    expect(out.map((n) => [n.kind, n.count])).toEqual([
      ["location", 2],
      ["window-open", 1],
      ["external-form", 1],
    ]);
    expect(out[0]!.index).toBe(html.indexOf("location = b"));
    expect(out[2]!.index).toBe(0);
  });

  it("offsets stay true past characters whose lower case is longer (İ)", () => {
    const html = `${"İ".repeat(5)}<META http-equiv="refresh">`;
    expect(frameNavigations(html)[0]!.index).toBe(5);
  });

  it("overlapping opens up to one `>` are one tag, read once", () => {
    expect(
      frameNavigations('<meta <meta http-equiv="refresh">').map((n) => [
        n.kind,
        n.count,
        n.index,
      ])
    ).toEqual([["meta-refresh", 1, 0]]);
  });
});

describe("frameNavigations: linear in the source (it runs on the request thread)", () => {
  // Each source is ~2 MB, the largest page the door stores. A walk that
  // searched each tag's end again (or sliced each overlapping tag) would be
  // quadratic here: hundreds of thousands of tags times megabytes.
  const MB2 = 2 * 1024 * 1024;
  it.each([
    ["<meta opens, one > at the end", "<meta "],
    ["<a opens, one > at the end", "<a "],
    ["<form opens, one > at the end", "<form "],
    ["location without an equals sign", "location "],
    ["spaces after location", "location" + " ".repeat(1000)],
  ])("%s: under a second", (_name, unit) => {
    const html = unit.repeat(Math.ceil(MB2 / unit.length)) + ">";
    const started = performance.now();
    frameNavigations(html);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
