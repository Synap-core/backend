/**
 * The Display frame's two drawn parts: the tab strip (one link per tab of
 * the one list, the current one marked `aria-current="page"`) and the Needs
 * attention strip (each item its mark, opening the tab that fixes it).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Only useRouter and usePathname are mocked: a frame part that starts
// reading useSearchParams must add it here, or these renders throw.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/display/renderers",
}));
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import { AttentionStrip, DisplayTabNav } from "./display-frame";
import { DISPLAY_TABS, displayTabHref } from "./display-tabs";
import { en } from "./copy";

describe("DisplayTabNav", () => {
  it("links every tab of the list and marks the current one", () => {
    const out = renderToStaticMarkup(<DisplayTabNav active="renderers" />);
    for (const tab of DISPLAY_TABS) {
      expect(out).toContain(`href="${displayTabHref(tab.key)}"`);
      expect(out).toContain(en[tab.label]);
    }
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    const current = out.match(/<a[^>]*aria-current="page"[^>]*>/)?.[0];
    expect(current).toContain(`href="${displayTabHref("renderers")}"`);
  });

  it("marks no tab on a path that is not one", () => {
    const out = renderToStaticMarkup(<DisplayTabNav active={null} />);
    expect(out).not.toContain("aria-current");
  });
});

describe("AttentionStrip", () => {
  it("draws each item with its mark under the strip's title", () => {
    const out = renderToStaticMarkup(
      <AttentionStrip
        items={[
          {
            key: "renderers.held",
            tab: "renderers",
            tone: "stale",
            text: "Version 2 is held",
            mark: "Held",
          },
        ]}
      />
    );
    expect(out).toContain(en["attention.title"]);
    expect(out).toContain("Version 2 is held");
    expect(out).toContain("Held");
  });
});
