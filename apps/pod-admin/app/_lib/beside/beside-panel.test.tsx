/**
 * The panel's head, drawn on its own (`beside-panel-view.tsx`): a named
 * region, a door to the object's page, a named Close, and the body in it.
 * And the frame the body draws in (`BESIDE_FRAME`): the kind's own page,
 * with a rail read under the body (no room beside it in a panel).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { BesidePanel } from "./beside-panel-view";
import { BesideObject } from "./beside-frame";
import { BESIDE_KINDS, besideObject, type BesideKind } from "./beside-model";
import { en } from "./copy";

const ID = "44444444-4444-4444-8444-444444444444";
const noop = () => {};

function panel(kind: BesideKind) {
  return renderToStaticMarkup(
    <BesidePanel
      target={{ kind, id: ID }}
      placement="shell"
      on
      canSwitchOff
      onClose={noop}
      onOpenPage={noop}
      onCopyLink={noop}
      onToggle={noop}
    >
      <p>BODY-HERE</p>
    </BesidePanel>
  );
}

describe("the beside panel's head", () => {
  it("is a complementary region named by its own heading", () => {
    const html = panel("session");
    const aside = html.match(/<aside[^>]*aria-labelledby="([^"]+)"/);
    expect(
      aside,
      "the panel is an <aside> with aria-labelledby"
    ).not.toBeNull();
    const id = aside![1]!;
    const heading = html.match(new RegExp(`<h2[^>]*id="${id}"[^>]*>([^<]*)<`));
    expect(heading, "the label points at the panel's heading").not.toBeNull();
    // The kind's noun, through the vocabulary door (never a local word).
    expect(heading![1]).toBe(resolveObjectNoun("session", "en"));
    expect(heading![1]).not.toBe("");
  });

  it("its Open as a page is a door to the object's page", () => {
    for (const kind of BESIDE_KINDS) {
      const html = panel(kind);
      // A document's time is about that document: its page.
      const about = besideObject({ kind, id: ID }).kind;
      const door = html.match(
        new RegExp(`<a[^>]*href="(/open/${about}/${ID})"[^>]*>`)
      );
      expect(door, kind).not.toBeNull();
      expect(door![0]).toContain(`aria-label="${en["panel.openPage"]}"`);
    }
  });

  it("Close is a named button, and the body sits in the panel", () => {
    const html = panel("entity");
    expect(html).toMatch(
      new RegExp(
        `<button[^>]*aria-label="${en["panel.close"].replace(/[()]/g, "\\$&")}"`
      )
    );
    const aside = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(aside).toContain("BODY-HERE");
  });
});

describe("BESIDE_FRAME's page", () => {
  it("reads the rail under the body, never beside it", () => {
    const html = renderToStaticMarkup(
      <BesideObject
        header={{ kind: "session", title: "Founder doors" }}
        facts={[{ label: "Started", value: "28 Oct" }]}
        rail={<p>CRITERIA-HERE</p>}
        railLabel="Criteria"
      >
        <p>REPORT-HERE</p>
      </BesideObject>
    );
    // No side column: ObjectPage draws one only for a rail.
    expect(html).not.toContain("<aside");
    expect(html).toContain('aria-label="Criteria"');
    expect(html.indexOf("REPORT-HERE")).toBeLessThan(
      html.indexOf("CRITERIA-HERE")
    );
    // The facts stay on the page, above the body.
    expect(html.indexOf("Started")).toBeLessThan(html.indexOf("REPORT-HERE"));
  });
});
