/**
 * Side panel first (the channel wave, 16 Dec 2026): a door to a conversation
 * opens it beside the page on a plain click, and stays a real link to its
 * page for everything else (a new tab, a copied link) and wherever the panel
 * does not open.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { BesideFirstLink, opensBesideOnClick } from "./beside-door";

const PLAIN = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};

describe("which click opens beside", () => {
  it("a plain primary click", () => {
    expect(opensBesideOnClick(PLAIN)).toBe(true);
  });

  it("never a new tab, a new window, a download, another button, or a handled click", () => {
    for (const click of [
      { ...PLAIN, metaKey: true },
      { ...PLAIN, ctrlKey: true },
      { ...PLAIN, shiftKey: true },
      { ...PLAIN, altKey: true },
      { ...PLAIN, button: 1 },
      { ...PLAIN, defaultPrevented: true },
    ]) {
      expect(opensBesideOnClick(click), JSON.stringify(click)).toBe(false);
    }
  });
});

describe("the door is a link to the page", () => {
  it("its address is the object's page, whatever opens it", () => {
    const html = renderToStaticMarkup(
      <BesideFirstLink
        kind="channel"
        id="44444444-4444-4444-8444-444444444444"
        href="/open/channel/44444444-4444-4444-8444-444444444444"
        className="door"
        data-outbound-recipient=""
      >
        Open room
      </BesideFirstLink>
    );
    expect(html).toMatch(
      /<a[^>]*href="\/open\/channel\/44444444-4444-4444-8444-444444444444"/
    );
    expect(html).toContain('class="door"');
    expect(html).toContain("data-outbound-recipient");
    expect(html).toContain("Open room");
  });
});
