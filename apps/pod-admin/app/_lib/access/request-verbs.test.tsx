/**
 * An access request's decision bar, RENDERED (react-dom/server; pod-admin's
 * vitest runs in node). Founder, 29 Nov 2026: "three buttons are different
 * size … remove that card". Each case rules out the first draw:
 *  - the three verbs are one size (`DECISION_VERB`, HeroUI's default size),
 *    never a `md` Allow beside two `sm` verbs;
 *  - one primary (Allow, filled, first), the other two bordered;
 *  - the bar is the Review pages' one bar (`DecisionFooter` + the shared
 *    pin): a hairline on the card's surface, never a bordered, rounded box.
 */
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/access/requests/r1",
  useRouter: () => ({ replace() {}, push() {} }),
}));

import {
  DECISION_BAR_PIN,
  DECISION_VERB,
  DecisionFooter,
} from "../request/decision-footer";
import { AccessRequestVerbs } from "./request-verbs";

const LABELS = { allow: "Allow", allowLess: "Allow less…", notNow: "Not now" };
const ALL = { allow: true, allowLess: true, notNow: true };

function draw(
  over: Partial<Parameters<typeof AccessRequestVerbs>[0]> = {}
): string {
  return renderToStaticMarkup(
    createElement(AccessRequestVerbs, {
      actions: ALL,
      busy: null,
      labels: LABELS,
      onAllow() {},
      onAllowLess() {},
      onNotNow() {},
      ...over,
    })
  );
}

/** Each `<button>` of the markup: its class list and its label. */
function buttons(html: string): { cls: string[]; text: string }[] {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(
    (m) => ({
      cls: (/class="([^"]*)"/.exec(m[1]!)?.[1] ?? "").split(/\s+/),
      text: m[2]!.replace(/<[^>]+>/g, "").trim(),
    })
  );
}

/** HeroUI's size classes: the height and text size a button draws at. */
const sizeOf = (cls: string[]) =>
  cls.filter((c) =>
    /^(h-\d+|min-h-\d+|text-(tiny|small|medium|large))$/.test(c)
  );

describe("an access request's decision bar", () => {
  it("draws Allow first, then Allow less… and Not now", () => {
    expect(buttons(draw()).map((b) => b.text)).toEqual([
      "Allow",
      "Allow less…",
      "Not now",
    ]);
  });

  it("draws the three verbs at one size", () => {
    const bs = buttons(draw());
    expect(bs).toHaveLength(3);
    const sizes = bs.map((b) => sizeOf(b.cls).sort().join(" "));
    expect(new Set(sizes).size).toBe(1);
    for (const b of bs)
      for (const c of DECISION_VERB.split(" ")) expect(b.cls).toContain(c);
  });

  it("has one primary: Allow is filled, the others are bordered", () => {
    const [allow, less, notNow] = buttons(draw());
    expect(allow!.cls).toContain("bg-primary");
    for (const b of [less!, notNow!]) {
      expect(b.cls).not.toContain("bg-primary");
      expect(b.cls.some((c) => c.startsWith("border-"))).toBe(true);
    }
  });

  it("a verb the status does not allow is absent, never disabled", () => {
    const bs = buttons(
      draw({ actions: { allow: false, allowLess: false, notNow: true } })
    );
    expect(bs.map((b) => b.text)).toEqual(["Not now"]);
  });

  it("while one verb is in flight, every verb holds", () => {
    const html = draw({ busy: "allow" });
    expect(html.match(/<button\b[^>]*disabled=""/g)).toHaveLength(3);
  });

  it("sits in the Review pages' one bar: a hairline, not a box in the card", () => {
    const html = renderToStaticMarkup(
      createElement(DecisionFooter, {
        className: `sticky ${DECISION_BAR_PIN}`,
        verbs: createElement(AccessRequestVerbs, {
          actions: ALL,
          busy: null,
          labels: LABELS,
          onAllow() {},
          onAllowLess() {},
          onNotNow() {},
        }),
      })
    );
    const bar = /<div data-review-decision="" class="([^"]*)"/.exec(html);
    expect(bar).not.toBeNull();
    const cls = bar![1]!.split(/\s+/);
    expect(cls).toContain("border-t");
    expect(cls).toContain("sticky");
    // The first draw: a rounded, bordered, tinted box inside the card.
    expect(cls).not.toContain("border");
    expect(cls.some((c) => c.startsWith("rounded"))).toBe(false);
    expect(cls).not.toContain("backdrop-blur");
  });
});
