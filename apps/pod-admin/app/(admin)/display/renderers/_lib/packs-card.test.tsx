/**
 * The Packs card, rendered (react-dom/server) in the states it answers:
 * loading (a skeleton), a failed read (error + Retry), ready (each pack, the
 * Default mark, who draws what with "Default pack (…)"), Save filled only
 * while a choice waits, and a refused act as an ErrorNote. Words a person
 * reads: a pack's version is the day it was installed (the hash only on
 * demand), a view type is named ("Table views", never `views.table`), and a
 * group of one Select has no heading repeating that Select's label.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/display/renderers",
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { PacksBody, type PacksBodyState } from "./packs-card";
import type { PacksView } from "./packs-model";
import { en } from "./copy";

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
  dirty: false,
  pending: null,
  last: null,
  onPick: noop,
  onSave: noop,
  onMakeDefault: noop,
  onRemove: noop,
  ...over,
});

describe("PacksBody", () => {
  it("loading draws a skeleton", () => {
    expect(render({ kind: "loading" })).toContain('aria-busy="true"');
  });

  it("a failed read is an error with Retry, never an empty list", () => {
    const out = render({ kind: "failed", onRetry: noop });
    expect(out).toContain(en["packs.read.failed"]);
    expect(out).not.toContain(en["packs.synap"]);
  });

  it("ready: each pack, the Default mark, and who draws what", () => {
    const out = render(ready());
    expect(out).toContain(en["packs.synap"]);
    expect(out).toContain("acme-pack");
    expect(out).toContain(en["packs.default"]);
    expect(out).toContain(en["packs.who.title"]);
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

  it("a view type is named through the vocabulary, never as its raw token", () => {
    const out = render(ready());
    expect(out).toContain("Table views");
    expect(out).not.toMatch(/>table views</);
    expect(out).not.toContain("views.table");
  });

  it("a group of one Select has no heading repeating its label; a group of several keeps it", () => {
    const one = render(ready());
    expect(one).not.toMatch(/>Views</);
    const several = render(
      ready({
        view: {
          ...VIEW,
          groups: [
            {
              group: "views",
              rows: [
                {
                  type: "views.table",
                  chosen: "acme-pack",
                  options: ["acme-pack"],
                },
                { type: "views.map", chosen: null, options: ["acme-pack"] },
              ],
            },
          ],
        },
      })
    );
    expect(several).toMatch(/>Views</);
    expect(several).toContain("Table views");
    expect(several).toContain("Map views");
  });

  it("at rest Save is not filled; a waiting choice fills it", () => {
    const rest = render(ready());
    const dirty = render(ready({ dirty: true }));
    const saveOf = (html: string) =>
      html.match(
        /<button[^>]*>(?:(?!<\/button>)[\s\S])*Save(?:(?!<\/button>)[\s\S])*<\/button>/
      )?.[0] ?? "";
    expect(saveOf(rest)).toContain("disabled");
    expect(saveOf(rest)).not.toContain("bg-primary");
    expect(saveOf(dirty)).toContain("bg-primary");
  });

  it("a refused save stays on the card with the pod's words", () => {
    const out = render(
      ready({
        last: {
          kind: "failed",
          what: "save",
          detail: "does not draw views.kanban",
        },
      })
    );
    expect(out).toContain(en["packs.who.failed"]);
    // The pod's words are the note's details (Copy details), never lost.
    expect(out).toContain('role="alert"');
  });

  it("no type another pack draws: no Who draws what section, no Save", () => {
    const out = render(ready({ view: { ...VIEW, groups: [] } }));
    expect(out).not.toContain(en["packs.who.title"]);
    expect(out).not.toContain(en["packs.who.save"]);
  });
});
