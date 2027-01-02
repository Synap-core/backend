/**
 * Language and theme has its own page and its own row under You. The page it
 * left (`/settings/security`) keeps its address.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./display-card", () => ({
  DisplayCard: () => <div data-card="display" />,
}));

import { settingsFor, settingsHref } from "../../../../lib/console-nav";
import { routeAccess } from "../../../../lib/route-policy";
import { en } from "../../components/copy";
import Page from "./page";

describe("Language and theme", () => {
  it("is a row of You for a member, open to them", () => {
    const you = settingsFor("member", "member")[0]!;
    expect(you.pages.map((p) => p.href)).toContain("/settings/language");
    expect(routeAccess("/settings/language")).toBe("signed-in");
  });

  it("draws the card under its own title", () => {
    const html = renderToStaticMarkup(<Page />);
    expect(html).toContain(en["settings.page.language"]);
    expect(html).toContain('data-card="display"');
  });

  it("keeps the old address for Profile and security", () => {
    expect(settingsHref("profile")).toBe("/settings/security");
    expect(routeAccess("/settings/security")).toBe("signed-in");
  });
});
