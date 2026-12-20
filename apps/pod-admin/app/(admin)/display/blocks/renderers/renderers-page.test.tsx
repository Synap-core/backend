/**
 * Display › Building blocks › Renderers is two tabs of the page (founder,
 * 14 Dec 2026): Renderers (Synap's card, the packs, the Local pack, the
 * catalog's trust) and Who draws what, its own tab rather than a section
 * under the packs. The tab is in the address (`?tab=who-draws`), so a link
 * lands on it; the address with no tab is Renderers.
 * Drawn through the real page and the real tab strip; the cards are stand-ins.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const { h } = vi.hoisted(() => ({ h: { search: "" } }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/building-blocks/renderers",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../renderers/_lib/renderers-card", () => ({
  RenderersCard: () => <p>stand-in: renderers card</p>,
}));
vi.mock("../../renderers/_lib/catalog-trust-card", () => ({
  CatalogTrustCard: () => <p>stand-in: catalog trust</p>,
}));
vi.mock("../../renderers/_lib/local-pack-card", () => ({
  LocalPackCard: () => <p>stand-in: local pack</p>,
}));
vi.mock("../../renderers/_lib/who-draws-card", () => ({
  WhoDrawsCard: () => <p>stand-in: who draws what</p>,
}));
vi.mock("../../renderers/_lib/packs-card", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  PacksCard: () => <p>stand-in: packs</p>,
}));

import DisplayRenderersPage from "./renderers-page";
import { en } from "../../renderers/_lib/copy";
import {
  RENDERERS_TAB_PARAM,
  WHO_DRAWS_TAB,
} from "../../renderers/_lib/packs-model";

const draw = (search: string) => {
  h.search = search;
  return renderToStaticMarkup(<DisplayRenderersPage />);
};

describe("Display › Renderers: two tabs", () => {
  // Catches: Who draws what drawn as a section of the Renderers tab again.
  it("the address with no tab is Renderers: its cards, not the choices", () => {
    const out = draw("");
    expect(out).toContain('role="tablist"');
    expect(out).toContain(`aria-label="${en["tabs.label"]}"`);
    expect(out).toContain(en["renderers.title"]);
    expect(out).toContain(en["packs.who.title"]);
    expect(out).toContain("stand-in: renderers card");
    expect(out).toContain("stand-in: packs");
    expect(out).toContain("stand-in: local pack");
    expect(out).toContain("stand-in: catalog trust");
    expect(out).not.toContain("stand-in: who draws what");
  });

  // Catches: a tab that is not in the address (a link cannot land on it).
  it("?tab=who-draws lands on Who draws what, alone", () => {
    expect(RENDERERS_TAB_PARAM).toBe("tab");
    const out = draw(`${RENDERERS_TAB_PARAM}=${WHO_DRAWS_TAB}`);
    expect(out).toContain("stand-in: who draws what");
    expect(out).not.toContain("stand-in: renderers card");
    expect(out).not.toContain("stand-in: packs");
  });

  it("an unknown tab in the address reads as Renderers", () => {
    const out = draw(`${RENDERERS_TAB_PARAM}=nope`);
    expect(out).toContain("stand-in: renderers card");
    expect(out).not.toContain("stand-in: who draws what");
  });
});
