/**
 * The Packs card, rendered (react-dom/server) in the states it answers:
 * loading (a skeleton), a failed read (error + Try again), ready (each pack, the
 * Default mark), and a refused act as an ErrorNote. Words a person reads:
 * Synap's own pack has the ONE name the page gives it ("Synap’s renderers"),
 * and a pack's version is the day it was installed (the hash only on
 * demand). Who draws what is the page's other tab (`who-draws-card.test.tsx`).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/settings/renderers",
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { PacksBody, type PacksBodyState } from "./packs-card";
import type { PacksView } from "../../../display/renderers/_lib/packs-model";
import { en } from "../../../display/renderers/_lib/copy";

const render = (state: PacksBodyState) =>
  renderToStaticMarkup(<PacksBody state={state} />);
const noop = () => {};

const VIEW: PacksView = {
  show: true,
  defaultSlug: "synap-renderers",
  packs: [
    {
      slug: "synap-renderers",
      synap: true,
      version: "h-5f3a9c",
      versionInstalledAt: "2025-03-05T10:00:00.000Z",
      isDefault: true,
      menu: ["remove"],
    },
    {
      slug: "acme-pack",
      synap: false,
      version: "2.0.0",
      versionInstalledAt: null,
      isDefault: false,
      menu: ["make-default", "remove"],
    },
  ],
  groups: [
    {
      group: "views",
      rows: [
        { type: "views.table", chosen: "acme-pack", options: ["acme-pack"] },
      ],
    },
  ],
};

const ready = (
  over: Partial<Extract<PacksBodyState, { kind: "ready" }>> = {}
): PacksBodyState => ({
  kind: "ready",
  view: VIEW,
  pending: null,
  last: null,
  onMakeDefault: noop,
  onRemove: noop,
  ...over,
});

describe("PacksBody", () => {
  it("loading draws a skeleton", () => {
    expect(render({ kind: "loading" })).toContain('aria-busy="true"');
  });

  it("a failed read is an error with Try again, never an empty list", () => {
    const out = render({ kind: "failed", onRetry: noop });
    expect(out).toContain(en["packs.read.failed"]);
    expect(out).not.toContain(en["renderers.name"]);
  });

  // Catches: a second name for Synap's pack ("Synap renderers" here,
  // "Synap’s renderers" on its own card).
  it("ready: each pack, Synap's by the page's one name, the Default mark", () => {
    const out = render(ready());
    expect(out).toContain(`>${en["renderers.name"]}<`);
    expect(out).not.toContain("Synap renderers");
    expect(out).toContain("acme-pack");
    expect(out).toContain(en["packs.default"]);
    // Who draws what is its own tab, never a section of this card.
    expect(out).not.toContain(en["packs.who.title"]);
    expect(out).not.toContain(en["packs.who.save"]);
  });

  it("a pack's version reads as the day it was installed, never as its hash", () => {
    const out = render(ready());
    expect(out).toMatch(/Installed 5 Mar( 2025)?</);
    // A pack whose row does not say when: "Installed", never a made-up day.
    expect(out).toMatch(/>Installed</);
    // The machine version is on demand (a tooltip), not on the card at rest.
    expect(out).not.toContain("h-5f3a9c");
    expect(out).not.toContain("Version 2.0.0");
  });

  it("a refused removal stays on the card with the pod's words", () => {
    const out = render(
      ready({
        last: {
          kind: "failed",
          what: "remove",
          detail: "the last pack stays",
        },
      })
    );
    expect(out).toContain(en["packs.remove.failed"]);
    // The pod's words are the note's details (Copy details), never lost.
    expect(out).toContain('role="alert"');
  });
});
